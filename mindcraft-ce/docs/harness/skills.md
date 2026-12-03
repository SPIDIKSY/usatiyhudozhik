# Навыки, подготовка и временная инфраструктура

## `SkillRegistry` (`src/agent/harness/skill-registry.js`)
Встроенные навыки: `gather_block`, `craft_item`, `smelt_item`, `equip_item`, `navigate_to`, `escape_water`, `give_to_player`, `place_station`, `pickup_station`, `build_shelter`, `store_in_chest`, `inspect_asset`.
Перед выполнением `gather_block` по камню или руде проверяется наличие кирки в инвентаре.

## Защита от добычи рукой (`src/agent/harness/navigation.js`)
- `canBreakSafely(bot, block)` проверяет:
  1. Границы территории (`allowedAt`) и `AssetRegistry.isProtectedBlock`.
  2. Запрет случайной поломки сундуков, печей, верстаков, кроватей, стекла.
  3. Для блоков с `harvestTools` (камень, руды, глубинный сланец и т.д.) — обязательная проверка `block.canHarvest(tool.type)` и ограничение времени копания.
- При движении по миру `createSafeMovements` выставляет `canDig = false` по умолчанию.

## `PreparationEngine` и восстановление при поломке инструмента
Если кирка сломалась после добычи 12 из 32 блоков:
1. `AdaptiveExecutor` сохраняет `progress = 12` в `TaskMemory`.
2. `HybridPlanner.replanOnFailure` проверяет запасную кирку в инвентаре или строит цепочку крафта новой через `PreparationEngine` (плюс временный верстак с последующей уборкой через `pickup_station`).
3. После экипировки новой кирки задача продолжает добывать только оставшиеся 20 блоков.
4. Защита от бесконечных циклов ограничена `maxRecoveryAttempts`, `maxStackDepth` и счётчиком повторов сигнатуры состояния.
