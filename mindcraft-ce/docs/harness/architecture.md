# Архитектура Harness 3.0 («Усатый Художник»)

## Общий контур

```text
Входящие события (Чат / Голос SVC / Клиентская панель Home / События мира)
        │
        ├─> IntentEngine + player-config.js (права SPIDIDY vs PiDiDi, read-only без LLM)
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
                │ suspend()    │ LEASE (owner + token + epoch)
                ▼              │
[Единый контур задач и планирования]
        GoalEngine / ModelRouter (scoped AbortController: chat / plan / embed)
                │
                ▼
        HybridPlanner (HTN + GOAP) + PreparationEngine <── AssetRegistry + ExperienceEngine
                │
                ▼
        AdaptiveExecutor + TaskMemory + ResourceReservation + SkillRegistry (skill-actions.js)
                │
                ▼
        Observability (JSONL без секретов) + HUD Status (actionbar + harness-status.json)
```

## Принцип интеграции в `mindcraft-ce`
1. **Единая сборка и точка запуска**: `IslandHarness` (`src/agent/harness/controller.js`) создаёт `HarnessRuntimeHub` (`src/agent/harness/runtime-hub.js`), подключает `MotionArbiter`, `HearingEngine`, `ReflexEngine`, `disableVeinminerForBot` и привязывает все игровые навыки через `createDefaultSkillActions` (`src/agent/harness/skill-actions.js`).
2. **Единый исполнитель задач**: и ручные поручения владельца (`src/agent/harness/requests.js`), и автономные цели (`IslandHarness.step` + `GoalEngine`) строят план через `HybridPlanner` и выполняют его через `HarnessRuntimeHub.executeGoal()` -> `AdaptiveExecutor` + `SkillRegistry` + `MotionArbiter`.
3. **Защита движения и отмена**: `MotionArbiter` проверяет токен и эпоху владельца (`isOwner`), обнуляет устаревшие токены при `release`/`stopAll`/`death`/`end`, прерывает `pathfinder`, `pvp`, `digging`, `fishing` и `collectBlock`. Старые режимы в `src/agent/modes.js` (`creeper_escape`, `self_preservation`, `self_defense`, `idle_staring`, `autoEat`) уступают управление `ReflexEngine` и `MotionArbiter`.
4. **Чтение без прерывания работы**: `IntentEngine` и `readOnly()` отвечают на запросы инвентаря, статуса, построек и слуха без остановки текущей задачи и без искажения повторяющихся фактических ответов (`AntiRepeatFilter` с `allowRepeat: true`).
5. **Разделение LLM и отмена**: `ModelRouter` управляет независимыми `AbortController` по ролям (`chat`, `plan`, `embed`). Отмена облачного запроса в `CloudModelBridge` не запускает резервную локальную модель.
6. **Безопасность и ограничения**: права игроков централизованы в `src/agent/harness/player-config.js` (переопределяется через `bots/players.json` или `HUDOJNIK_OWNER`). `Control API` валидирует имена агентов (`^[A-Za-z0-9_]{1,16}$`), действия и всегда подставляет проверенного владельца. При работе на offline/cracked Minecraft-сервере для чувствительных операций рекомендуется локальная панель `Home` или локальный `Control API` с `MINDCRAFT_CONTROL_TOKEN`.
