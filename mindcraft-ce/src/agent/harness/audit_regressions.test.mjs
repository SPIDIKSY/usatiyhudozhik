import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import minecraftData from 'minecraft-data';
import Vec3 from 'vec3';
import { HarnessRuntimeHub } from './runtime-hub.js';
import { AdaptiveExecutor } from './adaptive-executor.js';
import { SkillRegistry, registerDefaultSkills } from './skill-registry.js';
import { HybridPlanner } from './planner.js';
import { TaskMemory } from './task-memory.js';
import { MemoryEngine } from './memory-engine.js';
import { AssetRegistry } from './asset-registry.js';
import { MotionArbiter, MOTION_PRIORITY } from './motion-arbiter.js';
import { ReflexEngine } from './reflex-engine.js';
import { HearingEngine } from './hearing.js';
import { GoalEngine } from './goal-engine.js';
import { IslandHarness } from './controller.js';
import { ModelRouter } from './model-router.js';
import { CloudModelBridge } from './cloud-bridge.js';
import { escapeWater, navigateSafely } from './navigation.js';
import { createDefaultSkillActions } from './skill-actions.js';
import { guardBotActions } from '../action_context.js';
import { ActionManager } from '../action_manager.js';

function makeMockBot(overrides = {}) {
    const mc26 = minecraftData('26.3');
    const blocks = new Map();
    for (let x = -12; x <= 12; x++) {
        for (let z = -12; z <= 12; z++) {
            blocks.set(`${x},63,${z}`, 'grass_block');
            blocks.set(`${x},64,${z}`, 'air');
            blocks.set(`${x},65,${z}`, 'air');
        }
    }
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.registry = mc26;
    bot.version = '26.3';
    bot.username = 'UsatyiHudojnik';
    bot.health = 20;
    bot.food = 20;
    bot.oxygenLevel = 20;
    bot.isAlive = true;
    bot.game = { minY: -64, dimension: 'overworld', gameMode: 'survival' };
    bot.time = { timeOfDay: 4000 };
    bot.entity = {
        position: new Vec3(0, 64, 0),
        yaw: 0,
        pitch: 0,
        velocity: new Vec3(0, 0, 0),
        isInWater: false,
        isInLava: false,
        onFire: false,
    };
    bot.entities = {};
    bot.players = {};
    bot.interrupt_code = false;
    bot.output = '';
    const invItems = overrides.items || [];
    bot.inventory = {
        items: () => invItems,
        slots: [],
        emptySlotCount: () => Math.max(0, 36 - invItems.length),
        findInventoryItem: (name) => invItems.find((i) => i.name === name) || null,
    };
    bot.blockAt = (p) => {
        if (!p) return null;
        const name = blocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`);
        if (!name) return null;
        return { name, boundingBox: name === 'air' || name === 'water' ? 'empty' : 'block', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) };
    };
    bot.findBlocks = () => [];
    bot.setControlState = () => {};
    bot.clearControlStates = () => {};
    bot.lookAt = async () => { await Promise.resolve(); };
    bot.equip = async () => { await Promise.resolve(); };
    bot.dig = async () => { await Promise.resolve(); };
    bot.attack = () => {};
    bot.stopDigging = () => {};
    bot.stopFishing = () => {};
    bot.collectBlock = { cancelTask: () => {} };
    bot.pvp = { stop: () => {}, attack: () => {} };
    bot.modes = { isOn: () => false, setOn: () => {}, pause: () => {}, unpause: () => {}, unPauseAll: () => {}, flushBehaviorLog: () => '' };
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: () => {},
        goto: async () => { await Promise.resolve(); },
        stop: () => {},
        isMoving: () => false,
    };
    bot._blocks = blocks;
    Object.assign(bot, overrides);
    guardBotActions(bot);
    return bot;
}

test('1 & 2. Skill result is accounted exactly once and suspend/resume never doubles progress', async () => {
    const mem = new MemoryEngine(':memory:');
    const taskMem = new TaskMemory(mem.db);
    let mined = 0;
    let exec;

    const registry = registerDefaultSkills(new SkillRegistry(), {
        gatherBlock: (_ctx, args) => {
            if (mined === 0) {
                mined += 12;
                // Suspend immediately after skill invocation returns partial progressCount=12
                exec.suspend('creeper');
                setTimeout(() => exec.resume(), 15);
                return { ok: true, status: 'partial', progressCount: 12 };
            }
            // Second suspend right when target 32 is reached (remaining 20)
            const take = Math.min(20, args.count);
            mined += take;
            exec.suspend('creeper_again');
            setTimeout(() => exec.resume(), 15);
            return { ok: true, status: 'ok', progressCount: take };
        },
    });

    exec = new AdaptiveExecutor({
        skillRegistry: registry,
        planner: new HybridPlanner(),
        worldEngine: { capture: () => ({ observedFacts: { inventory: { counts: { stone_pickaxe: 1, cobblestone: mined } } } }) },
        taskMemory: taskMem,
        memoryEngine: mem,
        retryPauseMs: 0,
    });

    const callArgs = [];
    const origInvoke = registry.invoke.bind(registry);
    registry.invoke = (id, ctx, args) => {
        callArgs.push({ id, count: args.count });
        return origInvoke(id, ctx, args);
    };

    const res = await exec.executePlan('mine-32', 'добыть 32 камня', {
        ok: true,
        steps: [{ skillId: 'gather_block', args: { target: 'stone', count: 32 }, targetCount: 32 }],
    });

    assert.equal(res.ok, true);
    assert.equal(mined, 32);
    assert.deepEqual(callArgs, [
        { id: 'gather_block', count: 32 },
        { id: 'gather_block', count: 20 },
    ]);

    // Cancel while suspended saves partial progress before abort and never resumes
    let callsAfterCancel = 0;
    const reg2 = registerDefaultSkills(new SkillRegistry(), {
        gatherBlock: () => {
            callsAfterCancel++;
            exec.suspend('lava');
            setTimeout(() => exec.cancel('stop_command'), 15);
            return { ok: true, status: 'partial', progressCount: 8 };
        },
    });
    exec.skillRegistry = reg2;
    const cancelledRes = await exec.executePlan('mine-cancel', 'отмена в паузе', {
        ok: true,
        steps: [{ skillId: 'gather_block', args: { target: 'stone', count: 32 }, targetCount: 32 }],
    });
    assert.equal(cancelledRes.ok, false);
    assert.equal(cancelledRes.status, 'cancelled');
    assert.equal(callsAfterCancel, 1);
    assert.equal(taskMem.getActiveTask(), null);
    mem.close();
});

test('3. Counted skills reject ok=true without progressCount while non-counted skills do not require it', async () => {
    const worldEngine = { capture: () => ({ observedFacts: { inventory: { counts: { stone_pickaxe: 1 } } } }) };
    const planner = new HybridPlanner();

    for (const [skillId, args] of [
        ['gather_block', { target: 'stone', count: 5 }],
        ['craft_item', { item: 'oak_planks', count: 4 }],
        ['smelt_item', { item: 'raw_iron', count: 2 }],
        ['give_to_player', { player: 'SPIDIDY', item: 'oak_log', count: 2 }],
        ['store_in_chest', { item: 'cobblestone', count: 4 }],
    ]) {
        const reg = registerDefaultSkills(new SkillRegistry(), {
            gatherBlock: () => ({ ok: true }),
            craftItem: () => ({ ok: true }),
            smeltItem: () => ({ ok: true }),
            giveToPlayer: () => ({ ok: true }),
            storeInChest: () => ({ ok: true }),
        });
        const exec = new AdaptiveExecutor({ skillRegistry: reg, planner, worldEngine, retryPauseMs: 0 });
        const res = await exec.executePlan(`counted-${skillId}`, skillId, {
            ok: true,
            steps: [{ skillId, args, targetCount: args.count }],
        });
        assert.equal(res.ok, false, `${skillId} without progressCount must fail`);
    }

    // Non-counted skills succeed cleanly without progressCount
    const nonCountedReg = registerDefaultSkills(new SkillRegistry(), {
        eatFood: () => ({ ok: true }),
        jumpOnce: () => ({ ok: true }),
    });
    const exec2 = new AdaptiveExecutor({ skillRegistry: nonCountedReg, planner, worldEngine, retryPauseMs: 0 });
    const eatRes = await exec2.executePlan('eat-1', 'поесть', { ok: true, steps: [{ skillId: 'eat_food', args: {} }] });
    assert.equal(eatRes.ok, true);
    const jumpRes = await exec2.executePlan('jump-1', 'прыгнуть', { ok: true, steps: [{ skillId: 'jump_once', args: {} }] });
    assert.equal(jumpRes.ok, true);
});

test('4, 5 & 16. Concurrent executePlan() calls isolate state, prevent stale task corruption, and keep manual priority over autonomous', async () => {
    const mem = new MemoryEngine(':memory:');
    const taskMem = new TaskMemory(mem.db);
    let releaseFirst;
    let firstStarted;
    const firstGate = new Promise((r) => { firstStarted = r; });
    let releaseSecond;
    let secondStarted;
    const secondStartGate = new Promise((r) => { secondStarted = r; });
    const secondGate = new Promise((r) => { releaseSecond = r; });

    const reg = registerDefaultSkills(new SkillRegistry(), {
        eatFood: async (ctx) => {
            if (ctx.taskId === 'task-first') {
                firstStarted();
                await new Promise((r) => { releaseFirst = r; });
                return { ok: true };
            }
            if (ctx.taskId === 'task-second') {
                secondStarted();
                await secondGate;
                return ctx.isAborted() ? { ok: false, status: 'cancelled' } : { ok: true };
            }
            return { ok: true };
        },
    });

    const exec = new AdaptiveExecutor({
        skillRegistry: reg,
        planner: new HybridPlanner(),
        worldEngine: { capture: () => ({ observedFacts: { inventory: { counts: {} } } }) },
        taskMemory: taskMem,
        memoryEngine: mem,
        retryPauseMs: 0,
    });

    // Launch manual task 1
    const p1 = exec.executePlan('task-first', 'первая задача', {
        ok: true,
        steps: [{ skillId: 'eat_food', args: {} }],
    }, { priority: 'manual' });
    await firstGate;

    // Autonomous task MUST NOT overwrite running manual task
    const autoDenied = await exec.executePlan('island-auto-1', 'авто-еда', {
        ok: true,
        steps: [{ skillId: 'eat_food', args: {} }],
    }, { priority: 'autonomous' });
    assert.equal(autoDenied.ok, false);
    assert.equal(autoDenied.status, 'preempted_by_manual');
    assert.equal(exec.activeTask?.taskId, 'task-first');

    // Launch manual task 2 concurrently while task 1 is still resolving -> cancels task 1 and waits cleanly
    const p2 = exec.executePlan('task-second', 'вторая задача', {
        ok: true,
        steps: [{ skillId: 'eat_food', args: {} }],
    }, { priority: 'manual' });
    await new Promise((r) => setTimeout(r, 15));
    releaseFirst();

    const r1 = await p1;
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 'cancelled');
    await secondStartGate;
    // Second execution must still be running cleanly and NOT wiped by first finishing!
    assert.equal(exec.activeTask?.taskId, 'task-second');

    releaseSecond();
    const r2 = await p2;
    assert.equal(r2.ok, true);
    assert.equal(r2.taskId, 'task-second');
    assert.equal(exec.activeTask, null);
    assert.equal(taskMem.getActiveTask(), null);
    mem.close();
});

test('6 & 7. Stale motion tokens are rejected by skill actions, navigateSafely, and escapeWater without re-acquiring', async () => {
    const bot = makeMockBot({
        items: [{ name: 'stone_pickaxe', count: 1, type: 1 }, { name: 'oak_log', count: 1, type: 2 }],
    });
    let gotoCalled = 0;
    bot.pathfinder.goto = async () => {
        await Promise.resolve();
        gotoCalled++;
    };
    bot.entity.isInWater = true;

    const hub = new HarnessRuntimeHub({ name: 'StaleTokenBot', bot }, { useDisk: false, disableEmbedder: true });
    hub.attachBot(bot);
    try {
        const oldLease = hub.motionArbiter.acquire('old_action', MOTION_PRIORITY.TASK, 'old');
        assert.equal(oldLease.ok, true);
        oldLease.release();

        // Now arbiter has NO owner; passing stale oldLease.token must STILL fail and NEVER acquire a new lease
        const gatherRes = await hub.skillRegistry.invoke('gather_block', {
            leaseToken: oldLease.token,
            world: { observedFacts: { inventory: { counts: { stone_pickaxe: 1 } } } },
        }, { target: 'stone', count: 1 });
        assert.equal(gatherRes.ok, false);
        assert.equal(gatherRes.reason, 'stale_motion_token');
        assert.equal(hub.motionArbiter.activeLease, null);

        const equipRes = await hub.skillRegistry.invoke('equip_item', { leaseToken: oldLease.token }, { item: 'stone_pickaxe' });
        assert.equal(equipRes.ok, false);
        assert.equal(equipRes.reason, 'stale_motion_token');
        assert.equal(hub.motionArbiter.activeLease, null);

        const navRes = await navigateSafely(bot, { x: 5, y: 64, z: 5 }, {
            arbiter: hub.motionArbiter,
            leaseToken: oldLease.token,
            escapeWaterFirst: false,
        });
        assert.equal(navRes.ok, false);
        assert.equal(navRes.reason, 'stale_motion_token');
        assert.equal(gotoCalled, 0);

        const waterRes = await escapeWater(bot, hub.motionArbiter, { leaseToken: oldLease.token });
        assert.equal(waterRes.ok, false);
        assert.equal(waterRes.reason, 'stale_motion_token');
    } finally {
        hub.dispose();
    }
});

test('8, 9 & 10. Reflex retains lease until safe recovery, resumes 12/32 mining, and Stop during reflex prevents resume', async () => {
    const bot = makeMockBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 1 }] });
    const controls = [];
    const goals = [];
    bot.setControlState = (c, v) => controls.push([c, Boolean(v)]);
    bot.pathfinder.setGoal = (g) => goals.push(g);
    let isMoving = true;
    bot.pathfinder.isMoving = () => isMoving;

    const t0 = Date.now();
    let minePromise = null;
    let pCancel = null;
    const hub = new HarnessRuntimeHub({ name: 'ReflexLifecycleBot', bot }, {
        useDisk: false,
        disableEmbedder: true,
        skillActions: {
            gatherBlock: async (ctx, args) => {
                if (args.count === 32) {
                    const lease = hub.motionArbiter.acquire('skill:gather', MOTION_PRIORITY.TASK, 'mine 32');
                    assert.equal(lease.ok, true);
                    // Creeper appears mid-mining after 12 blocks!
                    bot.entities = { c1: { id: 1, name: 'creeper', position: new Vec3(0, 64, 3) } };
                    await hub.runSafeReflexTick(t0);
                    // Reflex must now own MotionArbiter and mark bot.hudojnikReflexActive=true
                    assert.equal(hub.motionArbiter.isOwner('reflex_engine'), true);
                    assert.equal(bot.hudojnikReflexActive, true);
                    assert.equal(hub.motionArbiter.isOwner(lease.token), false);
                    return { ok: true, status: 'partial', progressCount: 12 };
                }
                // After resume, executor invokes with remaining 20 and acquires fresh lease!
                const freshLease = hub.motionArbiter.acquire('skill:gather', MOTION_PRIORITY.TASK, 'mine remaining 20');
                assert.equal(freshLease.ok, true);
                freshLease.release();
                return { ok: true, status: 'ok', progressCount: args.count };
            },
            equipItem: () => ({ ok: true }),
            escapeWater: () => ({ ok: true }),
            navigateTo: () => ({ ok: true }),
            inspectAsset: () => ({ ok: true }),
        },
    });
    hub.attachBot(bot);

    try {
        // Start 32-block mining; reflex triggers at 12 and suspends executor
        minePromise = hub.executeGoal('mine32-reflex', 'добыть 32 камня', {
            type: 'gather',
            target: 'stone',
            count: 32,
            taskId: 'mine32-reflex',
        });

        // Wait until executor is suspended by reflex
        for (let i = 0; i < 40 && !hub.executor.suspended; i++) {
            await new Promise((r) => setTimeout(r, 10));
        }
        assert.equal(hub.executor.suspended, true);
        assert.equal(hub.motionArbiter.isOwner('reflex_engine'), true);
        assert.equal(bot.hudojnikReflexActive, true);
        assert.ok(controls.some(([c, v]) => c === 'sprint' && v === true));

        // Hazard leaves view, but while recently cleared & still moving, reflex retains ownership
        bot.entities = {};
        const retainRes = await hub.runSafeReflexTick(t0 + 400);
        assert.equal(retainRes.retaining, true);
        assert.equal(hub.motionArbiter.isOwner('reflex_engine'), true);

        // Once safe position reached (not moving), reflex releases & clears sprint/goal & resumes task
        isMoving = false;
        await hub.runSafeReflexTick(t0 + 2500);
        assert.equal(hub.motionArbiter.isOwner('reflex_engine'), false);
        assert.equal(bot.hudojnikReflexActive, false);
        assert.equal(hub.reflexEngine.activeReflex, null);
        assert.ok(controls.some(([c, v]) => c === 'sprint' && v === false));
        assert.equal(goals.at(-1), null);

        const finalRes = await minePromise;
        assert.equal(finalRes.ok, true, JSON.stringify(finalRes));

        // 10. Stop during reflex cancels task and prevents resume after danger clears
        let resumedRuns = 0;
        hub.skillRegistry.register({
            id: 'gather_block',
            counted: true,
            run: async () => {
                resumedRuns++;
                bot.entities = { c2: { id: 2, name: 'creeper', position: new Vec3(0, 64, 2) } };
                await hub.runSafeReflexTick(t0 + 5000);
                return { ok: true, status: 'partial', progressCount: 5 };
            },
        });
        isMoving = true;
        pCancel = hub.executeGoal('mine-stop-reflex', 'добыть 16 камня', {
            type: 'gather',
            target: 'stone',
            count: 16,
            taskId: 'mine-stop-reflex',
        });
        for (let i = 0; i < 40 && !hub.executor.suspended; i++) {
            await new Promise((r) => setTimeout(r, 10));
        }
        await hub.handleInboundText('SPIDIDY', 'Стоп');
        const stoppedRes = await pCancel;
        assert.equal(stoppedRes.ok, false);
        assert.equal(stoppedRes.status, 'cancelled');

        bot.entities = {};
        isMoving = false;
        await hub.runSafeReflexTick(t0 + 8000);
        assert.equal(resumedRuns, 1);
        assert.equal(hub.executor.activeTask, null);
    } finally {
        hub.executor.cancel('test_cleanup');
        await Promise.allSettled([minePromise, pCancel].filter(Boolean));
        hub.dispose();
    }
});

test('11, 12, 13 & 14. Real SQLite file persistence: progress, updatedAt, cancelled non-resumption, and no double give', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hudojnik-restart-'));
    try {
        // 12. TaskMemory updatedAt matches last save, not createdAt
        const tm = new TaskMemory(path.join(tmpDir, 'tm.sqlite'));
        tm.saveTask({ taskId: 't-upd', goal: 'test', status: 'running', stack: [{ skillId: 'eat_food', args: {} }] }, 1000);
        tm.saveTask({ taskId: 't-upd', goal: 'test', status: 'running', stack: [{ skillId: 'eat_food', args: {} }] }, 5500);
        const loaded = tm.loadTask('t-upd');
        const active = tm.getActiveTask();
        assert.equal(loaded.createdAt, 1000);
        assert.equal(loaded.updatedAt, 5500);
        assert.equal(active.updatedAt, 5500);
        tm.close();

        // 11. Restart preserves partial progress (12/32) on real SQLite file and finishes remaining 20
        const botDir1 = path.join(tmpDir, 'bot-progress');
        const bot1 = makeMockBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 1 }] });
        const hub1 = new HarnessRuntimeHub({ name: 'RestartProgress', bot: bot1 }, { botDir: botDir1, disableEmbedder: true });
        hub1.attachBot(bot1);
        hub1.taskMemory.saveTask({
            taskId: 'stone32-persist',
            goal: 'Добыть 32 камня',
            status: 'running',
            priority: 'manual',
            meta: { dimension: 'overworld', owner: 'SPIDIDY' },
            stack: [{ id: 's0', skillId: 'gather_block', args: { target: 'stone', count: 32 }, targetCount: 32, progress: 12 }],
            tempInfra: [],
            recoveryCount: 0,
            totalStepsExecuted: 1,
            signatureCounts: {},
            createdAt: Date.now() - 5000,
        }, Date.now() - 1000);
        hub1.dispose();

        const observedCounts = [];
        const bot2 = makeMockBot({ items: [{ name: 'stone_pickaxe', count: 1, type: 1 }] });
        const hub2 = new HarnessRuntimeHub({ name: 'RestartProgress', bot: bot2 }, {
            botDir: botDir1,
            disableEmbedder: true,
            skillActions: {
                gatherBlock: (_ctx, args) => {
                    observedCounts.push(args.count);
                    return { ok: true, progressCount: args.count };
                },
                equipItem: () => ({ ok: true }),
            },
        });
        hub2.attachBot(bot2);
        const restoredRes = await hub2.restorePersistedTask();
        assert.equal(restoredRes?.ok, true);
        assert.deepEqual(observedCounts, [20]);
        assert.equal(hub2.taskMemory.getActiveTask(), null);
        hub2.dispose();

        // 13. Cancelled task is NOT restored after restart
        const botDir2 = path.join(tmpDir, 'bot-cancel');
        const hubC1 = new HarnessRuntimeHub({ name: 'RestartCancel', bot: makeMockBot() }, { botDir: botDir2, disableEmbedder: true });
        hubC1.taskMemory.saveTask({
            taskId: 'cancelled-persist',
            goal: 'Отменённая',
            status: 'running',
            stack: [{ id: 'c0', skillId: 'eat_food', args: {} }],
        });
        hubC1.executor.cancel('stop_command');
        hubC1.dispose();

        const hubC2 = new HarnessRuntimeHub({ name: 'RestartCancel', bot: makeMockBot() }, { botDir: botDir2, disableEmbedder: true });
        assert.equal(await hubC2.restorePersistedTask({ requireWorldReady: false }), null);
        hubC2.dispose();

        // 14. Crash mid give_to_player after items left inventory NEVER re-runs give_to_player
        const botDir3 = path.join(tmpDir, 'bot-give');
        const hubG1 = new HarnessRuntimeHub({ name: 'RestartGive', bot: makeMockBot() }, { botDir: botDir3, disableEmbedder: true });
        hubG1.taskMemory.saveTask({
            taskId: 'give-crash',
            goal: 'Отдать 4 хлеба',
            status: 'running',
            priority: 'manual',
            meta: { dimension: 'overworld', owner: 'SPIDIDY' },
            stack: [{
                id: 'g0',
                skillId: 'give_to_player',
                args: { player: 'SPIDIDY', item: 'bread', count: 4 },
                targetCount: 4,
                progress: 0,
                idempotentKey: 'give:crash:SPIDIDY:bread:4',
                lastAttempt: {
                    at: Date.now() - 500,
                    skillId: 'give_to_player',
                    args: { player: 'SPIDIDY', item: 'bread', count: 4 },
                    beforeCounts: { bread: 6 },
                },
            }],
            createdAt: Date.now() - 1000,
        }, Date.now() - 500);
        hubG1.dispose();

        let giveCalls = 0;
        const botAfterGive = makeMockBot({ items: [{ name: 'bread', count: 2, type: 1 }] });
        const hubG2 = new HarnessRuntimeHub({ name: 'RestartGive', bot: botAfterGive }, {
            botDir: botDir3,
            disableEmbedder: true,
            skillActions: {
                giveToPlayer: () => { giveCalls++; return { ok: true, progressCount: 4 }; },
            },
        });
        hubG2.attachBot(botAfterGive);
        const giveRestore = await hubG2.restorePersistedTask();
        assert.equal(giveCalls, 0);
        assert.equal(giveRestore?.ok, false);
        assert.equal(giveRestore?.status, 'uncertain');
        hubG2.dispose();
    } finally {
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
        } catch {
            // Best-effort temp dir cleanup on Windows SQLite handles
        }
    }
});

test('15 & 17. GoalEngine drives autonomous decisions without starvation stall and cancels autonomous LLM planning', async () => {
    const mem = new MemoryEngine(':memory:');
    const assets = new AssetRegistry(mem.db);
    const goalEngine = new GoalEngine({ assetRegistry: assets });

    // Low food with raw beef + fuel + furnace must choose smelt_food instead of idling
    const foodSnap = {
        observedFacts: {
            dimension: 'overworld',
            health: 18,
            food: 6,
            waterState: { inWater: false },
            inventory: { counts: { beef: 3, coal: 2, furnace: 1 }, freeSlots: 20 },
            workstations: [],
            nearbyResources: [],
            time: { phase: 'день' },
        },
    };
    const foodGoal = goalEngine.selectAutonomousGoal(foodSnap, { hasRegion: true, now: 10000 });
    assert.equal(foodGoal?.type, 'smelt');
    assert.equal(foodGoal?.item, 'beef');

    // Failure backoff prevents infinite ping-pong on same failing goal
    goalEngine.recordOutcome('smelt_food', false, 'furnace_blocked', 10500);
    const nextGoal = goalEngine.selectAutonomousGoal(foodSnap, { hasRegion: true, now: 12000, ignoreGlobalCooldown: true });
    assert.notEqual(nextGoal?.key, 'smelt_food');

    // IslandHarness.choose passes ModelRouter scoped signal and aborts when plan scope cancelled
    let observedSignal = null;
    const router = new ModelRouter({
        localRuntime: { plannerModel: 'qwen3-coder:30b', chat: () => Promise.resolve({ text: '' }) },
    });
    const mockController = {
        agent: { hudPhase: '' },
        bot: { health: 20, food: 20, time: { timeOfDay: 4000 }, inventory: { items: () => [] } },
        state: { house: null, last: '' },
        planQueue: [],
        planGoal: '',
        lastPlannerAt: 0,
        runtime: {
            modelRouter: router,
            llmRuntime: {
                plannerModel: 'qwen3-coder:30b',
                plan: ({ signal }) => new Promise((resolve) => {
                    observedSignal = signal;
                    signal?.addEventListener('abort', () => resolve({ text: '' }), { once: true });
                }),
            },
        },
    };
    const choosePromise = IslandHarness.prototype.choose.call(mockController, ['shelter', 'wood']);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(observedSignal);
    assert.equal(observedSignal.aborted, false);
    router.cancelScope('plan', 'manual_command');
    assert.equal(observedSignal.aborted, true);
    const chosen = await choosePromise;
    assert.equal(chosen, 'shelter');

    mem.close();
});

test('18. Cancelled ModelRouter / CloudModelBridge request never invokes fallback local model', async () => {
    let localCalls = 0;
    const prevCloud = process.env.HUDOJNIK_CLOUD;
    const prevTooken = process.env.TOOKEN_API_KEY;
    process.env.HUDOJNIK_CLOUD = '1';
    process.env.TOOKEN_API_KEY = 'test-tooken-key-for-abort';
    try {
        const router = new ModelRouter({
            localRuntime: {
                chat: () => {
                    localCalls++;
                    return Promise.resolve({ text: 'fallback' });
                },
            },
            cloudEnabled: true,
            cloudHandler: async ({ signal }) => {
                await new Promise((r) => setTimeout(r, 30));
                if (signal?.aborted) throw signal.reason || new Error('aborted');
                return { text: 'cloud' };
            },
        });
        const scoped = router.beginScopedRequest('chat');
        const gen = router.generate({
            intent: 'chat',
            needsCreativity: true,
            signal: scoped.signal,
            messages: [{ role: 'user', content: 'hi' }],
        });
        setTimeout(() => router.cancelScope('chat', 'user_stop'), 5);
        await assert.rejects(gen);
        assert.equal(localCalls, 0);

        const bridge = new CloudModelBridge({
            fetchFn: (_url, init) => new Promise((_, reject) => {
                init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), { once: true });
            }),
        });
        const ac = new AbortController();
        setTimeout(() => ac.abort(new Error('cancelled')), 5);
        await assert.rejects(bridge.sendWithFallback({
            messages: [{ role: 'user', content: 'hi' }],
            systemPrompt: 'sys',
            localModel: { sendRequest: () => { localCalls++; return 'local'; } },
            signal: ac.signal,
        }));
        assert.equal(localCalls, 0);
    } finally {
        if (prevCloud === undefined) delete process.env.HUDOJNIK_CLOUD;
        else process.env.HUDOJNIK_CLOUD = prevCloud;
        if (prevTooken === undefined) delete process.env.TOOKEN_API_KEY;
        else process.env.TOOKEN_API_KEY = prevTooken;
    }
});

test('19, 20, 21 & 22. Real skill handlers respect motion lease, disconnect cleans up, followPlayer policy works, and attachBot avoids duplicate listeners', async () => {
    const bot = makeMockBot({
        items: [{ name: 'oak_planks', count: 4, type: 1 }, { name: 'cooked_beef', count: 2, type: 2 }],
        players: { SPIDIDY: { entity: { position: new Vec3(1, 64, 0) } } },
    });
    const hub = new HarnessRuntimeHub({ name: 'IntegrationBot', bot }, { useDisk: false, disableEmbedder: true });
    hub.attachBot(bot);

    // 22. Re-attaching same bot and cycling hub does NOT multiply listeners
    const deathCount1 = bot.listenerCount('death');
    const soundCount1 = bot._client.listenerCount('sound_effect');
    hub.attachBot(bot);
    assert.equal(bot.listenerCount('death'), deathCount1);
    assert.equal(bot._client.listenerCount('sound_effect'), soundCount1);

    // 19. Real skill handlers honor MotionArbiter priority blocking
    const highLease = hub.motionArbiter.acquire('reflex_engine', MOTION_PRIORITY.REFLEX, 'danger');
    assert.equal(highLease.ok, true);
    for (const [skillId, args] of [
        ['hit_player', { player: 'SPIDIDY' }],
        ['jump_once', {}],
        ['place_station', { block: 'oak_planks' }],
        ['eat_food', {}],
    ]) {
        if (skillId === 'eat_food') bot.food = 10;
        const r = await hub.skillRegistry.invoke(skillId, {}, args);
        assert.equal(r.ok, false, `${skillId} must respect REFLEX lease`);
        assert.equal(r.reason, 'arbiter_blocked');
    }
    highLease.release();

    // 21. Long-running follow_player uses longRunningDurationMs policy and survives reflex suspend/resume
    const followExec = new AdaptiveExecutor({
        skillRegistry: hub.skillRegistry,
        planner: hub.planner,
        worldEngine: hub.worldEngine,
        maxDurationMs: 25,
        longRunningDurationMs: 5000,
        retryPauseMs: 0,
    });
    let followPasses = 0;
    hub.skillRegistry.register({
        id: 'follow_player',
        longRunning: true,
        run: async (ctx) => {
            followPasses++;
            if (followPasses === 1) {
                followExec.suspend('creeper');
                setTimeout(() => followExec.resume(), 15);
                return { ok: false, status: 'preempted', reason: 'motion_preempted' };
            }
            await new Promise((r) => setTimeout(r, 40)); // Exceeds 25ms normal maxDurationMs!
            if (ctx.isAborted()) return { ok: false, status: 'cancelled' };
            followExec.cancel('owner_stop');
            return { ok: false, status: 'cancelled' };
        },
    });
    const followPlan = hub.planner.plan({ type: 'follow', player: 'SPIDIDY' }, hub.worldEngine.capture());
    const followRes = await followExec.executePlan('follow-1', 'иди за мной', followPlan);
    assert.equal(followPasses, 2);
    assert.notEqual(followRes.status, 'timeout');

    // 20. Disconnect ('end') cleans up active MotionArbiter lease, ReflexEngine state, and rejects async stop without unhandled rejection
    bot.stopDigging = () => Promise.reject(new Error('socket closed'));
    const activeLease = hub.motionArbiter.acquire('mining', MOTION_PRIORITY.TASK, 'mine');
    hub.reflexEngine.activeReflex = { kind: 'creeper_evade', startedAt: Date.now(), lastHazardAt: Date.now(), priority: 95 };
    bot.hudojnikReflexActive = true;
    bot.emit('end', 'disconnect');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(hub.motionArbiter.isOwner(activeLease.token), false);
    assert.equal(hub.reflexEngine.activeReflex, null);
    assert.equal(bot.hudojnikReflexActive, false);

    hub.dispose();
    assert.equal(bot.listenerCount('death'), 0);
    assert.equal(bot._client.listenerCount('sound_effect'), 0);
});
