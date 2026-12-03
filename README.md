# Усатый Художник (`UsatyiHudojnik`)

Автономный ИИ-напарник для **Minecraft 26.3** на базе Mindcraft CE (`@wp2508/mineflayer`), голосового движка, когнитивной архитектуры **Harness 3.0** и клиентского Fabric-мода управления.

## Архитектура и связи компонентов

```text
[Клиент игрока SPIDIDY (Fabric 26.3)]
  ├─ hudojnik-client-mod (клавиша Home, верхний HUD)
  │     └─ HTTP GET/POST http://127.0.0.1:8080/api/hudojnik/{status,action}
  │           ▲
  │           ▼
  └─ Simple Voice Chat <──► VoiceTest/package/lib/index.js ──► mindcraft-ce/src/voice/bridge.js
                                                                      │ JSON-RPC (stdin/stdout)
                                                                      ▼
                                                              voice/voice_engine.py
                                                              (Whisper Turbo CUDA + Piper TTS / Silero)

[Ядро бота mindcraft-ce (Node.js ESM)]
  ├─ src/mindcraft/mindserver.js ── монтирует control-api.js (:8080)
  ├─ src/agent/agent.js ── маршрутизация сообщений и команд через Harness 3.0
  └─ src/agent/harness/
       ├─ controller.js (IslandHarness: homeZone + долгое планирование qwen3-coder:30b)
       ├─ runtime-hub.js (сборка подсистем + отключение VeinMiner через veinminer:join)
       ├─ cloud-bridge.js (быстрый диалог: Tooken -> OpenRouter -> Gemini -> Ollama)
       ├─ reflex-engine.js + motion-arbiter.js + navigation.js (мгновенное выживание без LLM)
       ├─ memory-engine.js + asset-registry.js (SQLite + FTS5 + EmbeddingGemma)
       └─ status.js (цветной русский actionbar, harness-status.json, survival-test.jsonl)
```

## Основные возможности

- **Двухуровневый ИИ:**
  - *Быстрый диалог и команды*: облачный каскад (`CloudModelBridge`: Tooken Club / OpenRouter / Gemini) с автоматическим переходом на локальную Ollama `hudojnik-instruct` (`qwen3:4b-instruct`, 8192 ctx).
  - *Долгое планирование развития базы*: локальная **`qwen3-coder:30b`** (`OllamaRuntime.plan()`, `think: false`, таймаут `65` с) строит очередь из 2–4 шагов, строго проверяемых через `validatePlanQueue`.
- **Голосовое общение:** распознавание речи на GPU (`Faster Whisper Turbo`) + живой офлайн-голос `Piper` (`ru_RU-denis-medium`, с резервом на `Silero`), групповой радиоканал Simple Voice Chat и мгновенная остановка речи/действий по `"Стоп!"`.
- **Клиентский мод (`hudojnik-client-mod`):** открывает панель управления по клавише **`Home`** на клиенте `SPIDIDY` без установки серверного мода и без выдачи боту прав OP. Показывает цветной статус, HP, голод, координаты базы, кнопки (`Стоп`, `Ко мне`, `Иди за мной`, `Телепорт сюда`, `Автономка`, `База здесь 33x33`, `Отвязать базу`) и строку произвольных приказов.
- **Безопасная территория и VeinMiner:** `homeZone` задаёт зону домашнего строительства, позволяя свободно передвигаться и добывать природные ресурсы вокруг базы; при подключении к серверу бот отправляет handshake `veinminer:join` (`2.14.0`) и сбрасывает `sneak`, чтобы не активировать серверный VeinMiner.

## Быстрый старт

1. **Настроить ключи (локально, не коммитить):** скопировать нужные ключи в `mindcraft-ce/keys.json` (файл в `.gitignore`).
2. **Поднять модели в Ollama:** `hudojnik-instruct`, `qwen3-coder:30b`, `embeddinggemma`.
3. **Запустить бота** (в `mindcraft-ce/`):
   ```powershell
   $env:HUDOJNIK_ACTIONBAR='1'
   $env:HUDOJNIK_CLOUD='1'
   $env:HUDOJNIK_EMBED_MEMORY='1'
   $env:HUDOJNIK_RUNTIME_METRICS='1'
   node main.js
   ```
4. **Собрать клиентский мод** (в `hudojnik-client-mod/`, Java 25):
   ```powershell
   .\gradlew.bat build --no-daemon
   ```
   Готовый `.jar` из `hudojnik-client-mod/build/libs/` копируется в папку `mods` клиента Fabric 26.3.

## Проверки

В `mindcraft-ce/`:
```powershell
npx eslint src/agent/harness/*.js src/agent/harness/*.mjs src/voice/radio.js src/voice/bridge.js tests/harness_matrix.test.js
node --test src/agent/harness/*.test.mjs tests/harness_matrix.test.js
```

Подробная документация по всем подсистемам: [mindcraft-ce/AGENTS.md](mindcraft-ce/AGENTS.md) и [mindcraft-ce/docs/harness/architecture.md](mindcraft-ce/docs/harness/architecture.md).
