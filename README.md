# 🔧 WrenchVoice (Open-Source LLM Edition)

**A hands-free voice agent for auto repair technicians — powered by an open-source LLM (Llama 3, Mixtral, etc.) via any OpenAI-compatible endpoint, configured entirely through environment variables. No key is ever hardcoded in source.**

Built for the Voice Agent Hackathon, Phase 3.

---

## The problem

A technician mid-job has grease on both hands, is holding a torque wrench, and needs to know the oil pan bolt spec for a 2019 F-150. Doing that today means stopping work, taking off a glove, unlocking a screen, and searching a manual app — 60–90 seconds lost, many times a day, and sometimes skipped entirely in favor of a risky guess.

Voice is the right interface here because **the hands are the bottleneck, not the attention** — a tech can talk while turning a wrench, but can't type while turning one.

## Who it's for

Independent repair shops and dealership service bays — the technician at the vehicle, not the front-desk service advisor.

## What's different about this edition

The [free edition](../wrenchvoice-free) uses hand-written keyword rules to figure out what the tech wants. That's $0 to run but brittle — it only understands phrasing close to what it was taught.

This edition swaps that for a real **open-source LLM** doing intent and slot extraction — it understands much more natural, varied phrasing ("what should these bolts be torqued to on the Civic?" works just as well as "torque spec for oil pan bolts"). Two important design choices:

1. **The LLM only extracts intent + which vehicle/part is meant — it never states the actual spec value.** The real number always comes from `data/vehicle_specs.json`. A model that "hallucinates" still can't invent a torque spec, because it's never asked for one.
2. **Every config value — endpoint URL, model name, API key — comes from environment variables**, read via `dotenv` in `.env`. There is no key or endpoint hardcoded anywhere in `server.js`. `.env` is git-ignored, so nothing sensitive ever reaches the repo.

If the configured LLM endpoint is unreachable (not running, no key, no internet), the server automatically falls back to the same rule-based parser as the free edition for that one request, so a misconfigured `.env` degrades gracefully instead of crashing the demo. Every response includes a `usedFallback` flag so you can see which path served it.

## Setup

**Requirements:** Node.js 18+, Google Chrome (for the Web Speech API mic/TTS).

```bash
git clone <this-repo-url>
cd wrenchvoice-opensource
npm install
cp .env.example .env
```

Now pick **one** of these for your `.env` — both are genuinely free:

### Option A — Ollama (fully local, open-source model, no API key, no internet needed after setup)

1. Install Ollama: https://ollama.com
2. Pull an open-source model:
   ```bash
   ollama pull llama3.2
   ```
3. Ollama runs its own local server automatically on `localhost:11434`. Leave `.env` as-is:
   ```
   LLM_BASE_URL=http://localhost:11434/v1
   LLM_MODEL=llama3.2
   LLM_API_KEY=ollama
   ```

### Option B — Groq (free cloud tier, open-source models, faster than most laptops running Ollama)

1. Get a free key at https://console.groq.com/keys
2. Edit `.env`:
   ```
   LLM_BASE_URL=https://api.groq.com/openai/v1
   LLM_MODEL=llama-3.3-70b-versatile
   LLM_API_KEY=gsk_your_real_key_here
   ```

Either way, the code itself never changes — only `.env` does. That's the point of routing everything through `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`.

### Run it

```bash
npm start
```

You'll see which endpoint and model it's using logged on startup:
```
WrenchVoice (open-source LLM) running at http://localhost:3000
LLM endpoint: http://localhost:11434/v1 | model: llama3.2
```

Open `http://localhost:3000`, tap the mic, and talk — or use the example buttons if your mic isn't cooperating.

---

## Architecture

```
 ┌─────────────────────┐        transcript        ┌────────────────────────────┐
 │   Browser (client)   │ ───────────────────────▶ │   Express server            │
 │  Web Speech API STT  │                          │   (server.js)               │
 │  Web Speech API TTS  │ ◀─────────────────────── │                             │
 │  index.html          │      spoken reply text    │  1. extractIntent()         │
 └─────────────────────┘                           │     → open-source LLM       │
                                                    │       (Ollama/Groq/etc.,    │
                                                    │        config via .env)     │
                                                    │     → returns JSON:          │
                                                    │       {intent, make, model,  │
                                                    │        part, note}           │
                                                    │                             │
                                                    │  2. grounded lookup/log      │
                                                    │     → vehicle_specs.json     │
                                                    │     → workorders.json        │
                                                    │                             │
                                                    │  (falls back to local rules  │
                                                    │   if LLM endpoint fails)      │
                                                    └────────────────────────────┘
```

- **STT/TTS**: browser-native Web Speech API, free.
- **Understanding**: an open-source LLM, called via a plain OpenAI-compatible `/chat/completions` request — works identically against Ollama (local) or Groq (cloud) since both expose that same API shape. See `extractIntent()` in `server.js`.
- **Grounding**: `lookupSpec()` and `logNote()` never touch the LLM — they only read/write local JSON files, so the actual data returned is always exactly what's on file.
- **Resilience**: `fallbackExtract()` mirrors the free edition's keyword logic and kicks in automatically if the LLM call throws (network error, bad key, model not pulled yet).

## Trade-offs

- **Ollama needs a decent machine** — a 3B–8B parameter model like `llama3.2` runs fine on most modern laptops, but response latency depends on your hardware. Groq is faster and free but requires internet + a signup.
- **Slot extraction can still misfire** on very ambiguous phrasing — the LLM is only asked to extract structured fields, not answer directly, which limits (but doesn't eliminate) failure modes.
- **Still a small, hand-built spec sheet** (8 vehicles) — the grounding data, not the language understanding, is now the main limiting factor.
- **No streaming / barge-in** — same as the other editions; the LLM call, lookup, and TTS happen in a simple request/response cycle.

## Next steps if this kept going

1. Swap Web Speech API for Deepgram STT + ElevenLabs TTS behind Vapi or LiveKit for true hands-free use on a headset.
2. Expand `vehicle_specs.json` into real retrieval over service manuals (RAG), so the LLM's improved language understanding has a much bigger, real dataset to ground against.
3. Add response caching for repeated common queries to cut LLM latency in a busy shop.
4. Wire `logNote()` into a real shop management API instead of a flat file.

---

## Team

Solo submission.
