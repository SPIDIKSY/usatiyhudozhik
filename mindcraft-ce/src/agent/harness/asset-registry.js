import { DatabaseSync } from 'node:sqlite';
import Vec3 from 'vec3';

export const ASSET_KINDS = [
    'house',
    'shelter',
    'mine',
    'farm',
    'chest',
    'crafting_table',
    'furnace',
    'bed',
    'camp',
    'bridge',
    'landmark',
    'territory',
];

function normalizeBounds(asset) {
    if (asset.bounds) return asset.bounds;
    if (Number.isFinite(asset.minX) && Number.isFinite(asset.maxX)) {
        return {
            minX: asset.minX,
            maxX: asset.maxX,
            minY: asset.minY ?? asset.y ?? -64,
            maxY: asset.maxY ?? asset.y ?? 320,
            minZ: asset.minZ,
            maxZ: asset.maxZ,
        };
    }
    if (Number.isFinite(asset.x) && Number.isFinite(asset.y) && Number.isFinite(asset.z)) {
        const pad = asset.kind === 'house' || asset.kind === 'shelter' ? 3 : 0;
        const height = asset.kind === 'house' || asset.kind === 'shelter' ? 4 : 0;
        return {
            minX: Math.floor(asset.x) - pad,
            maxX: Math.floor(asset.x) + pad,
            minY: Math.floor(asset.y),
            maxY: Math.floor(asset.y) + height,
            minZ: Math.floor(asset.z) - pad,
            maxZ: Math.floor(asset.z) + pad,
        };
    }
    return { minX: null, maxX: null, minY: null, maxY: null, minZ: null, maxZ: null };
}

export class AssetRegistry {
    constructor(dbOrPath = ':memory:', options = {}) {
        this._ownsDb = !(dbOrPath && typeof dbOrPath.prepare === 'function');
        this.db = this._ownsDb ? new DatabaseSync(dbOrPath || ':memory:') : dbOrPath;
        this.namespace = options.namespace || 'UsatyiHudojnik';
        this.initSchema();
    }

    initSchema() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                namespace TEXT NOT NULL,
                asset_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                name TEXT NOT NULL,
                dimension TEXT NOT NULL DEFAULT 'overworld',
                x REAL,
                y REAL,
                z REAL,
                min_x INTEGER,
                max_x INTEGER,
                min_y INTEGER,
                max_y INTEGER,
                min_z INTEGER,
                max_z INTEGER,
                status TEXT NOT NULL DEFAULT 'verified',
                owner TEXT NOT NULL DEFAULT 'UsatyiHudojnik',
                expected_blocks_json TEXT NOT NULL DEFAULT '[]',
                contents_summary TEXT DEFAULT '',
                last_verified_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE(namespace, asset_key)
            );
        `);
    }

    registerAsset(asset) {
        if (!asset || !asset.kind) return null;
        const kind = ASSET_KINDS.includes(asset.kind) ? asset.kind : 'landmark';
        const dimension = asset.dimension || 'overworld';
        const now = Number.isFinite(asset.now) ? asset.now : Date.now();
        const x = Number.isFinite(asset.x) ? Math.floor(asset.x) : null;
        const y = Number.isFinite(asset.y) ? Math.floor(asset.y) : null;
        const z = Number.isFinite(asset.z) ? Math.floor(asset.z) : null;

        // Avoid registering duplicate structures/stations in the exact same area.
        const dedupRadius = (kind === 'house' || kind === 'shelter') ? 16 : 2;
        if (x != null && z != null && !asset.assetKey) {
            const existing = this.listAssets({ kind, dimension }).find((row) =>
                row.x != null && Math.hypot(row.x - x, row.z - z) <= dedupRadius
            );
            if (existing) {
                return this.updateAssetStatus(existing.assetKey, asset.status || 'verified', {
                    now,
                    contentsSummary: asset.contentsSummary ?? existing.contentsSummary,
                    expectedBlocks: asset.expectedBlocks ?? existing.expectedBlocks,
                });
            }
        }

        const bounds = normalizeBounds({ ...asset, kind, x, y, z });
        const assetKey = asset.assetKey || `${kind}:${dimension}:${x ?? 0},${y ?? 0},${z ?? 0}`;
        const name = asset.name || kind;
        const status = asset.status || 'verified';
        const owner = asset.owner || this.namespace;
        const expectedJson = JSON.stringify(asset.expectedBlocks || []);
        const summary = String(asset.contentsSummary || '');

        this.db.prepare(`
            INSERT INTO assets (
                namespace, asset_key, kind, name, dimension,
                x, y, z, min_x, max_x, min_y, max_y, min_z, max_z,
                status, owner, expected_blocks_json, contents_summary,
                last_verified_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, asset_key) DO UPDATE SET
                name = excluded.name,
                status = excluded.status,
                min_x = COALESCE(excluded.min_x, assets.min_x),
                max_x = COALESCE(excluded.max_x, assets.max_x),
                min_y = COALESCE(excluded.min_y, assets.min_y),
                max_y = COALESCE(excluded.max_y, assets.max_y),
                min_z = COALESCE(excluded.min_z, assets.min_z),
                max_z = COALESCE(excluded.max_z, assets.max_z),
                expected_blocks_json = excluded.expected_blocks_json,
                contents_summary = excluded.contents_summary,
                last_verified_at = excluded.last_verified_at,
                updated_at = excluded.updated_at
        `).run(
            this.namespace, assetKey, kind, name, dimension,
            x, y, z, bounds.minX, bounds.maxX, bounds.minY, bounds.maxY, bounds.minZ, bounds.maxZ,
            status, owner, expectedJson, summary, now, now, now
        );

        return this.getAsset(assetKey);
    }

    getAsset(assetKey) {
        const row = this.db.prepare(
            'SELECT * FROM assets WHERE namespace = ? AND asset_key = ?'
        ).get(this.namespace, assetKey);
        return row ? this._formatRow(row) : null;
    }

    updateAssetStatus(assetKey, status, extra = {}) {
        const now = Number.isFinite(extra.now) ? extra.now : Date.now();
        this.db.prepare(`
            UPDATE assets SET
                status = ?,
                contents_summary = COALESCE(?, contents_summary),
                last_verified_at = CASE WHEN ? = 'verified' THEN ? ELSE last_verified_at END,
                updated_at = ?
            WHERE namespace = ? AND asset_key = ?
        `).run(
            status,
            extra.contentsSummary ?? null,
            status,
            now,
            now,
            this.namespace,
            assetKey
        );
        return this.getAsset(assetKey);
    }

    listAssets({ kind = null, dimension = null, status = null } = {}) {
        const clauses = ['namespace = ?'];
        const params = [this.namespace];
        if (kind) {
            clauses.push('kind = ?');
            params.push(kind);
        }
        if (dimension) {
            clauses.push('dimension = ?');
            params.push(dimension);
        }
        if (status) {
            clauses.push('status = ?');
            params.push(status);
        }
        const rows = this.db.prepare(
            `SELECT * FROM assets WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`
        ).all(...params);
        return rows.map((r) => this._formatRow(r));
    }

    hasAssetKind(kind, dimension = 'overworld') {
        const list = this.listAssets({ kind, dimension });
        return list.some((a) => a.status !== 'lost');
    }

    findNearestAsset(kind, pos, dimension = 'overworld') {
        const candidates = this.listAssets({ kind, dimension }).filter((a) => a.status !== 'lost');
        if (candidates.length === 0) return null;
        if (!pos) return candidates[0];
        candidates.sort((a, b) => {
            const da = a.x != null ? Math.hypot(a.x - pos.x, (a.y ?? pos.y) - pos.y, a.z - pos.z) : Infinity;
            const db = b.x != null ? Math.hypot(b.x - pos.x, (b.y ?? pos.y) - pos.y, b.z - pos.z) : Infinity;
            return da - db;
        });
        return candidates[0];
    }

    isProtectedBlock(pos, dimension = 'overworld') {
        if (!pos) return false;
        const x = Math.floor(pos.x);
        const y = Math.floor(pos.y);
        const z = Math.floor(pos.z);
        const assets = this.listAssets({ dimension }).filter((a) => a.kind !== 'territory' && a.status !== 'lost');
        for (const a of assets) {
            if (a.minX != null && a.maxX != null && a.minZ != null && a.maxZ != null) {
                const inY = (a.minY == null || y >= a.minY) && (a.maxY == null || y <= a.maxY);
                if (x >= a.minX && x <= a.maxX && z >= a.minZ && z <= a.maxZ && inY) {
                    return a;
                }
            } else if (a.x === x && a.y === y && a.z === z) {
                return a;
            }
        }
        return false;
    }

    verifyInLoadedWorld(bot, now = Date.now()) {
        if (!bot || typeof bot.blockAt !== 'function') return [];
        const dimension = bot.game?.dimension || 'overworld';
        const assets = this.listAssets({ dimension }).filter((a) => a.kind !== 'territory');
        const report = [];

        for (const asset of assets) {
            if (asset.x == null || asset.y == null || asset.z == null) continue;
            const anchor = new Vec3(asset.x, asset.y, asset.z);
            const block = bot.blockAt(anchor);
            if (!block) {
                // Chunk is unloaded: never assume asset was destroyed!
                if (asset.status !== 'unverified_unloaded') {
                    this.updateAssetStatus(asset.assetKey, 'unverified_unloaded', { now });
                }
                report.push({ assetKey: asset.assetKey, status: 'unverified_unloaded' });
                continue;
            }

            let intact = true;
            if (asset.expectedBlocks.length > 0) {
                for (const exp of asset.expectedBlocks) {
                    const b = bot.blockAt(new Vec3(exp.x, exp.y, exp.z));
                    if (!b) {
                        intact = null;
                        break;
                    }
                    const expectedName = exp.name || '';
                    const matches = expectedName.startsWith('*')
                        ? b.name.endsWith(expectedName.slice(1))
                        : b.name === expectedName;
                    if (!matches) {
                        intact = false;
                        break;
                    }
                }
            } else if (asset.kind === 'crafting_table' || asset.kind === 'furnace' || asset.kind === 'chest') {
                intact = block.name.includes(asset.kind) || (asset.kind === 'chest' && block.name === 'barrel');
            } else if (asset.kind === 'bed') {
                intact = block.name.endsWith('_bed');
            }

            if (intact === null) {
                this.updateAssetStatus(asset.assetKey, 'unverified_unloaded', { now });
                report.push({ assetKey: asset.assetKey, status: 'unverified_unloaded' });
            } else if (intact) {
                this.updateAssetStatus(asset.assetKey, 'verified', { now });
                report.push({ assetKey: asset.assetKey, status: 'verified' });
            } else {
                this.updateAssetStatus(asset.assetKey, 'needs_repair', { now });
                report.push({ assetKey: asset.assetKey, status: 'needs_repair' });
            }
        }
        return report;
    }

    seedFromIslandState(islandState) {
        if (!islandState?.region) return null;
        const r = islandState.region;
        return this.registerAsset({
            assetKey: `territory:${r.dimension || 'overworld'}`,
            kind: 'territory',
            name: 'Домашний остров',
            dimension: r.dimension || 'overworld',
            x: Math.round((r.minX + r.maxX) / 2),
            y: 64,
            z: Math.round((r.minZ + r.maxZ) / 2),
            minX: r.minX,
            maxX: r.maxX,
            minY: -64,
            maxY: 320,
            minZ: r.minZ,
            maxZ: r.maxZ,
            status: 'verified',
            owner: 'shared',
        });
    }

    _formatRow(row) {
        let expectedBlocks;
        try {
            expectedBlocks = JSON.parse(row.expected_blocks_json || '[]');
        } catch {
            expectedBlocks = [];
        }
        return {
            id: row.id,
            namespace: row.namespace,
            assetKey: row.asset_key,
            kind: row.kind,
            name: row.name,
            dimension: row.dimension,
            x: row.x,
            y: row.y,
            z: row.z,
            minX: row.min_x,
            maxX: row.max_x,
            minY: row.min_y,
            maxY: row.max_y,
            minZ: row.min_z,
            maxZ: row.max_z,
            status: row.status,
            owner: row.owner,
            expectedBlocks,
            contentsSummary: row.contents_summary,
            lastVerifiedAt: row.last_verified_at,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }

    close() {
        if (this._ownsDb) this.db.close();
    }
}
