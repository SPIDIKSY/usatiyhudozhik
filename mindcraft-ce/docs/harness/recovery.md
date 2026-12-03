# Восстановление после сбоев и резервные копии

## Резервные копии перед доработками
Снимки состояния сохранены локально (исключены из Git через `.gitignore`):
- `hudojnik-backups/pre-harness30-2026-12-01/` — снимок до внедрения Harness 3.0.
- `hudojnik-backups/pre-live-fix-2026-12-01/` — снимок до доработок живого теста и ключей.

## Идемпотентное восстановление задач
- При падении или прерывании задачи `TaskMemory` сохраняет стек шагов и текущий `progress` (например, 12 из 32 добытых блоков).
- Шаги с внешними эффектами (`give_to_player`, складирование в сундук) снабжаются ключом `idempotentKey` в таблице `task_idempotency` — повторный запуск после перезапуска не раздаёт предметы повторно.
- После завершения или отмены задачи `completeAndArchive` переносит итог в `episodic`-память и очищает временные строки рабочего стека.

## Сброс диагностических состояний без потери памяти
- Нельзя удалять `bots/UsatyiHudojnik/cognition.sqlite`, `bots/UsatyiHudojnik/memory.json` и `bots/UsatyiHudojnik/island-state.json`.
- При необходимости очистить трассировку достаточно удалить `bots/UsatyiHudojnik/logs/harness-events.jsonl` или `bots/UsatyiHudojnik/survival-test.jsonl`, либо собрать снимок командой `node scripts/collect-diagnostics.mjs`.
