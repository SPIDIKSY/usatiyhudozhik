import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import minecraftData from 'minecraft-data';
import Vec3 from 'vec3';
import { MotionArbiter, MOTION_PRIORITY } from './motion-arbiter.js';
import { canBreakSafely, selectBestTool, createSafeMovements, escapeWater, navigateSafely } from './navigation.js';
import { ReflexEngine } from './reflex-engine.js';
import { HearingEngine } from './hearing.js';
import { MemoryEngine } from './memory-engine.js';
import { AssetRegistry } from './asset-registry.js';

test('MotionArbiter enforces priority ownership and prevents idle staring during active task', () => {
    let stopped = 0;
    const bot = {
        pathfinder: { stop: () => { stopped++; }, setGoal: () => {}, setMovements: () => {}, isMoving: () => false },
        pvp: { stop: () => {} },
        clearControlStates: () => {},
    };
    const arbiter = new MotionArbiter(bot);
    let preempted = false;

    const idle = arbiter.acquire('idle_staring', MOTION_PRIORITY.IDLE, 'idle');
    assert.equal(idle.ok, true);
    assert.equal(arbiter.isIdleAllowed(), true);

    const task = arbiter.acquire('mining_task', MOTION_PRIORITY.TASK, 'mine stone', {
        onPreempt: () => { preempted = true; },
    });
    assert.equal(task.ok, true);
    assert.equal(arbiter.isIdleAllowed(), false);

    // Idle cannot hijack task lease
    const denied = arbiter.acquire('idle_staring', MOTION_PRIORITY.IDLE, 'look around');
    assert.equal(denied.ok, false);
    assert.equal(arbiter.setGoal('idle_staring', {}), false);

    // Reflex preempts task cleanly
    const reflex = arbiter.acquire('reflex_engine', MOTION_PRIORITY.REFLEX, 'creeper');
    assert.equal(reflex.ok, true);
    assert.equal(preempted, true);
    assert.ok(stopped >= 1);
    assert.equal(arbiter.isOwner(task.token), false);
    assert.equal(arbiter.setGoal(task.token, {}), false);
    reflex.release();

    // Released / stopped / death / end stale tokens must NEVER own motion
    assert.equal(arbiter.isOwner(reflex.token), false);
    assert.equal(arbiter.setGoal(reflex.token, {}), false);
    assert.equal(arbiter.setControlState(reflex.token, 'jump', true), false);

    const evBot = new EventEmitter();
    evBot.pathfinder = { stop: () => {}, setGoal: () => {}, setMovements: () => {}, isMoving: () => false };
    evBot.pvp = { stop: () => {} };
    evBot.clearControlStates = () => {};
    arbiter.attachBot(evBot);
    const liveTask = arbiter.acquire('live_task', MOTION_PRIORITY.TASK, 'mine');
    assert.equal(arbiter.isOwner(liveTask.token), true);
    evBot.emit('death');
    assert.equal(arbiter.isOwner(liveTask.token), false);
});

test('Navigation blocks bare-hand stone breaking, protects assets, and selects best tool tier', () => {
    const mc26 = minecraftData('26.3');
    const stoneDef = mc26.blocksByName.stone;
    const stoneBlock = {
        ...stoneDef,
        name: 'stone',
        position: new Vec3(2, 64, 0),
        canHarvest: (toolType) => (toolType ? Boolean(stoneDef.harvestTools?.[toolType]) : false),
        digTime: (toolType) => (toolType ? 400 : 7500),
    };

    const bareBot = {
        game: { dimension: 'overworld' },
        registry: mc26,
        inventory: { items: () => [] },
    };
    const bareRes = canBreakSafely(bareBot, stoneBlock);
    assert.equal(bareRes.ok, false);
    assert.equal(bareRes.reason, 'missing_required_tool');

    const woodPick = { name: 'wooden_pickaxe', type: mc26.itemsByName.wooden_pickaxe.id, durabilityUsed: 5 };
    const ironPick = { name: 'iron_pickaxe', type: mc26.itemsByName.iron_pickaxe.id, durabilityUsed: 20 };
    const pickedBot = {
        game: { dimension: 'overworld' },
        registry: mc26,
        inventory: { items: () => [woodPick, ironPick] },
    };
    assert.equal(selectBestTool(pickedBot, stoneBlock).name, 'iron_pickaxe');
    assert.equal(canBreakSafely(pickedBot, stoneBlock).ok, true);

    const mem = new MemoryEngine(':memory:');
    try {
        const assets = new AssetRegistry(mem.db);
        assets.registerAsset({ kind: 'house', name: 'Дом', dimension: 'overworld', x: 2, y: 64, z: 0 });
        const protectedRes = canBreakSafely(pickedBot, stoneBlock, { assetRegistry: assets });
        assert.equal(protectedRes.ok, false);
        assert.equal(protectedRes.reason, 'protected_asset');

        const safeMoves = createSafeMovements({ ...pickedBot, entity: { position: new Vec3(0, 64, 0) }, version: '26.3' });
        assert.equal(safeMoves.canDig, false);
    } finally {
        mem.close();
    }
});

test('escapeWater surfaces and navigates to dry shore block', async () => {
    const blocks = new Map();
    for (let x = -2; x <= 4; x++) {
        for (let z = -2; z <= 2; z++) {
            blocks.set(`${x},63,${z}`, x >= 2 ? 'grass_block' : 'sand');
            blocks.set(`${x},64,${z}`, x >= 2 ? 'air' : 'water');
            blocks.set(`${x},65,${z}`, x >= 2 ? 'air' : 'water');
            blocks.set(`${x},66,${z}`, 'air');
        }
    }

    const controls = [];
    let goals = [];
    const bot = {
        registry: minecraftData('26.3'),
        version: '26.3',
        game: { minY: -64, dimension: 'overworld' },
        entity: { position: new Vec3(0, 64, 0), isInWater: true },
        interrupt_code: false,
        setControlState: (c, v) => controls.push([c, v]),
        clearControlStates: () => {},
        lookAt: () => {},
        blockAt: (p) => {
            const name = blocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`);
            return name ? { name, boundingBox: name === 'air' || name === 'water' ? 'empty' : 'block', position: p } : null;
        },
        pathfinder: {
            setMovements: () => {},
            setGoal: (g) => {
                goals.push(g);
                // Simulate arriving on dry land tile (2, 64, 0)
                bot.entity.position = new Vec3(2, 64, 0);
                bot.entity.isInWater = false;
            },
            stop: () => {},
        },
    };

    const res = await escapeWater(bot, new MotionArbiter(bot), { maxMs: 1000, stepMs: 10 });
    assert.equal(res.ok, true);
    assert.equal(res.reason, 'reached_dry_land');
    assert.ok(goals.length >= 1);
    assert.ok(controls.some(([c, v]) => c === 'jump' && v === true));
});

test('navigateSafely falls back through non-destructive strategies on NoPath', async () => {
    let attempts = 0;
    const bot = {
        registry: minecraftData('26.3'),
        version: '26.3',
        game: { minY: -64, dimension: 'overworld' },
        entity: { position: new Vec3(0, 64, 0), isInWater: false },
        pathfinder: {
            *getPathFromTo(moves) {
                attempts++;
                yield { result: { status: moves.allowParkour ? 'success' : 'noPath', path: [] } };
            },
            setMovements: () => {},
            goto: async () => {},
        },
    };

    const res = await navigateSafely(bot, { x: 10, y: 64, z: 0 }, { escapeWaterFirst: false });
    assert.equal(res.ok, true);
    assert.deepEqual(res.stepsTried, ['strict_non_destructive', 'parkour_non_destructive']);
    assert.equal(attempts, 2);
});

test('ReflexEngine triggers immediately on creeper prime sound, suspends active task, and resumes when safe', async () => {
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.registry = minecraftData('26.3');
    bot.version = '26.3';
    bot.game = { minY: -64, dimension: 'overworld' };
    bot.health = 20;
    bot.food = 18;
    bot.oxygenLevel = 20;
    bot.entity = { position: new Vec3(0, 64, 0), yaw: 0, velocity: new Vec3(0, 0, 0), isInWater: false, isInLava: false, onFire: false };
    bot.entities = {};
    bot.inventory = { items: () => [] };
    bot.setControlState = () => {};
    bot.clearControlStates = () => {};
    const goals = [];
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: (g) => goals.push(g),
        stop: () => {},
    };

    const hearing = new HearingEngine(bot, { criticalTtlMs: 2000 });
    hearing.attach();
    const arbiter = new MotionArbiter(bot);
    let suspended = 0;
    let resumed = 0;
    const reflex = new ReflexEngine(bot, {
        arbiter,
        hearing,
        onSuspend: () => { suspended++; },
        onResume: () => { resumed++; },
    });
    reflex.attach();

    const primeIdx = bot.registry.soundsArray.findIndex((s) => s.name === 'entity.creeper.primed');
    bot._client.emit('sound_effect', { soundId: primeIdx, x: 0, y: 64 * 8, z: 3 * 8, volume: 1, pitch: 1 });

    const r1 = await reflex.tick(Date.now());
    assert.equal(r1.triggered, true);
    assert.equal(r1.hazard, 'creeper_evade');
    assert.equal(suspended, 1);
    assert.equal(goals.length, 1);

    // After critical TTL expires, reflex clears and triggers resume
    await reflex.tick(Date.now() + 5000);
    assert.equal(resumed, 1);
    hearing.detach();
    reflex.detach();
});
