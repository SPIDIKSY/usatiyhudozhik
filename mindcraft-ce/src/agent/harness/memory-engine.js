import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const MEMORY_KINDS = [
    'episodic',
    'semantic',
    'spatial',
    'social',
    'procedural',
    'inventory',
    'experience',
    'asset',
    'working',
    'identity',
];

const KIND_ALIASES = {
    dialogue: 'episodic',
    note: 'semantic',
    place: 'spatial',
    route: 'spatial',
    player: 'social',
    recipe: 'procedural',
    task: 'working',
    goal: 'working',
    error: 'experience',
};

const CURRENT_SCHEMA_VERSION = 2;

export function normalizeMemoryKind(kind) {
    const raw = String(kind || 'episodic').trim().toLowerCase();
    if (MEMORY_KINDS.includes(raw)) return raw;
    if (KIND_ALIASES[raw]) return KIND_ALIASES[raw];
    return 'episodic';
}

function sanitizeFtsQuery(query) {
    const tokens = String(query || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter((tok) => tok.length >= 2)
        .slice(0, 8);
    if (tokens.length === 0) return '';
    return tokens.map((tok) => `"${tok}"*`).join(' OR ');
}

function floatArrayToBuffer(vec) {
    if (!Array.isArray(vec) && !(vec instanceof Float32Array)) return null;
    if (vec.length === 0) return null;
    const f32 = vec instanceof Float32Array ? vec : Float32Array.from(vec);
    return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

function bufferToFloat32(buf) {
    if (!buf || !(buf instanceof Uint8Array) || buf.byteLength < 4 || buf.byteLength % 4 !== 0) {
        return null;
    }
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

export function cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length || a.length === 0) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class MemoryEngine {
    constructor(sqlitePath = ':memory:', options = {}) {
        this.sqlitePath = sqlitePath || ':memory:';
        if (this.sqlitePath !== ':memory:') {
            fs.mkdirSync(path.dirname(path.resolve(this.sqlitePath)), { recursive: true });
        }
        this.db = new DatabaseSync(this.sqlitePath);
        this.embedder = options.embedder || null;
        this.defaultNamespace = options.namespace || 'UsatyiHudojnik';
        this._closed = false;
        this.initSchema();
        this._runMigrations();
    }

    initSchema() {
        this.db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS schema_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS memories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                namespace TEXT NOT NULL,
                kind TEXT NOT NULL,
                mem_key TEXT NOT NULL,
                content TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                source TEXT NOT NULL DEFAULT 'observed',
                confidence REAL NOT NULL DEFAULT 1.0,
                dimension TEXT,
                x REAL,
                y REAL,
                z REAL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                expires_at INTEGER,
                access_count INTEGER NOT NULL DEFAULT 0,
                embedding BLOB,
                embedding_model TEXT,
                UNIQUE(namespace, kind, mem_key)
            );

            CREATE INDEX IF NOT EXISTS idx_memories_ns_kind_time
                ON memories(namespace, kind, updated_at DESC);

            CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                mem_key,
                content,
                kind UNINDEXED,
                namespace UNINDEXED,
                tokenize = 'unicode61'
            );
        `);
    }

    runInTransaction(fn) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const res = fn();
            this.db.exec('COMMIT');
            return res;
        } catch (err) {
            try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
            throw err;
        }
    }

    _runMigrations() {
        const row = this.db.prepare('SELECT value FROM schema_meta WHERE key = ?').get('schema_version');
        const current = row ? Number(row.value) : 1;
        if (current >= CURRENT_SCHEMA_VERSION) return;

        if (this.sqlitePath !== ':memory:' && fs.existsSync(this.sqlitePath) && row) {
            try {
                fs.copyFileSync(this.sqlitePath, `${this.sqlitePath}.v${current}.bak`);
            } catch {
                // Non-fatal backup guard
            }
        }
        this.runInTransaction(() => {
            if (current < 2) {
                const cols = this.db.prepare('PRAGMA table_info(memories)').all().map((c) => c.name);
                if (!cols.includes('last_observed_at')) {
                    this.db.exec('ALTER TABLE memories ADD COLUMN last_observed_at INTEGER');
                }
            }
            this.db.prepare(
                'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
            ).run('schema_version', String(CURRENT_SCHEMA_VERSION));
        });
    }

    _syncFtsRow(id, memKey, content, kind, namespace) {
        this.db.prepare('DELETE FROM memories_fts WHERE rowid = ?').run(id);
        this.db.prepare(
            'INSERT INTO memories_fts(rowid, mem_key, content, kind, namespace) VALUES (?, ?, ?, ?, ?)'
        ).run(id, memKey, content, kind, namespace);
    }

    remember(arg1, kindArg, keyArg, contentArg, metadataArg, sourceArg, confidenceArg) {
        const entry = (arg1 && typeof arg1 === 'object')
            ? arg1
            : {
                namespace: arg1 || this.defaultNamespace,
                kind: kindArg,
                key: keyArg,
                content: contentArg,
                metadata: metadataArg,
                source: sourceArg,
                confidence: confidenceArg,
            };

        const namespace = String(entry.namespace || this.defaultNamespace);
        const kind = normalizeMemoryKind(entry.kind);
        const content = String(entry.content || '').trim();
        if (!content) return null;

        const explicitKey = String(entry.key || '').trim();
        const memKey = explicitKey || crypto
            .createHash('sha1')
            .update(`${kind}:${content.toLowerCase()}`)
            .digest('hex')
            .slice(0, 20);

        const now = Number.isFinite(entry.now) ? entry.now : Date.now();
        const metadataJson = JSON.stringify(entry.metadata || {});
        const source = String(entry.source || 'observed');
        const confidence = Math.max(0, Math.min(1, Number(entry.confidence ?? 1.0)));
        const expiresAt = Number.isFinite(entry.ttlMs) && entry.ttlMs > 0 ? now + entry.ttlMs : null;
        const dim = entry.dimension ?? entry.metadata?.dimension ?? null;
        const x = Number.isFinite(entry.x) ? entry.x : (Number.isFinite(entry.metadata?.x) ? entry.metadata.x : null);
        const y = Number.isFinite(entry.y) ? entry.y : (Number.isFinite(entry.metadata?.y) ? entry.metadata.y : null);
        const z = Number.isFinite(entry.z) ? entry.z : (Number.isFinite(entry.metadata?.z) ? entry.metadata.z : null);
        const embBuf = floatArrayToBuffer(entry.embedding);
        const embModel = entry.embeddingModel || (embBuf ? 'embeddinggemma' : null);

        this.db.prepare(`
            INSERT INTO memories (
                namespace, kind, mem_key, content, metadata_json, source, confidence,
                dimension, x, y, z, created_at, updated_at, expires_at, embedding, embedding_model
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, kind, mem_key) DO UPDATE SET
                content = excluded.content,
                metadata_json = excluded.metadata_json,
                source = excluded.source,
                confidence = excluded.confidence,
                dimension = COALESCE(excluded.dimension, memories.dimension),
                x = COALESCE(excluded.x, memories.x),
                y = COALESCE(excluded.y, memories.y),
                z = COALESCE(excluded.z, memories.z),
                updated_at = excluded.updated_at,
                expires_at = excluded.expires_at,
                embedding = COALESCE(excluded.embedding, memories.embedding),
                embedding_model = COALESCE(excluded.embedding_model, memories.embedding_model)
        `).run(
            namespace, kind, memKey, content, metadataJson, source, confidence,
            dim, x, y, z, now, now, expiresAt, embBuf, embModel
        );

        const row = this.db.prepare(
            'SELECT id FROM memories WHERE namespace = ? AND kind = ? AND mem_key = ?'
        ).get(namespace, kind, memKey);

        if (row?.id) {
            this._syncFtsRow(row.id, memKey, content, kind, namespace);
        }
        return { id: row?.id, namespace, kind, key: memKey, content, source, confidence, updatedAt: now };
    }

    async rememberWithEmbedding(entry) {
        const res = this.remember(entry);
        if (!res || !this.embedder || entry?.embedding) return res;
        try {
            const vec = await this.embedder(`${res.kind}: ${res.key} — ${res.content}`);
            const buf = floatArrayToBuffer(vec);
            if (buf) {
                this.db.prepare(
                    'UPDATE memories SET embedding = ?, embedding_model = ? WHERE id = ?'
                ).run(buf, 'embeddinggemma', res.id);
            }
        } catch (err) {
            console.warn('[MemoryEngine] embed failed:', err?.message || err);
        }
        return res;
    }

    search(arg1, arg2, arg3) {
        let namespace = this.defaultNamespace;
        let query;
        let options;

        if (typeof arg1 === 'string' && typeof arg2 === 'string') {
            namespace = arg1 || this.defaultNamespace;
            query = arg2;
            options = { limit: Number.isFinite(arg3) ? arg3 : 8 };
        } else {
            query = String(arg1 || '');
            options = (arg2 && typeof arg2 === 'object') ? arg2 : { limit: Number.isFinite(arg2) ? arg2 : 8 };
            if (options.namespace) namespace = options.namespace;
        }

        const now = Number.isFinite(options.now) ? options.now : Date.now();
        const limit = Math.max(1, Math.min(50, Number(options.limit) || 8));
        const kinds = Array.isArray(options.kinds) ? options.kinds.map(normalizeMemoryKind) : null;
        const trustedOnly = options.trustedOnly === true;
        const ftsExpr = sanitizeFtsQuery(query);

        const params = [namespace, now];
        const clauses = ['m.namespace = ?', '(m.expires_at IS NULL OR m.expires_at > ?)'];
        if (kinds && kinds.length > 0) {
            clauses.push(`m.kind IN (${kinds.map(() => '?').join(', ')})`);
            params.push(...kinds);
        }
        if (trustedOnly) {
            clauses.push(`m.source IN ('observed', 'system', 'migrated') AND m.confidence >= 0.7`);
        }

        let rows = [];
        if (ftsExpr) {
            rows = this.db.prepare(`
                SELECT m.*, bm25(memories_fts) AS rank
                FROM memories_fts f
                JOIN memories m ON m.id = f.rowid
                WHERE f.memories_fts MATCH ? AND ${clauses.join(' AND ')}
                ORDER BY rank ASC, m.confidence DESC, m.updated_at DESC
                LIMIT ?
            `).all(ftsExpr, ...params, limit * 3);
        }

        if (rows.length === 0) {
            const like = `%${String(query || '').trim().toLowerCase()}%`;
            if (query.trim()) {
                rows = this.db.prepare(`
                    SELECT *, 0 AS rank
                    FROM memories m
                    WHERE ${clauses.join(' AND ')}
                      AND (lower(m.content) LIKE ? OR lower(m.mem_key) LIKE ?)
                    ORDER BY m.confidence DESC, m.updated_at DESC
                    LIMIT ?
                `).all(...params, like, like, limit * 2);
            } else {
                rows = this.db.prepare(`
                    SELECT *, 0 AS rank
                    FROM memories m
                    WHERE ${clauses.join(' AND ')}
                    ORDER BY m.updated_at DESC
                    LIMIT ?
                `).all(...params, limit);
            }
        }

        return this._scoreAndFormat(rows, options.queryEmbedding || null, now, limit);
    }

    async searchHybrid(query, options = {}) {
        let queryEmbedding = options.queryEmbedding || null;
        if (!queryEmbedding && this.embedder && query && process.env.HUDOJNIK_EMBED_MEMORY !== '0') {
            try {
                queryEmbedding = await this.embedder(query);
            } catch (err) {
                console.warn('[MemoryEngine] query embed failed:', err?.message || err);
            }
        }
        const ftsHits = this.search(query, { ...options, queryEmbedding });
        if (!queryEmbedding) return ftsHits;

        const now = Number.isFinite(options.now) ? options.now : Date.now();
        const namespace = options.namespace || this.defaultNamespace;
        const limit = Math.max(1, Math.min(50, Number(options.limit) || 8));
        const vectorCandidates = this.db.prepare(`
            SELECT *, 0 AS rank FROM memories
            WHERE namespace = ? AND embedding IS NOT NULL AND (expires_at IS NULL OR expires_at > ?)
            ORDER BY updated_at DESC LIMIT 200
        `).all(namespace, now);

        const byId = new Map();
        for (const item of ftsHits) byId.set(item.id, item);
        for (const row of vectorCandidates) {
            const vec = bufferToFloat32(row.embedding);
            const sim = cosineSimilarity(queryEmbedding, vec);
            if (sim < 0.35 && !byId.has(row.id)) continue;
            const existing = byId.get(row.id);
            const base = existing || this._formatRow(row);
            const combined = Math.max(base.score, 0) + sim * 2.0;
            byId.set(row.id, { ...base, semanticScore: Number(sim.toFixed(4)), score: Number(combined.toFixed(4)) });
        }

        return Array.from(byId.values())
            .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
            .slice(0, limit);
    }

    _formatRow(row) {
        let metadata;
        try {
            metadata = JSON.parse(row.metadata_json || '{}');
        } catch {
            metadata = {};
        }
        return {
            id: row.id,
            namespace: row.namespace,
            kind: row.kind,
            key: row.mem_key,
            content: row.content,
            metadata,
            source: row.source,
            confidence: row.confidence,
            dimension: row.dimension,
            x: row.x,
            y: row.y,
            z: row.z,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            expiresAt: row.expires_at,
            score: Number(row.confidence || 0.5),
        };
    }

    _scoreAndFormat(rows, queryEmbedding, now, limit) {
        const formatted = rows.map((row) => {
            const item = this._formatRow(row);
            const ageHours = Math.max(0, (now - item.updatedAt) / 3600000);
            const recencyBoost = 1 / (1 + ageHours * 0.05);
            const ftsBoost = row.rank < 0 ? Math.min(2, Math.abs(row.rank) * 0.25) : 0.4;
            let vecBoost = 0;
            if (queryEmbedding && row.embedding) {
                vecBoost = Math.max(0, cosineSimilarity(queryEmbedding, bufferToFloat32(row.embedding)) * 2.0);
            }
            const sourceWeight = item.source === 'observed' ? 1.2 : (item.source === 'dialogue' ? 0.85 : 1.0);
            item.score = Number(((ftsBoost + recencyBoost + vecBoost) * item.confidence * sourceWeight).toFixed(4));
            return item;
        });

        formatted.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
        return formatted.slice(0, limit);
    }

    getImportantMemories(namespace = this.defaultNamespace, limit = 6, now = Date.now()) {
        const rows = this.db.prepare(`
            SELECT * FROM memories
            WHERE namespace = ?
              AND (expires_at IS NULL OR expires_at > ?)
              AND kind IN ('semantic', 'episodic', 'spatial')
              AND mem_key NOT LIKE 'legacy-%'
              AND mem_key != 'smoke'
              AND confidence >= 0.8
            ORDER BY
                CASE WHEN kind = 'semantic' THEN 0 WHEN kind = 'spatial' THEN 1 ELSE 2 END ASC,
                updated_at DESC
            LIMIT ?
        `).all(namespace, now, Math.max(1, Math.min(20, Number(limit) || 6)));
        return rows.map((r) => this._formatRow(r));
    }

    pruneExpired(now = Date.now()) {
        const res = this.db.prepare('DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at <= ?').run(now);
        return Number(res?.changes || 0);
    }

    stats(namespace = this.defaultNamespace) {
        const rows = this.db.prepare(
            'SELECT kind, COUNT(*) AS cnt FROM memories WHERE namespace = ? GROUP BY kind'
        ).all(namespace);
        const byKind = {};
        let total = 0;
        for (const r of rows) {
            byKind[r.kind] = r.cnt;
            total += r.cnt;
        }
        return { total, byKind };
    }

    rememberPlace(key, content, coords = {}, metadata = {}, source = 'observed', confidence = 0.95) {
        return this.remember({
            kind: 'spatial',
            key,
            content,
            dimension: coords.dimension || 'overworld',
            x: coords.x,
            y: coords.y,
            z: coords.z,
            metadata,
            source,
            confidence,
        });
    }

    rememberPlayer(username, content, metadata = {}, source = 'observed', confidence = 0.9) {
        if (!username) return null;
        return this.remember({
            kind: 'social',
            key: `player:${String(username).trim().toLowerCase()}`,
            content,
            metadata,
            source,
            confidence,
        });
    }

    rememberError(taskType, reason, metadata = {}) {
        return this.remember({
            kind: 'experience',
            key: `error:${taskType}:${Date.now()}`,
            content: `Ошибка в ${taskType}: ${reason}`,
            metadata,
            source: 'observed',
            confidence: 0.95,
        });
    }

    close() {
        if (this._closed) return;
        this._closed = true;
        this.db.close();
    }
}

/**
 * Safely migrate legacy memory.json / island-state.json into SQLite without losing user data
 * and trim duplicated identical assistant spam turns from active short-term memory.json.
 */
export function migrateLegacyMemory(agentDir, memoryEngine, options = {}) {
    const summary = { imported: 0, cleanedRepeatTurns: 0 };
    if (!agentDir || !memoryEngine || !fs.existsSync(agentDir)) return summary;

    const memoryJsonPath = path.join(agentDir, 'memory.json');
    const islandPath = path.join(agentDir, 'island-state.json');

    if (fs.existsSync(islandPath)) {
        try {
            const island = JSON.parse(fs.readFileSync(islandPath, 'utf8'));
            if (island?.region) {
                memoryEngine.remember({
                    kind: 'spatial',
                    key: `island:${island.worldIdentity || 'overworld'}`,
                    content: `Домашний остров (${island.region.minX}..${island.region.maxX}, ${island.region.minZ}..${island.region.maxZ}) в ${island.region.dimension || 'overworld'}`,
                    metadata: island,
                    source: 'migrated',
                    confidence: 1.0,
                });
                summary.imported++;
            }
        } catch (err) {
            console.warn('[MemoryEngine] failed to import island-state.json:', err?.message || err);
        }
    }

    if (fs.existsSync(memoryJsonPath)) {
        try {
            const data = JSON.parse(fs.readFileSync(memoryJsonPath, 'utf8'));
            if (typeof data.memory === 'string' && data.memory.trim()) {
                memoryEngine.remember({
                    kind: 'episodic',
                    key: 'legacy-summary',
                    content: data.memory.trim(),
                    source: 'migrated',
                    confidence: 0.85,
                });
                summary.imported++;
            }

            if (Array.isArray(data.turns) && options.cleanRepeatedAssistantTurns !== false) {
                const counts = new Map();
                for (const turn of data.turns) {
                    if (turn?.role === 'assistant' && turn.content) {
                        const key = turn.content.trim();
                        counts.set(key, (counts.get(key) || 0) + 1);
                    }
                }
                const repeatedTexts = new Set(
                    Array.from(counts.entries())
                        .filter(([, cnt]) => cnt >= 3)
                        .map(([text]) => text)
                );
                if (repeatedTexts.size > 0) {
                    memoryEngine.remember({
                        kind: 'experience',
                        key: 'legacy-repeat-archive',
                        content: `Архивированы повторяющиеся старые реплики из memory.json: ${Array.from(repeatedTexts).join(' | ')}`,
                        source: 'migrated',
                        confidence: 0.6,
                    });
                    const cleanedTurns = [];
                    for (const turn of data.turns) {
                        if (turn?.role === 'assistant' && repeatedTexts.has((turn.content || '').trim())) {
                            summary.cleanedRepeatTurns++;
                            continue;
                        }
                        cleanedTurns.push(turn);
                    }
                    if (summary.cleanedRepeatTurns > 0) {
                        data.turns = cleanedTurns;
                        fs.writeFileSync(memoryJsonPath, JSON.stringify(data, null, 2));
                    }
                }
            }
        } catch (err) {
            console.warn('[MemoryEngine] failed to migrate memory.json:', err?.message || err);
        }
    }

    return summary;
}
