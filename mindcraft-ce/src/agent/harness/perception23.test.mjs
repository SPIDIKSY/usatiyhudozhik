import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import minecraftData from 'minecraft-data';
import Vec3 from 'vec3';
import { HearingEngine, resolvePacketSoundName } from './hearing.js';
import { WorldEngine } from './world-engine.js';

function createMockBot({ pos = new Vec3(0, 64, 0), yaw = 0, blockMap = new Map() } = {}) {
    const client = new EventEmitter();
    const bot = new EventEmitter();
    bot._client = client;
    bot.username = 'UsatyiHudojnik';
    bot.registry = minecraftData('26.3');
    bot.health = 18;
    bot.food = 16;
    bot.foodSaturation = 5;
    bot.oxygenLevel = 20;
    bot.game = { dimension: 'overworld' };
    bot.time = { timeOfDay: 6000 };
    bot.isRaining = false;
    bot.thunderState = 0;
    bot.entity = {
        position: pos,
        yaw,
        pitch: 0,
        isInWater: false,
        isInLava: false,
        onFire: false,
        effects: {},
    };
    bot.entities = {};
    bot.heldItem = { name: 'stone_pickaxe', type: 1, count: 1, durabilityUsed: 120, maxDurability: 131 };
    bot.inventory = {
        items: () => [
            bot.heldItem,
            { name: 'oak_log', type: 2, count: 6 },
            { name: 'cooked_beef', type: 3, count: 4 },
        ],
        slots: [],
        emptySlotCount: () => 33,
    };
    bot.blockAt = (p) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        if (!blockMap.has(key)) return null;
        return { name: blockMap.get(key), boundingBox: blockMap.get(key) === 'air' || blockMap.get(key) === 'water' ? 'empty' : 'block', position: p };
    };
    return bot;
}

test('26.3 packet soundId resolves via 0-based soundsArray instead of 1-based sounds object', () => {
    const registry = minecraftData('26.3');
    const creeperPrimeIdx = registry.soundsArray.findIndex((s) => s.name === 'entity.creeper.primed');
    assert.ok(creeperPrimeIdx >= 0);
    assert.notEqual(registry.sounds[creeperPrimeIdx]?.name, 'entity.creeper.primed');

    const bot = createMockBot();
    const resolved = resolvePacketSoundName(bot, { soundId: creeperPrimeIdx });
    assert.equal(resolved, 'entity.creeper.primed');

    const custom = resolvePacketSoundName(bot, { soundEvent: { resource: 'minecraft:entity.tnt.primed' } });
    assert.equal(custom, 'entity.tnt.primed');
});

test('HearingEngine handles sound_effect, entity_sound_effect, wall occlusion, direction, and dangerous hook', () => {
    const blocks = new Map();
    for (let x = -4; x <= 6; x++) {
        for (let y = 63; y <= 67; y++) {
            for (let z = -6; z <= 6; z++) {
                blocks.set(`${x},${y},${z}`, y === 63 ? 'grass_block' : 'air');
            }
        }
    }
    blocks.set('0,65,2', 'stone');
    blocks.set('0,65,3', 'stone');

    const bot = createMockBot({ yaw: 0, blockMap: blocks });
    const primeIdx = bot.registry.soundsArray.findIndex((s) => s.name === 'entity.creeper.primed');
    const zombieIdx = bot.registry.soundsArray.findIndex((s) => s.name === 'entity.zombie.ambient');

    bot.entities[77] = { id: 77, name: 'zombie', position: new Vec3(0, 64, 5) };

    const hearing = new HearingEngine(bot, { ttlMs: 4000, criticalTtlMs: 2500 });
    const alerts = [];
    hearing.onDangerousSound((ev) => alerts.push(ev));
    hearing.attach();

    // Creeper behind/open (bot yaw 0 faces -Z, so +Z is behind)
    bot._client.emit('sound_effect', { soundId: primeIdx, x: 0, y: 64 * 8, z: -3 * 8, volume: 1, pitch: 1 });
    // Zombie behind wall at +Z = 5
    bot._client.emit('entity_sound_effect', { soundId: zombieIdx, entityId: 77, volume: 1, pitch: 1 });

    assert.equal(alerts.length, 2);
    assert.equal(alerts[0].kind, 'creeper_prime');
    assert.equal(alerts[0].severity, 'critical');
    assert.equal(alerts[0].directionRu, 'спереди');
    assert.equal(alerts[0].occluded, false);

    assert.equal(alerts[1].kind, 'hostile_nearby');
    assert.equal(alerts[1].entityName, 'zombie');
    assert.equal(alerts[1].directionRu, 'сзади');
    assert.equal(alerts[1].occluded, true);

    hearing.detach();
});

test('WorldEngine distinguishes observedFacts, staleObservations, and assumptions', () => {
    const blocks = new Map();
    blocks.set('0,64,0', 'water');
    blocks.set('0,65,0', 'water');
    blocks.set('0,63,0', 'sand');
    blocks.set('2,63,0', 'grass_block');
    blocks.set('2,64,0', 'air');
    blocks.set('2,65,0', 'air');

    const bot = createMockBot({ blockMap: blocks });
    bot.oxygenLevel = 5;
    bot.entity.isInWater = true;

    const hearing = new HearingEngine(bot);
    const fakeAssets = {
        listAssets: () => [
            { name: 'Дом у берега', kind: 'shelter', x: 500, y: 65, z: 500, updatedAt: 1000 },
        ],
    };

    const worldEngine = new WorldEngine(bot, { hearing, assetRegistry: fakeAssets });
    const snap = worldEngine.capture(2000);

    assert.equal(snap.observedFacts.waterState.inWater, true);
    assert.equal(snap.observedFacts.waterState.underwater, true);
    assert.deepEqual(snap.observedFacts.waterState.nearestDryLand, { x: 2, y: 64, z: 0, distance: 2 });
    assert.equal(snap.observedFacts.threats.lowOxygen, true);
    assert.equal(snap.observedFacts.inventory.tools[0].lowDurability, true);

    // Unloaded asset stays strictly in staleObservations, never in observedFacts
    assert.equal(snap.staleObservations.length, 1);
    assert.equal(snap.staleObservations[0].status, 'unverified_unloaded');
    assert.equal(snap.observedFacts.workstations.length, 0);

    // Loaded air vs unloaded null distinction
    const unloadedBot = createMockBot({ blockMap: new Map() });
    const unloadedEngine = new WorldEngine(unloadedBot);
    const unloadedSnap = unloadedEngine.capture(2000);
    assert.equal(unloadedSnap.observedFacts.waterState.feetBlock, 'unknown');
    assert.ok(unloadedSnap.assumptions.some((a) => a.kind === 'unloaded_chunk'));
});
