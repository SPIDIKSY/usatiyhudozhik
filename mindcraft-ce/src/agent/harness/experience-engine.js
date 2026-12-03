import { DatabaseSync } from 'node:sqlite';

export class ExperienceEngine {
    constructor(dbOrPath = ':memory:', options = {}) {
        this._ownsDb = !(dbOrPath && typeof dbOrPath.prepare === 'function');
        this.db = this._ownsDb ? new DatabaseSync(dbOrPath || ':memory:') : dbOrPath;
        this.namespace = options.namespace || 'UsatyiHudojnik';
        this.initSchema();
    }

    initSchema() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS experience_stats (
                namespace TEXT NOT NULL,
                task_type TEXT NOT NULL,
                method TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                successes INTEGER NOT NULL DEFAULT 0,
                avg_duration_ms REAL NOT NULL DEFAULT 0,
                last_reason TEXT DEFAULT '',
                updated_at INTEGER NOT NULL,
                PRIMARY KEY(namespace, task_type, method)
            );
        `);
    }

    recordOutcome(taskType, method, outcome = {}) {
        if (!taskType || !method) return null;
        const now = Number.isFinite(outcome.now) ? outcome.now : Date.now();
        const ok = outcome.ok ? 1 : 0;
        const dur = Math.max(0, Number(outcome.durationMs) || 0);
        const reason = String(outcome.reason || '');

        const existing = this.db.prepare(
            'SELECT attempts, successes, avg_duration_ms FROM experience_stats WHERE namespace = ? AND task_type = ? AND method = ?'
        ).get(this.namespace, taskType, method);

        const attempts = (existing?.attempts || 0) + 1;
        const successes = (existing?.successes || 0) + ok;
        const prevAvg = existing?.avg_duration_ms || 0;
        const avgDurationMs = existing
            ? ((prevAvg * existing.attempts) + dur) / attempts
            : dur;

        this.db.prepare(`
            INSERT INTO experience_stats (namespace, task_type, method, attempts, successes, avg_duration_ms, last_reason, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, task_type, method) DO UPDATE SET
                attempts = excluded.attempts,
                successes = excluded.successes,
                avg_duration_ms = excluded.avg_duration_ms,
                last_reason = excluded.last_reason,
                updated_at = excluded.updated_at
        `).run(this.namespace, taskType, method, attempts, successes, avgDurationMs, reason, now);

        return { taskType, method, attempts, successes, successRate: successes / attempts, avgDurationMs };
    }

    rankMethods(taskType, candidateMethods = []) {
        const rows = this.db.prepare(
            'SELECT * FROM experience_stats WHERE namespace = ? AND task_type = ?'
        ).all(this.namespace, taskType);
        const byMethod = new Map(rows.map((r) => [r.method, r]));

        const scored = candidateMethods.map((method) => {
            const stat = byMethod.get(method);
            if (!stat) {
                return { method, score: 0.55, attempts: 0, successRate: null };
            }
            // Laplace-smoothed success rate + speed penalty
            const smoothed = (stat.successes + 1) / (stat.attempts + 2);
            const speedPenalty = Math.min(0.25, (stat.avg_duration_ms || 0) / 120000);
            return {
                method,
                score: Number((smoothed - speedPenalty).toFixed(4)),
                attempts: stat.attempts,
                successRate: Number((stat.successes / Math.max(1, stat.attempts)).toFixed(3)),
                lastReason: stat.last_reason,
            };
        });

        scored.sort((a, b) => b.score - a.score);
        return scored;
    }

    close() {
        if (this._ownsDb) this.db.close();
    }
}
