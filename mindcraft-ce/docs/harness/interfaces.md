# Ключевые интерфейсы и контракты Harness 3.0

## `MemoryEngine(sqlitePath, options)`
- `remember(entry)` / `remember(namespace, kind, key, content, metadata, source, confidence)` — запись с дедупликацией по `(namespace, kind, mem_key)` и синхронизацией FTS5.
- `rememberWithEmbedding(entry)` — сохраняет запись и эмбеддинг float32 (`EmbeddingGemma`).
- `search(query, options)` / `search(namespace, query, limit)` — гибридный полнотекстовый поиск.
- `searchHybrid(query, options)` — объединение FTS5 и косинусного сходства векторов.
- `close()` — закрывает `DatabaseSync`.

## `AssetRegistry(dbOrPath, options)`
- `registerAsset(asset)` — регистрирует объект, объединяя дубли в радиусе 16 блоков для домов.
- `isProtectedBlock(pos, dimension)` — защищает постройки от поломки при навигации.
- `verifyInLoadedWorld(bot)` — ставит `unverified_unloaded` при выгруженном чанке, `needs_repair` при поломке на загруженном чанке, `verified` при совпадении.

## `MotionArbiter(bot)`
- Приоритеты `MOTION_PRIORITY`: `IDLE(10) < AUTONOMOUS(30) < TASK(50) < MANUAL(70) < REFLEX(95) < EMERGENCY_STOP(100)`.
- `acquire(owner, priority, reason, { onPreempt })` — выдаёт lease или блокирует запрос с меньшим приоритетом.
- `stopAll(reason)` — мгновенно сбрасывает pathfinder/pvp/control states.

## `AdaptiveExecutor` и `HybridPlanner`
- `planner.plan(goalSpec, worldSnapshot, reservation)` -> `{ ok, strategy, steps, tempInfra, reservations }`.
- `executor.executePlan(taskId, goal, planResult, ctx)` — ведёт стек фреймов с сохранением `progress` при частичной добыче и идемпотентным ключом `idempotentKey` для передач.

## `OllamaRuntime` и `CloudModelBridge`
- `OllamaRuntime`:
  - `chat({ messages, model, options, signal }) -> { text, metrics }` (`hudojnik-instruct`, таймаут `25` с, `keep_alive: 30m`).
  - `plan({ messages, options, signal }) -> { text, metrics }` (`qwen3-coder:30b`, `think: false`, таймаут `65` с, `keep_alive: 5m`).
  - `embed(input) -> number[]`, `getCapabilities()`.
- `validatePlanQueue(raw, allowed)` (`policy.js`) -> `{ goal, steps }` (до 4 уникальных шагов строго из `allowed`) или `null`.
- `CloudModelBridge` (`cloud-bridge.js`) — каскад провайдеров из `keys.json` / env с cooldown на 400–403/429 и `empty content`.

## HTTP API управления (`control-api.js`, `127.0.0.1:8080`)
- Доступ: `loopback` (`127.0.0.1` / `::1`) либо `Authorization: Bearer <controlToken>` при публичном бинде.
- `GET /api/hudojnik/status` -> `{ ok, agent, inGame, connected, status, homeZone, autonomousEnabled, house }`.
- `POST /api/hudojnik/action` (`{ action, message }`): `stop`, `approach`, `follow`, `island_resume`, `island_pause`, `island_clear`, `island_here`, `message`.

## Защита от VeinMiner (`veinminer-guard.js`)
- `encodeVeinminerJoinPayload(version = '2.14.0')` — кодирует `FriendlyByteBuf.writeUtf(version)` для канала `veinminer:join`.
- `disableVeinminerForBot(bot)` — отправляет `custom_payload` один раз на клиентское соединение (`WeakSet`), оставляя `readyToVeinmine = false`.
