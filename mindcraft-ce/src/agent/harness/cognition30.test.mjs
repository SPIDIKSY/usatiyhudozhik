import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryEngine, MEMORY_KINDS, migrateLegacyMemory } from './memory-engine.js';
import { AssetRegistry } from './asset-registry.js';

test('MemoryEngine stores all 10 memory types and searches Cyrillic via FTS5', () => {
    const engine = new MemoryEngine(':memory:');
    try {
        for (const kind of MEMORY_KINDS) {
            engine.remember('UsatyiHudojnik', kind, `key-${kind}`, `Запись типа ${kind} про сундук на пристани`);
        }
        const stats = engine.stats();
        assert.equal(stats.total, 10);

        const hits = engine.search('UsatyiHudojnik', 'сундук пристани', 5);
        assert.ok(hits.length > 0);
        assert.ok(hits[0].content.includes('сундук'));

        // Expiration removes stale working memory cleanly
        engine.remember({
            kind: 'working',
            key: 'temp-step',
            content: 'Временный шаг добычи камня',
            ttlMs: 100,
            now: 1000,
        });
        assert.equal(engine.search('камня', { now: 1200 }).length, 0);

        engine.remember({ kind: 'semantic', key: 'note:chest', content: 'Сундук с алмазами у берега', source: 'dialogue', confidence: 1.0 });
        const pinned = engine.getImportantMemories('UsatyiHudojnik', 5);
        assert.ok(pinned.some((m) => m.key === 'note:chest'));
    } finally {
        engine.close();
    }
});

test('MemoryEngine hybrid vector search combines FTS and embeddings without crashing offline', async () => {
    const fakeEmbedder = (text) => {
        if (text.includes('дерево') || text.includes('бревно')) return [1, 0, 0, 0];
        if (text.includes('лава') || text.includes('опасность')) return [0, 1, 0, 0];
        return [0.1, 0.1, 0.9, 0];
    };
    const engine = new MemoryEngine(':memory:', { embedder: fakeEmbedder });
    try {
        await engine.rememberWithEmbedding({
            kind: 'spatial',
            key: 'forest-grove',
            content: 'Дубовая роща на севере',
            source: 'observed',
            confidence: 0.95,
            embedding: [0.98, 0.02, 0, 0],
        });
        await engine.rememberWithEmbedding({
            kind: 'dialogue',
            key: 'rumor',
            content: 'Кто-то сказал что в небе дракон',
            source: 'dialogue',
            confidence: 0.4,
            embedding: [0, 0, 1, 0],
        });

        const hybrid = await engine.searchHybrid('где добыть бревно');
        assert.ok(hybrid.length >= 1);
        assert.equal(hybrid[0].key, 'forest-grove');

        const trusted = engine.search('дракон', { trustedOnly: true });
        assert.equal(trusted.length, 0);
    } finally {
        engine.close();
    }
});

test('AssetRegistry preserves unloaded chunks as unverified_unloaded and detects broken stations when loaded', () => {
    const engine = new MemoryEngine(':memory:');
    try {
        const registry = new AssetRegistry(engine.db);
        registry.registerAsset({
            kind: 'house',
            name: 'Хижина художника',
            dimension: 'overworld',
            x: 10,
            y: 64,
            z: 10,
            expectedBlocks: [{ x: 10, y: 64, z: 10, name: 'oak_planks' }],
        });
        // Duplicate house within 16 blocks merges rather than multiplying
        registry.registerAsset({
            kind: 'house',
            name: 'Хижина художника',
            dimension: 'overworld',
            x: 12,
            y: 64,
            z: 11,
        });
        assert.equal(registry.listAssets({ kind: 'house' }).length, 1);
        assert.ok(registry.isProtectedBlock({ x: 11, y: 65, z: 11 }, 'overworld'));

        // Unloaded chunk keeps asset intact as unverified_unloaded
        const unloadedBot = { game: { dimension: 'overworld' }, blockAt: () => null };
        const r1 = registry.verifyInLoadedWorld(unloadedBot, 5000);
        assert.equal(r1[0].status, 'unverified_unloaded');
        assert.equal(registry.hasAssetKind('house', 'overworld'), true);

        // Loaded air where oak_planks was expected marks needs_repair
        const damagedBot = { game: { dimension: 'overworld' }, blockAt: () => ({ name: 'air' }) };
        const r2 = registry.verifyInLoadedWorld(damagedBot, 6000);
        assert.equal(r2[0].status, 'needs_repair');
    } finally {
        engine.close();
    }
});

test('migrateLegacyMemory archives repeated poisoned turns and imports island-state safely', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hudojnik-mem-'));
    try {
        fs.writeFileSync(path.join(tmpDir, 'island-state.json'), JSON.stringify({
            worldIdentity: '-7739839083759452778',
            region: { minX: -160, maxX: -101, minZ: -282, maxZ: -226, dimension: 'overworld' },
        }));
        fs.writeFileSync(path.join(tmpDir, 'memory.json'), JSON.stringify({
            memory: 'SPIDIDY попросил осмотреться',
            turns: [
                { role: 'user', content: 'SPIDIDY: Привет' },
                { role: 'assistant', content: 'Повтор' },
                { role: 'assistant', content: 'Повтор' },
                { role: 'assistant', content: 'Повтор' },
                { role: 'assistant', content: 'Хороший ответ' },
            ],
        }));

        const engine = new MemoryEngine(path.join(tmpDir, 'cognition.sqlite'));
        try {
            const res = migrateLegacyMemory(tmpDir, engine);
            assert.equal(res.imported, 2);
            assert.equal(res.cleanedRepeatTurns, 3);
            const updatedJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'memory.json'), 'utf8'));
            assert.equal(updatedJson.turns.length, 2);
            assert.ok(engine.search('остров').length >= 1);
        } finally {
            engine.close();
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('HarnessRuntimeHub creates botDir and persists MemoryEngine across restarts', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hudojnik-persist-'));
    const botDir = path.join(tmpRoot, 'new-bot-dir');
    try {
        const { HarnessRuntimeHub } = await import('./runtime-hub.js');
        const hub1 = new HarnessRuntimeHub({ name: 'PersistBot' }, { botDir, disableEmbedder: true });
        hub1.memoryEngine.rememberPlace('base-camp', 'Лагерь у берега', { x: 10, y: 64, z: -5 });
        hub1.dispose();

        assert.ok(fs.existsSync(path.join(botDir, 'cognition.sqlite')));

        const hub2 = new HarnessRuntimeHub({ name: 'PersistBot' }, { botDir, disableEmbedder: true });
        const hits = hub2.memoryEngine.search('PersistBot', 'берега', 5);
        assert.ok(hits.some((h) => h.key === 'base-camp'));
        hub2.dispose();
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
