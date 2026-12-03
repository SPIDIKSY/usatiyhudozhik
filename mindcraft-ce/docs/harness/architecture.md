# Архитектура Harness 3.0 («Усатый Художник»)

## Общий контур

```
[Пакеты MC 26.3 + Звуки + Голос + Клиентский мод]
        │
        ├─> HearingEngine (0-based soundsArray, окклюзия)
        ├─> WorldEngine (observedFacts / staleObservations / assumptions)
        ├─> Control API (:8080 /api/hudojnik/*) <── hudojnik-client-mod (Home + HUD)
        ├─> disableVeinminerForBot (veinminer:join + запрет sneak перед dig)
        └─> VoiceRadioManager + bridge.js (SVC радиоканал + Whisper Turbo + Piper TTS / Silero)
                │
                ▼
[Быстрый слой выживания — без LLM]
        ReflexEngine <──> MotionArbiter <──> Safe Navigation & escapeWater
                │              ▲
                │ suspend      │ TASK lease
                ▼              │
[Понимание и планирование]     │
        IntentEngine ──> ModelRouter (код -> Ollama chat/planner или CloudModelBridge)
                │               ▲
                ▼               │ ContextCompiler (статический префикс 8192 ctx)
        IslandHarness (homeZone + стратег qwen3-coder:30b на 2–4 шага)
        PreparationEngine ──> HybridPlanner (HTN + GOAP) <── AssetRegistry + ExperienceEngine
                │
                ▼
        AdaptiveExecutor + TaskMemory + ResourceReservation + SkillRegistry
                │
                ▼
        Observability (JSONL без секретов) + HUD Status (цветной actionbar + survival-test.jsonl)
```

## Принцип интеграции в `mindcraft-ce`
1. Точка подключения — `IslandHarness` (`src/agent/harness/controller.js`), который создаёт `HarnessRuntimeHub` (`src/agent/harness/runtime-hub.js`) и при спавне отправляет `veinminer:join` через `veinminer-guard.js`.
2. HTTP API управления (`src/agent/harness/control-api.js`) монтируется в `src/mindcraft/mindserver.js` на `127.0.0.1:8080` и обслуживает клиентский Fabric-мод `hudojnik-client-mod` (localhost-only или `controlToken`).
3. Все входящие реплики для агента с активным harness проходят через `Agent.handleMessage` (`src/agent/agent.js`), где до запуска старого конвейера отрабатывают:
   - одиночный стоп (`"стой"`, `"стоп"`);
   - составные команды (`"Стой, подойди ко мне"`);
   - детерминированные read-only запросы (`инвентарь`, `дом`, `слух`, `личность`);
   - управление домашней зоной (`отвяжи остров`, `перенеси базу сюда`, `выживай самостоятельно`);
   - проверка прав (`SPIDIDY` vs `PiDiDi`).
4. Двухуровневый ИИ: быстрые ответы на голос/чат идут через `CloudModelBridge` (`tooken` -> `openrouter` -> `gemini` -> стандартные API) или локальную `hudojnik-instruct`; долгое планирование развития базы и `intent === 'plan'` идут на локальную `qwen3-coder:30b`.
5. Моды старого Mindcraft (`src/agent/modes.js`) подчинены `MotionArbiter`: например, `idle_staring` не вращает голову во время работы или рефлекса.
6. Старые тесты `tests/*.test.js` без `IslandHarness` не тронуты и продолжают работать изолированно.
