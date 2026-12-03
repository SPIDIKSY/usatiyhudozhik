# Память и реестр имущества (SQLite + FTS5 + EmbeddingGemma)

## База данных
Путь: `bots/UsatyiHudojnik/cognition.sqlite` (в тестах `:memory:`). Движок — встроенный в Node.js 24.15 `node:sqlite` (`DatabaseSync`) с режимом WAL и FTS5 (`tokenize = 'unicode61'`, проверена кириллица).

## Таблицы
1. **`memories`** — хранит 10 типов: `episodic`, `semantic`, `spatial`, `social`, `procedural`, `inventory`, `experience`, `asset`, `working`, `identity`. Поля: `source`, `confidence`, координаты `(dimension, x, y, z)`, `expires_at`, `embedding BLOB` (768 float32 `embeddinggemma`).
2. **`memories_fts`** — полнотекстовый индекс по `mem_key`, `content`.
3. **`assets`** — реестр объектов (`house`, `shelter`, `mine`, `farm`, `chest`, `crafting_table`, `furnace`, `bed`, `camp`, `bridge`, `landmark`, `territory`) со статусами `verified`, `unverified_unloaded`, `needs_repair`, `damaged`, `lost`.
4. **`task_working_state`** и **`task_idempotency`** — рабочий стек активной задачи и токены идемпотентной фиксации шагов передачи/складирования.
5. **`experience_stats`** — статистика попыток, успехов и среднего времени по `(task_type, method)`.

## Защита от повторов и миграция
`migrateLegacyMemory()` без удаления оригиналов (резервная копия в `hudojnik-backups/pre-harness30-2026-12-01`) переносит данные `island-state.json` и старой памяти в `cognition.sqlite` и очищает повторяющиеся дубли ассистента из `memory.json`.
`AntiRepeatFilter` блокирует выдачу повторяющихся зацикленных реплик в реальном времени.
