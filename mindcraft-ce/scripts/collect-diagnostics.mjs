import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '../src/agent/harness/observability.js';

export function collectDiagnostics(rootDir = process.cwd(), botName = 'UsatyiHudojnik') {
    const botDir = path.join(rootDir, 'bots', botName);
    const diagDir = path.join(rootDir, 'diagnostics');
    fs.mkdirSync(diagDir, { recursive: true });

    const sqlitePath = path.join(botDir, 'cognition.sqlite');
    let sqliteSummary = { exists: false };
    if (fs.existsSync(sqlitePath)) {
        const db = new DatabaseSync(sqlitePath);
        try {
            const existingTables = new Set(
                db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
            );
            const memCount = existingTables.has('memories')
                ? db.prepare('SELECT kind, COUNT(*) AS cnt FROM memories GROUP BY kind').all()
                : [];
            const assetCount = existingTables.has('assets')
                ? db.prepare('SELECT kind, status, COUNT(*) AS cnt FROM assets GROUP BY kind, status').all()
                : [];
            const taskRows = existingTables.has('task_working_state')
                ? db.prepare('SELECT task_id, goal, status, updated_at FROM task_working_state').all()
                : [];
            const expRows = existingTables.has('experience_stats')
                ? db.prepare('SELECT task_type, method, attempts, successes FROM experience_stats').all()
                : [];
            sqliteSummary = { exists: true, tables: Array.from(existingTables), memories: memCount, assets: assetCount, activeTasks: taskRows, experience: expRows };
        } finally {
            db.close();
        }
    }

    const keysPath = path.join(rootDir, 'keys.json');
    let keysPresent = {};
    if (fs.existsSync(keysPath)) {
        try {
            const rawKeys = JSON.parse(fs.readFileSync(keysPath, 'utf8'));
            keysPresent = Object.fromEntries(Object.entries(rawKeys).map(([k, v]) => [k, Boolean(v && String(v).trim())]));
        } catch {
            keysPresent = { parseError: true };
        }
    }

    let island = null;
    const islandPath = path.join(botDir, 'island-state.json');
    if (fs.existsSync(islandPath)) {
        try {
            island = JSON.parse(fs.readFileSync(islandPath, 'utf8'));
        } catch {
            island = { parseError: true };
        }
    }

    let recentEvents = [];
    const logPath = path.join(botDir, 'logs', 'harness-events.jsonl');
    if (fs.existsSync(logPath)) {
        const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
        recentEvents = lines.slice(-60).map((l) => {
            try {
                return redactSecrets(JSON.parse(l));
            } catch {
                return redactSecrets(l);
            }
        });
    }

    const bundle = {
        collectedAt: new Date().toISOString(),
        nodeVersion: process.version,
        platform: process.platform,
        botName,
        keysConfigured: keysPresent,
        islandState: redactSecrets(island),
        sqliteSummary,
        recentEvents,
    };

    const outPath = path.join(diagDir, `diag-${Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(bundle, null, 2), 'utf8');
    return { outPath, bundle };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
    const { outPath } = collectDiagnostics();
    console.log(outPath);
}
