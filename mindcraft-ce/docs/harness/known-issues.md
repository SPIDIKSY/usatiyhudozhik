# Известные особенности и ограничения (Minecraft 26.3)

1. **Индексация звуков 26.3**:
   `@wp2508/minecraft-protocol` декодирует `ItemSoundHolder` с 0-based `soundId`, тогда как `minecraft-data('26.3').sounds` использует 1-based ключи, а `mineflayer` читает `sounds[soundId]` (со сдвигом на 1) и игнорирует `entity_sound_effect`.
   **Решение в Harness**: `HearingEngine` подписан напрямую на `sound_effect`, `entity_sound_effect` и `named_sound_effect` и резолвит `soundsArray[soundId]` без модификации `node_modules`.
2. **Зависание `bot.pathfinder.goto(new GoalFollow(...))`**:
   Второе переданное булево в `skills.js` игнорировалось, а `GoalFollow.isEnd()` всегда возвращает `false`.
   **Решение**: `defendSelf` использует `GoalNear` для сближения и `setGoal(GoalInvert)` с ограничением дистанции; навигация задач использует `navigateSafely` и `MotionArbiter`.
3. **Выгруженные чанки и `bot.blockAt`**:
   В `world-engine.js` и `asset-registry.js` возвращаемый `null` означает «чанк не загружен» (`unknown` / `unverified_unloaded`), никогда не интерпретируется как `air` и не удаляет постройку из реестра.
4. **VeinMiner (`veinminer-fabric`) на сервере**:
   Без клиентского пакета сервер считает бота ванильным игроком и автоматически запускает VeinMiner на подходящих блоках.
   **Решение**: `veinminer-guard.js` при входе отправляет `veinminer:join` (`2.14.0`), а `territory.js` сбрасывает `sneak` перед `dig`.
5. **Память GPU при работе `qwen3-coder:30b` вместе с Minecraft**:
   Модель занимает ~`19 GB` (`53% GPU / 47% CPU` на RTX 5070 `12 GB` VRAM + `32 GB` RAM; ~`40–51` с холодная загрузка, ~`9.2` с тёплый отклик).
   **Решение**: модель используется только как стратег долгого планирования (`keep_alive: '5m'`, таймаут `65` с, `think: false`), не задерживая быстрый чат и рефлексы.
6. **Старый ESLint-долг базового Mindcraft**:
   Файлы `src/agent/modes.js` и `src/utils/mcdata.js` содержат унаследованные предупреждения/ошибки ESLint до появления Harness. Все модули `src/agent/harness/*.js`, `src/agent/harness/*.mjs` и `src/voice/radio.js` поддерживаются с `0` ошибок ESLint.
7. **Блокировка `edge-tts` и Gemini по региону/квотам**:
   `edge-tts` отключён (код `1006` без VPN); основной TTS полностью офлайн через Piper (`ru_RU-denis-medium`) + Silero fallback. Нерабочие ключи в `CloudModelBridge` автоматически уходят в cooldown.
