import express from "express";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const SPECS_PATH = path.join(__dirname, "data", "vehicle_specs.json");
const WORKORDERS_PATH = path.join(__dirname, "data", "workorders.json");

// ---------------------------------------------------------------------------
// ALL model config comes from environment variables — nothing hardcoded here.
// This works with ANY OpenAI-compatible /chat/completions endpoint:
//
//   Ollama (local, free, open-source models, no API key at all):
//     LLM_BASE_URL=http://localhost:11434/v1
//     LLM_MODEL=llama3.2
//     LLM_API_KEY=ollama          (Ollama ignores this, but the field can't be empty)
//
//   Groq (cloud, free tier, open-source models like Llama 3.3 / Mixtral):
//     LLM_BASE_URL=https://api.groq.com/openai/v1
//     LLM_MODEL=llama-3.3-70b-versatile
//     LLM_API_KEY=gsk_your_real_key
//
//   Together.ai, OpenRouter, etc. work the same way — just change the base URL,
//   model name, and key in .env. No code changes needed.
// ---------------------------------------------------------------------------
const LLM_BASE_URL = process.env.LLM_BASE_URL || "http://localhost:11434/v1";
const LLM_MODEL = process.env.LLM_MODEL || "llama3.2";
const LLM_API_KEY = process.env.LLM_API_KEY || "ollama";

const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// -----------------------------------------------------------------------
// Grounded data access — the LLM never states a spec value itself, it only
// extracts WHICH vehicle/part the tech means. The actual number always comes
// from this file, so a hallucinating model still can't invent a torque spec.
// -----------------------------------------------------------------------
async function loadSpecs() {
  const raw = await fs.readFile(SPECS_PATH, "utf-8");
  return JSON.parse(raw).specs;
}

function matchVehicle(specs, make, model) {
  return specs.find((v) => {
    const makeHit = make ? norm(v.make).includes(norm(make)) || norm(make).includes(norm(v.make)) : false;
    const modelHit = model ? norm(v.model).includes(norm(model)) || norm(model).includes(norm(v.model)) : false;
    return makeHit || modelHit;
  });
}

function matchPart(vehicle, part) {
  if (!vehicle || !part) return null;
  const p = norm(part);
  return Object.keys(vehicle.items).find(
    (key) => key.includes(p.replace(/s$/, "")) || p.includes(key.split("_")[0])
  );
}

async function lookupSpec({ make, model, part }) {
  const specs = await loadSpecs();
  const vehicle = matchVehicle(specs, make, model);
  if (!vehicle) return { found: false, reason: "no_vehicle" };
  const partKey = matchPart(vehicle, part);
  if (!partKey) {
    return {
      found: false,
      reason: "no_part",
      available: Object.keys(vehicle.items).map((k) => k.replace(/_/g, " ")),
      vehicleLabel: `${vehicle.make} ${vehicle.model}`,
    };
  }
  return {
    found: true,
    vehicleLabel: `${vehicle.make} ${vehicle.model} (${vehicle.years}, ${vehicle.engine})`,
    partLabel: partKey.replace(/_/g, " "),
    value: vehicle.items[partKey],
  };
}

async function logNote(note, sessionId) {
  const raw = await fs.readFile(WORKORDERS_PATH, "utf-8");
  const entries = JSON.parse(raw);
  const entry = {
    id: entries.length + 1,
    sessionId: sessionId || "unknown",
    note,
    timestamp: new Date().toISOString(),
  };
  entries.push(entry);
  await fs.writeFile(WORKORDERS_PATH, JSON.stringify(entries, null, 2));
  return entry;
}

// -----------------------------------------------------------------------
// LLM call: OpenAI-compatible /chat/completions, works against Ollama,
// Groq, Together, OpenRouter, etc. without any code changes — only .env.
// The model's ONLY job is intent + slot extraction, returned as strict JSON.
// It never generates the actual spec value.
// -----------------------------------------------------------------------
const EXTRACTION_SYSTEM_PROMPT = `You are an intent parser for an auto shop voice assistant. Given a technician's spoken sentence, output ONLY a JSON object, no other text, no markdown fences, matching this shape:

{"intent": "lookup" | "log" | "unknown", "make": string|null, "model": string|null, "part": string|null, "note": string|null}

Rules:
- "intent":"lookup" when the tech is asking for a spec, torque value, capacity, fluid type, or known issue.
- "intent":"log" when the tech is dictating something to save to the work order (phrases like "log that", "note that", "add to the ticket").
- "make"/"model": the vehicle brand/model mentioned, or null if none.
- "part": the part or spec category being asked about (e.g. "oil pan bolts", "coolant capacity", "known issue"), or null.
- "note": the exact text to log, only when intent is "log". Otherwise null.
- If you cannot confidently classify, use "intent":"unknown".
- Output valid JSON only.`;

async function extractIntent(transcript) {
  const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: "system", content: EXTRACTION_SYSTEM_PROMPT },
        { role: "user", content: transcript },
      ],
      temperature: 0,
    }),
  });

  if (!resp.ok) {
    throw new Error(`LLM endpoint returned ${resp.status}: ${await resp.text()}`);
  }

  const data = await resp.json();
  const raw = data.choices?.[0]?.message?.content?.trim() || "";
  const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  return JSON.parse(cleaned);
}

// -----------------------------------------------------------------------
// Local fallback if the LLM endpoint isn't reachable (e.g. Ollama not
// running, no internet for a cloud endpoint, key missing). Keeps the demo
// working even with zero LLM configured — same rule-based logic as the
// free edition, just used as a safety net here rather than the default path.
// -----------------------------------------------------------------------
const LOG_TRIGGERS = ["log that", "note that", "add to the ticket", "add to the work order", "write down", "save that", "put on the ticket"];

function fallbackExtract(transcript) {
  const low = transcript.toLowerCase();
  const logTrigger = LOG_TRIGGERS.find((t) => low.includes(t));
  if (logTrigger) {
    const after = transcript.slice(low.indexOf(logTrigger) + logTrigger.length).trim();
    return { intent: "log", make: null, model: null, part: null, note: after || transcript };
  }
  return { intent: "lookup", make: transcript, model: transcript, part: transcript, note: null };
}

// -----------------------------------------------------------------------
// Main endpoint
// -----------------------------------------------------------------------
app.post("/api/chat", async (req, res) => {
  try {
    const { transcript, sessionId } = req.body;
    if (!transcript || !sessionId) {
      return res.status(400).json({ error: "transcript and sessionId are required" });
    }

    let parsed;
    let usedFallback = false;
    try {
      parsed = await extractIntent(transcript);
    } catch (err) {
      console.warn("LLM extraction failed, using local fallback:", err.message);
      parsed = fallbackExtract(transcript);
      usedFallback = true;
    }

    if (parsed.intent === "log") {
      const note = parsed.note || transcript;
      await logNote(note, sessionId);
      return res.json({ reply: `Logged: "${note}".`, usedFallback });
    }

    if (parsed.intent === "lookup") {
      const result = await lookupSpec(parsed);
      if (result.found) {
        return res.json({
          reply: `${result.vehicleLabel}: ${result.partLabel} is ${result.value}.`,
          usedFallback,
        });
      }
      if (result.reason === "no_part") {
        return res.json({
          reply: `I have the ${result.vehicleLabel} on file, but not sure which spec you need. I've got: ${result.available.join(", ")}.`,
          usedFallback,
        });
      }
      return res.json({
        reply: "I didn't catch the make or model. Try naming it directly, like 'Ford F-150'.",
        usedFallback,
      });
    }

    return res.json({
      reply: "I didn't catch that. Ask for a spec, or say 'log that' to save a note.",
      usedFallback,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/workorders", async (_req, res) => {
  const raw = await fs.readFile(WORKORDERS_PATH, "utf-8");
  res.json(JSON.parse(raw));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`WrenchVoice (open-source LLM) running at http://localhost:${PORT}`);
  console.log(`LLM endpoint: ${LLM_BASE_URL} | model: ${LLM_MODEL}`);
});
