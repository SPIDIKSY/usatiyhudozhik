# Усатый Художник (`UsatyiHudojnik`) — Инструкция проекта

## Критические ограничения (НЕ НАРУШАТЬ)
1. **Зависимости Minecraft 26.3 модифицированы вручную** (`@wp2508/mineflayer`, `minecraft-protocol`, `minecraft-data` и `patches/`). Запрещён `npm install`, `npm update`, `npm audit fix` без анализа и резервной копии.
2. **Не удалять** память бота (`bots/UsatyiHudojnik/cognition.sqlite`, `memory.json`), сохранённый остров (`island-state.json`) и смежные компоненты (`../voice`, `../VoiceTest`, `../hudojnik-client-mod`).
3. **Безопасность**:
   - Боту не выдаётся OP.
   - `allow_insecure_coding` всегда `false` (никакого произвольного `eval`/выполнения кода LLM).
   - Секреты (`keys.json`, API-токены) не попадают в логи, диагностику и Git (`Observability` редактирует ключи).
   - Навигация по умолчанию строго неразрушающая (`canDig: false`); постройки в `AssetRegistry` и `territory.js` защищены; клиентский VeinMiner отключается через `veinminer-guard.js`.

## Принцип архитектуры (Harness 3.0)
**Заскриптовать механику, но не личность.**
- **Детерминированная механика:** рефлексы, выход из воды, проверка `canHarvest`, защита построек, подготовка и продолжение добычи после поломки кирки, SQLite-память, маршрутизация команд и отключение VeinMiner работают в коде.
- **Быстрый диалог:** `CloudModelBridge` (`tooken` -> `openrouter` -> `gemini` -> стандартные провайдеры) с fallback на локальную Ollama `ollama/hudojnik-instruct` (`qwen3:4b-instruct`, контекст `8192`).
- **Долгое планирование:** локальная `qwen3-coder:30b` (`OllamaRuntime.plan()`, `think: false`, таймаут `65` с) строит очередь шагов развития в `IslandHarness.choose()`.

## Личность и права
- Игровое имя: `UsatyiHudojnik` (Усатый Художник).
- `SPIDIDY` — владелец (полный доступ к управлению, поручениям, панели мода и границам домашней зоны `homeZone`).
- `PiDiDi` — другой игрок, в рамках ролевой шутки воспринимается как пёс; команды управления от `PiDiDi` не выполняются, оскорбления не вызывают атаку.

## Ключевые подсистемы (`src/agent/harness/` и `src/voice/`)
- `runtime-hub.js` (`HarnessRuntimeHub`) — единая сборка подсистем внутри `IslandHarness`.
- `controller.js` (`IslandHarness`) & `scenarios.js` & `policy.js` — автономное развитие базы (`homeZone`), расчистка мелкой растительности, крафт, стройка, рыбалка, установка печи/сундука/факелов, многошаговое планирование `validatePlanQueue`.
- `control-api.js` — HTTP API `/api/hudojnik/status` и `/api/hudojnik/action` внутри `src/mindcraft/mindserver.js` (для `hudojnik-client-mod`).
- `veinminer-guard.js` — отправка `veinminer:join` (`2.14.0`) и запрет авто-VeinMiner на сервере.
- `hearing.js` (`HearingEngine`) — обработка 26.3 пакетов звука по 0-based `soundsArray`, направление и окклюзия стеной.
- `world-engine.js` (`WorldEngine`) — разделение `[ФАКТЫ МИРА]`, `staleObservations` (непрогруженные чанки) и `assumptions`.
- `memory-engine.js` (`MemoryEngine`) — SQLite + FTS5 + EmbeddingGemma (10 типов памяти, дедупликация, TTL).
- `asset-registry.js` (`AssetRegistry`) — учёт построек и станций в SQLite; непрогруженные чанки получают `unverified_unloaded`.
- `motion-arbiter.js` (`MotionArbiter`) — единый арбитр физического управления и приоритетов.
- `reflex-engine.js` (`ReflexEngine`) — мгновенные рефлексы (крипер по зрению и слуху, лава/огонь, вода/воздух, падение, голод, ближний бой).
- `navigation.js` — неразрушающая навигация, проверка `canHarvest`, выход из воды `escapeWater`, каскад восстановления `NoPath`.
- `skill-registry.js`, `preparation.js`, `resource-reservation.js`, `planner.js`, `task-memory.js`, `adaptive-executor.js` — подготовка, стек подзадач, идемпотентность и продолжение после поломки инструмента.
- `intent-engine.js`, `experience-engine.js`, `goal-engine.js` — разбор русских команд, анти-повтор, статистика методов и автономные цели.
- `llm-runtime.js`, `context-compiler.js`, `model-router.js`, `cloud-bridge.js`, `observability.js`, `status.js` — маршрутизация моделей, KV-кеш Ollama, JSONL-телеметрия (`survival-test.jsonl`), цветной русский actionbar и JSON для мода.
- `src/voice/radio.js`, `src/voice/bridge.js` — Simple Voice Chat (`VoiceTest`) + Python голосовой движок (`../voice/voice_engine.py`: Whisper Turbo + Piper/Silero).

## Проверка перед завершением изменений
- `npx eslint <изменённые файлы>`
- `node --test src/agent/harness/*.test.mjs tests/harness_matrix.test.js`
- При необходимости регресса всего Mindcraft: `npm test`
- Подробная документация: [docs/harness/architecture.md](docs/harness/architecture.md).
