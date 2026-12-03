# Подсистемы и модули Harness 3.0

| Подсистема | Файл | Ответственность |
|---|---|---|
| Assembly Hub | `src/agent/harness/runtime-hub.js` | Связывает все модули 3.0 в `IslandHarness` и вызывает `disableVeinminerForBot` |
| Controller | `src/agent/harness/controller.js` | Автономный цикл базы (`homeZone`), очередь долгого планирования (`qwen3-coder:30b`) |
| Scenarios & Policy | `src/agent/harness/scenarios.js`, `policy.js`, `requests.js`, `request-policy.js` | Крафт, добыча, постройка дома, расчистка травы, посадка саженцев, рыбалка, установка печи/сундука/факелов, валидация JSON-планов `validatePlanQueue` |
| Territory & Veinminer Guard | `src/agent/harness/territory.js`, `veinminer-guard.js` | Границы `homeZone`, защита построек, сброс `sneak` перед `dig` и handshake `veinminer:join` |
| Control API | `src/agent/harness/control-api.js` | Локальный HTTP API `/api/hudojnik/status` и `/api/hudojnik/action` для `hudojnik-client-mod` |
| Cloud Bridge | `src/agent/harness/cloud-bridge.js` | Облачный каскад диалога (Tooken Club -> OpenRouter `:free` -> Gemini -> стандартные провайдеры) с cooldown и fallback |
| Hearing Engine | `src/agent/harness/hearing.js` | Звуковые пакеты 26.3 (`sound_effect`, `entity_sound_effect`), направление, окклюзия, подписка на опасные звуки |
| World Engine | `src/agent/harness/world-engine.js` | Снимок состояния: `observedFacts`, `staleObservations`, `assumptions` |
| Memory Engine | `src/agent/harness/memory-engine.js` | SQLite + FTS5 + EmbeddingGemma, 10 типов памяти, миграция и чистка зацикленных реплик |
| Asset Registry | `src/agent/harness/asset-registry.js` | Учёт построек/станций, защита блоков, проверка в загруженных чанках |
| Motion Arbiter | `src/agent/harness/motion-arbiter.js` | Единственный владелец движения/взгляда/экипировки по приоритетам |
| Navigation | `src/agent/harness/navigation.js` | Безопасные `Movements`, проверка `canHarvest`, выход из воды `escapeWater`, восстановление `NoPath` |
| Reflex Engine | `src/agent/harness/reflex-engine.js` | Криперы (зрение+слух), лава/огонь, утопление (с порогом O2 и cooldown), падение, еда, ближний бой |
| Skill Registry | `src/agent/harness/skill-registry.js` | Реестр навыков с предусловиями и откатом |
| Preparation & Reservation | `src/agent/harness/preparation.js`, `resource-reservation.js` | Проверка инструментов, верстака, печи, слотов и бронирование предметов |
| Task Memory | `src/agent/harness/task-memory.js` | Стек шагов, прогресс и идемпотентные токены в SQLite |
| Planner & Executor | `src/agent/harness/planner.js`, `adaptive-executor.js` | HTN-сценарии (с учётом `AssetRegistry`) + GOAP + продолжение после поломки инструмента |
| Intent, Experience, Goal | `src/agent/harness/intent-engine.js`, `experience-engine.js`, `goal-engine.js` | Русский разбор команд, права, `AntiRepeatFilter`, статистика и цели |
| LLM Runtime & Router | `src/agent/harness/llm-runtime.js`, `context-compiler.js`, `model-router.js` | `OllamaRuntime` (`hudojnik-instruct` + `qwen3-coder:30b` для планов), статический префикс 8192 ctx, маршрутизация |
| Observability & HUD | `src/agent/harness/observability.js`, `status.js`, `narration.js` | JSONL-логи с редактированием секретов, цветной actionbar, `harness-status.json`, `survival-test.jsonl` |
| Voice Radio & Bridge | `src/voice/radio.js`, `src/voice/bridge.js` | Групповой радиоканал SVC (`voicechat:create_group`), прерывание речи/LLM, связь с `voice_engine.py` |
