import { DatabaseSync } from 'node:sqlite';

export class TaskMemory {
    constructor(dbOrPath = ':memory:', options = {}) {
        this._ownsDb = !(dbOrPath && typeof dbOrPath.prepare === 'function');
        this.db = this._ownsDb ? new DatabaseSync(dbOrPath || ':memory:') : dbOrPath;
        this.namespace = options.namespace || 'UsatyiHudojnik';
        this.initSchema();
    }

    initSchema() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS task_working_state (
                task_id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                goal TEXT NOT NULL,
                status TEXT NOT NULL,
                state_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS task_idempotency (
                step_token TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                task_id TEXT NOT NULL,
                outcome_json TEXT NOT NULL,
                committed_at INTEGER NOT NULL
            );
        `);
    }

    saveTask(taskState, now = Date.now()) {
        if (!taskState?.taskId) throw new Error('taskState.taskId is required');
        const createdAt = Number.isFinite(taskState.createdAt) ? taskState.createdAt : now;
        const normalized = {
            ...taskState,
            createdAt,
            updatedAt: now,
        };
        const payload = JSON.stringify(normalized);
        this.db.prepare(`
            INSERT INTO task_working_state (task_id, namespace, goal, status, state_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(task_id) DO UPDATE SET
                goal = excluded.goal,
                status = excluded.status,
                state_json = excluded.state_json,
                updated_at = excluded.updated_at
        `).run(
            normalized.taskId,
            this.namespace,
            String(normalized.goal || ''),
            String(normalized.status || 'running'),
            payload,
            createdAt,
            now
        );
        return normalized;
    }

    loadTask(taskId) {
        const row = this.db.prepare(
            'SELECT state_json, created_at, updated_at FROM task_working_state WHERE task_id = ? AND namespace = ?'
        ).get(taskId, this.namespace);
        if (!row) return null;
        try {
            const parsed = JSON.parse(row.state_json);
            return {
                ...parsed,
                createdAt: Number.isFinite(row.created_at) ? row.created_at : parsed.createdAt,
                updatedAt: row.updated_at,
            };
        } catch {
            return null;
        }
    }

    getActiveTask() {
        const row = this.db.prepare(`
            SELECT state_json, created_at, updated_at FROM task_working_state
            WHERE namespace = ? AND status IN ('running', 'suspended')
            ORDER BY updated_at DESC LIMIT 1
        `).get(this.namespace);
        if (!row) return null;
        try {
            const parsed = JSON.parse(row.state_json);
            return {
                ...parsed,
                createdAt: Number.isFinite(row.created_at) ? row.created_at : parsed.createdAt,
                updatedAt: row.updated_at,
            };
        } catch {
            return null;
        }
    }

    getActiveSummary() {
        const task = this.getActiveTask();
        if (!task) return null;
        const current = task.stack?.[task.stack.length - 1] || null;
        return {
            taskId: task.taskId,
            goal: task.goal,
            status: task.status,
            updatedAt: task.updatedAt,
            step: current ? `${current.skillId}(${current.progress || 0}/${current.targetCount || 1})` : null,
            stackDepth: task.stack?.length || 0,
        };
    }

    recordIdempotentStep(stepToken, taskId, outcome, now = Date.now()) {
        if (!stepToken) return;
        this.db.prepare(`
            INSERT INTO task_idempotency (step_token, namespace, task_id, outcome_json, committed_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(step_token) DO UPDATE SET
                outcome_json = excluded.outcome_json,
                committed_at = excluded.committed_at
        `).run(stepToken, this.namespace, taskId || 'default', JSON.stringify(outcome || {}), now);
    }

    getIdempotentStep(stepToken) {
        if (!stepToken) return null;
        const row = this.db.prepare(
            'SELECT outcome_json, committed_at FROM task_idempotency WHERE step_token = ? AND namespace = ?'
        ).get(stepToken, this.namespace);
        if (!row) return null;
        try {
            return { outcome: JSON.parse(row.outcome_json), committedAt: row.committed_at };
        } catch {
            return null;
        }
    }

    completeAndArchive(taskId, outcome, memoryEngine = null, now = Date.now()) {
        const existing = this.loadTask(taskId);
        if (memoryEngine && existing) {
            memoryEngine.remember({
                namespace: this.namespace,
                kind: 'episodic',
                key: `task:${taskId}`,
                content: `Задача "${existing.goal}" завершена (${outcome?.status || 'done'}): ${outcome?.summary || ''}`,
                metadata: { taskId, outcome },
                source: 'observed',
                confidence: outcome?.ok ? 1.0 : 0.7,
                now,
            });
        }
        this.db.prepare('DELETE FROM task_working_state WHERE task_id = ? AND namespace = ?')
            .run(taskId, this.namespace);
        this.db.prepare('DELETE FROM task_idempotency WHERE task_id = ? AND namespace = ?')
            .run(taskId, this.namespace);
    }

    close() {
        if (this._ownsDb) this.db.close();
    }
}
