# Усатый Художник — Workspace Rules & Map

Основной проект бота расположен в [mindcraft-ce/](mindcraft-ce/).
Перед любой работой в репозитории обязательно прочитай [mindcraft-ce/AGENTS.md](mindcraft-ce/AGENTS.md) и документацию [mindcraft-ce/docs/harness/architecture.md](mindcraft-ce/docs/harness/architecture.md).

## Карта проекта для ИИ-агентов
- **Точка входа**: [mindcraft-ce/main.js](mindcraft-ce/main.js) + [mindcraft-ce/src/mindcraft/mindserver.js](mindcraft-ce/src/mindcraft/mindserver.js)
- **Игровой Runtime и цикл агента**: [mindcraft-ce/src/agent/agent.js](mindcraft-ce/src/agent/agent.js), [mindcraft-ce/src/agent/harness/runtime-hub.js](mindcraft-ce/src/agent/harness/runtime-hub.js), [mindcraft-ce/src/agent/harness/controller.js](mindcraft-ce/src/agent/harness/controller.js)
- **Навыки и действия**: [mindcraft-ce/src/agent/harness/skill-registry.js](mindcraft-ce/src/agent/harness/skill-registry.js), [mindcraft-ce/src/agent/harness/skill-actions.js](mindcraft-ce/src/agent/harness/skill-actions.js), [mindcraft-ce/src/agent/harness/scenarios.js](mindcraft-ce/src/agent/harness/scenarios.js), [mindcraft-ce/src/agent/library/skills.js](mindcraft-ce/src/agent/library/skills.js)
- **Планирование и исполнение**: [mindcraft-ce/src/agent/harness/goal-engine.js](mindcraft-ce/src/agent/harness/goal-engine.js), [mindcraft-ce/src/agent/harness/planner.js](mindcraft-ce/src/agent/harness/planner.js), [mindcraft-ce/src/agent/harness/preparation.js](mindcraft-ce/src/agent/harness/preparation.js), [mindcraft-ce/src/agent/harness/adaptive-executor.js](mindcraft-ce/src/agent/harness/adaptive-executor.js), [mindcraft-ce/src/agent/harness/requests.js](mindcraft-ce/src/agent/harness/requests.js)
- **Рефлексы, движение и защита территории**: [mindcraft-ce/src/agent/harness/reflex-engine.js](mindcraft-ce/src/agent/harness/reflex-engine.js), [mindcraft-ce/src/agent/harness/motion-arbiter.js](mindcraft-ce/src/agent/harness/motion-arbiter.js), [mindcraft-ce/src/agent/harness/navigation.js](mindcraft-ce/src/agent/harness/navigation.js), [mindcraft-ce/src/agent/harness/territory.js](mindcraft-ce/src/agent/harness/territory.js), [mindcraft-ce/src/agent/harness/veinminer-guard.js](mindcraft-ce/src/agent/harness/veinminer-guard.js)
- **Понимание команд и права игроков**: [mindcraft-ce/src/agent/harness/intent-engine.js](mindcraft-ce/src/agent/harness/intent-engine.js), [mindcraft-ce/src/agent/harness/request-policy.js](mindcraft-ce/src/agent/harness/request-policy.js), [mindcraft-ce/src/agent/harness/player-config.js](mindcraft-ce/src/agent/harness/player-config.js)
- **Память и опыт**: [mindcraft-ce/src/agent/harness/memory-engine.js](mindcraft-ce/src/agent/harness/memory-engine.js), [mindcraft-ce/src/agent/harness/asset-registry.js](mindcraft-ce/src/agent/harness/asset-registry.js), [mindcraft-ce/src/agent/harness/task-memory.js](mindcraft-ce/src/agent/harness/task-memory.js), [mindcraft-ce/src/agent/harness/experience-engine.js](mindcraft-ce/src/agent/harness/experience-engine.js)
- **Модели и контекст**: [mindcraft-ce/src/agent/harness/model-router.js](mindcraft-ce/src/agent/harness/model-router.js), [mindcraft-ce/src/agent/harness/llm-runtime.js](mindcraft-ce/src/agent/harness/llm-runtime.js), [mindcraft-ce/src/agent/harness/cloud-bridge.js](mindcraft-ce/src/agent/harness/cloud-bridge.js), [mindcraft-ce/src/agent/harness/context-compiler.js](mindcraft-ce/src/agent/harness/context-compiler.js)
- **Голос**: [mindcraft-ce/src/voice/bridge.js](mindcraft-ce/src/voice/bridge.js), [mindcraft-ce/src/voice/radio.js](mindcraft-ce/src/voice/radio.js), [voice/voice_engine.py](voice/voice_engine.py), [VoiceTest/](VoiceTest/)
- **Клиентский мод и HTTP API**: [hudojnik-client-mod/](hudojnik-client-mod/) (Java 25 + Gradle, хоткей **`Home`**), [mindcraft-ce/src/agent/harness/control-api.js](mindcraft-ce/src/agent/harness/control-api.js)
- **Тесты и CI**: [mindcraft-ce/tests/](mindcraft-ce/tests/), [mindcraft-ce/src/agent/harness/*.test.mjs](mindcraft-ce/src/agent/harness/), [.github/workflows/ci.yml](.github/workflows/ci.yml)

## Запуск проверок
- JS-линтер и тесты: `cd mindcraft-ce && npm run lint:harness && npm test`
- Сборка Fabric-мода: `cd hudojnik-client-mod && ./gradlew build --no-daemon` (Windows: `.\gradlew.bat build --no-daemon`)
- Проверка Python-голоса: `python -m py_compile voice/voice_engine.py voice/voice_text.py`
- Проверка патчей: `cd mindcraft-ce && npx patch-package --error-on-fail`

## Непреложные ограничения
1. Не обходить `MotionArbiter` при управлении телом/навигацией/экипировкой/ломанием.
2. Не запускать задачи в обход `HarnessRuntimeHub.executeGoal` / `AdaptiveExecutor` / `SkillRegistry`.
3. Не возвращать фиктивный `ok: true` при отсутствии обработчика или непрогруженном чанке.
4. Не ломать патчи `mindcraft-ce/patches/` и не обновлять `@wp2508/*` зависимости без пересборки патчей.
5. Не выдавать боту OP, не включать `allow_insecure_coding`, не коммитить `keys.json` и `cognition.sqlite`.
