<div align="center">

**[🇷🇺 Русский](README.md)** | **🇬🇧 English**

# 🎨 Usatyi Hudojnik (`UsatyiHudojnik`)

**Autonomous AI companion for Minecraft 26.3 with live neural voice, structure protection, long-horizon planning, and an in-game Fabric control panel**  
Listens and replies in voice chat, builds and maintains a base autonomously, protects structures, and can be controlled in-game via **`Home`**.

[![Minecraft](https://img.shields.io/badge/Minecraft-26.3%20Fabric-10b981?style=for-the-badge)](https://github.com/SPIDIKSY/usatiyhudozhik)
[![Java](https://img.shields.io/badge/Java-25%20LTS-f97316?style=for-the-badge&logo=openjdk&logoColor=white)](#one-command-install)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](#one-command-install)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776ab?style=for-the-badge&logo=python&logoColor=white)](#one-command-install)
[![LLM](https://img.shields.io/badge/LLM-Qwen3%20%2B%20Cloud-7c3aed?style=for-the-badge)](#dual-tier-ai)

[![Telegram Chat](https://img.shields.io/badge/Telegram%20Chat-Feedback%20%26%20Updates-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/spididyanty)
[![Donate](https://img.shields.io/badge/Support%20Project-daLink-8b5cf6?style=for-the-badge&logo=heart&logoColor=white)](https://dalink.to/spidiksy)
[![Antigravity RU](https://img.shields.io/badge/Another%20Project-Antigravity%20RU-6366f1?style=for-the-badge)](https://github.com/SPIDIKSY/antigravity-ru)

</div>

---

> [!TIP]
> **Ideas, bug reports, or questions?**  
> Join our Telegram chat **[t.me/spididyanty](https://t.me/spididyanty)**! You can also support development via **[daLink](https://dalink.to/spidiksy)**.

---

## One-Command Install

The installer works on **Windows, Linux, and macOS**. It checks and installs **Java 25 JDK** (required to build the Minecraft 26.3 Fabric client mod), **Node.js 22+**, **Python 3**, dependencies, downloads the Piper voice model, builds the mod `.jar`, and sets up **Ollama** models.

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/SPIDIKSY/usatiyhudozhik/main/install.ps1 | iex
```

### Linux / macOS (Bash)

```bash
curl -fsSL https://raw.githubusercontent.com/SPIDIKSY/usatiyhudozhik/main/install.sh | bash
```

<details>
<summary><b>Manual installation & flags (if cloned locally or installing mod directly into launcher)</b></summary>
<br>

```bash
git clone https://github.com/SPIDIKSY/usatiyhudozhik.git
cd usatiyhudozhik
```

**Windows (auto-copy built `.jar` to your Modrinth / Prism / Minecraft mods folder):**
```powershell
.\install.ps1 -ModsDir "C:\Users\<USER>\AppData\Roaming\ModrinthApp\profiles\<PROFILE>\mods"
```

**Linux / macOS:**
```bash
bash install.sh --mods-dir ~/.local/share/ModrinthApp/profiles/<PROFILE>/mods
```

Available flags for `node scripts/install.mjs`:
- `--mods-dir <path>` — copy built `hudojnik-control-1.0.0.jar` directly into your `mods` directory;
- `--skip-voice` — skip Python `.venv` and Piper voice model setup;
- `--skip-mod` — skip Gradle build of the Fabric client mod;
- `--skip-ollama` — skip pulling Ollama models;
- `--force-npm` — force reinstall of `node_modules`.

</details>

---

## Key Features

| Feature | How it works |
|---|---|
| **Live Voice & Hearing** | Connects via Simple Voice Chat, transcribes speech on GPU (`Faster Whisper Turbo`) and replies using offline neural TTS (`PiperVoice` `ru_RU-denis-medium`, with Silero fallback). Stops mid-speech on `"Stop!"`. |
| **Client-Side Control Mod (`Home`)** | Runs only on the owner's (`SPIDIDY`) Fabric 26.3 client — no server mod or bot OP needed. Provides a color-coded HUD overlay and one-click control GUI. |
| **Dual-Tier AI** | Fast chat/commands use the cloud cascade or local `hudojnik-instruct` (`qwen3:4b-instruct`), while long-horizon base planning runs locally on `qwen3-coder:30b` (planning 2–4 validated steps ahead). |
| **Persistent Memory & Asset Registry** | `SQLite + FTS5 + EmbeddingGemma` tracks memories, structures (`AssetRegistry`), and resumable mining/crafting progress (recovering automatically if a tool breaks). |
| **Territory & VeinMiner Guard** | `homeZone` bounds base building while letting the bot roam and harvest natural blocks nearby; protected structures are safe, and server-side VeinMiner is disabled for the bot via `veinminer:join` (`2.14.0`) + sneak reset. |
| **Zero-LLM Survival Reflexes** | Instant creeper evasion (visual + 26.3 occluded audio), lava/water escape, hunger management, and bare-hand stone-breaking prevention. |

---

## Quick Start

1. **Server settings:** set `host` and `port` in [mindcraft-ce/settings.js](mindcraft-ce/settings.js).
2. **Optional cloud keys:** the installer creates [mindcraft-ce/keys.json](mindcraft-ce/keys.example.json) from the template (`keys.json` is gitignored). Leave empty or set `HUDOJNIK_CLOUD=0` for 100% offline Ollama mode.
3. **Client mod:** place `hudojnik-client-mod/build/libs/hudojnik-control-1.0.0.jar` into your Fabric 26.3 `mods` folder.
4. **Run the bot:**

```powershell
cd mindcraft-ce
$env:HUDOJNIK_ACTIONBAR='1'
$env:HUDOJNIK_CLOUD='1'          # set '0' for fully offline mode
$env:HUDOJNIK_EMBED_MEMORY='1'
$env:HUDOJNIK_RUNTIME_METRICS='1'
node main.js
```

```bash
cd mindcraft-ce
HUDOJNIK_ACTIONBAR=1 HUDOJNIK_CLOUD=1 HUDOJNIK_EMBED_MEMORY=1 HUDOJNIK_RUNTIME_METRICS=1 node main.js
```

---

## In-Game Controls (`Home`)

Press **`Home`** in Minecraft (rebindable in Controls):

| Control | Function |
|---|---|
| **Status / HP / Hunger / Base** | Live bot state with contextual colors (`red` danger, `yellow` thinking/listening, `green` working, `aqua` idle, `gray` paused) |
| **Stop / Approach / Follow** | Instantly interrupts tasks, calls the bot over, or toggles follow mode |
| **Teleport Here** | Sends `/tp UsatyiHudojnik @s` from the owner's client |
| **Resume / Pause Autonomy** | Starts or pauses autonomous base survival |
| **Base Here (33x33) / Unlink Base** | Sets a new `homeZone` around `SPIDIDY` or clears the previous region |
| **Command Input** | Auto-focused prompt box for arbitrary natural-language instructions |

---

## Dual-Tier AI

| Tier | Engine | Purpose |
|---|---|---|
| **Deterministic Layer (0 ms)** | `IntentEngine`, `ReflexEngine`, `MotionArbiter` | Instant stop, compound commands, creeper evasion, water/lava escape, `canHarvest` and VeinMiner guards |
| **Fast Dialogue & Orders** | `CloudModelBridge` (`Tooken` / `OpenRouter` / `Gemini`) -> `ollama/hudojnik-instruct` | Low-latency natural replies in voice/text chat |
| **Long-Horizon Strategist** | `ollama/qwen3-coder:30b` (`OllamaRuntime.plan()`) | Plans 2–4 sequential base development tasks every ~90s based on time of day, inventory, and shelter progress |
| **Hybrid Memory** | `ollama/embeddinggemma` + SQLite FTS5 | Semantic recall and asset tracking in `cognition.sqlite` |

---

## Project Architecture

```text
[SPIDIDY Client (Fabric 26.3 + Java 25)]
  ├─ hudojnik-client-mod (Home GUI + top-left HUD)
  │     └─ HTTP GET/POST http://127.0.0.1:8080/api/hudojnik/{status,action}
  │           ▲
  └─ Simple Voice Chat <──► VoiceTest/ ──► mindcraft-ce/src/voice/bridge.js
                                                  │ JSON-RPC (48 kHz PCM)
                                                  ▼
                                            voice/voice_engine.py
                                            (Whisper Turbo + Piper / Silero)

[Bot Core mindcraft-ce (Node.js ESM + @wp2508/mineflayer 26.3)]
  ├─ main.js + src/mindcraft/mindserver.js (HTTP API :8080 + agent runtime)
  └─ src/agent/harness/
       ├─ controller.js + scenarios.js + policy.js (base AI + qwen3-coder:30b strategist)
       ├─ runtime-hub.js + veinminer-guard.js + territory.js (wiring + VeinMiner opt-out)
       ├─ reflex-engine.js + motion-arbiter.js + navigation.js (LLM-free survival)
       ├─ cloud-bridge.js + llm-runtime.js + model-router.js (model routing)
       └─ memory-engine.js + asset-registry.js + status.js (SQLite + actionbar)
```

| Directory / File | Role |
|---|---|
| [`mindcraft-ce/`](mindcraft-ce/) | Core bot, **Harness 3.0** cognitive loop, and local Control HTTP API |
| [`hudojnik-client-mod/`](hudojnik-client-mod/) | Client-side Fabric 26.3 mod (`Home` panel & HUD) |
| [`voice/`](voice/) | Python voice engine (`Faster Whisper Turbo` + `Piper TTS` + `Silero TTS`) |
| [`VoiceTest/`](VoiceTest/) | Simple Voice Chat client transport bridge for Mineflayer |
| [`scripts/install.mjs`](scripts/install.mjs) | Cross-platform installer (Windows / Linux / macOS) |

---

## Verification & Docs

```bash
cd mindcraft-ce
npx eslint src/agent/harness/*.js src/agent/harness/*.mjs src/voice/radio.js src/voice/bridge.js tests/harness_matrix.test.js
node --test src/agent/harness/*.test.mjs tests/harness_matrix.test.js
```

Technical docs (Russian): [mindcraft-ce/AGENTS.md](mindcraft-ce/AGENTS.md) · [Harness 3.0 Architecture](mindcraft-ce/docs/harness/architecture.md)

---

<div align="center">

### ❤️ Support the Project

If you like Usatyi Hudojnik, leave a ⭐ on the repo or support the author!

[![Telegram Chat](https://img.shields.io/badge/Telegram%20Chat-t.me%2Fspididyanty-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/spididyanty)
[![Donate](https://img.shields.io/badge/Donate%20via-daLink-8b5cf6?style=for-the-badge&logo=heart&logoColor=white)](https://dalink.to/spidiksy)

</div>
