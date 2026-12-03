import test from 'node:test';
import assert from 'node:assert/strict';
import { SkillRegistry, registerDefaultSkills } from './skill-registry.js';
import { TaskMemory } from './task-memory.js';
import { ResourceReservation } from './resource-reservation.js';
import { PreparationEngine } from './preparation.js';
import { HybridPlanner } from './planner.js';
import { AdaptiveExecutor } from './adaptive-executor.js';
import { MemoryEngine } from './memory-engine.js';
import { AssetRegistry } from './asset-registry.js';

test('AdaptiveExecutor recovers from pickaxe breakage at 12/32, crafts spare pickaxe, and finishes remaining 20', async () => {
    const counts = { oak_log: 2, wooden_pickaxe: 1, cobblestone: 0 };
    const workstations = [];
    const actionsLog = [];
    const worldEngine = {
        capture: () => ({
            observedFacts: {
                dimension: 'overworld',
                position: { x: 0, y: 64, z: 0 },
                workstations,
                inventory: { counts: { ...counts }, freeSlots: 20 },
            },
        }),
    };

    const registry = registerDefaultSkills(new SkillRegistry(), {
        gatherBlock: (_ctx, args) => {
            actionsLog.push(`gather:${args.target}:${args.count}`);
            if (args.target === 'stone' && counts.wooden_pickaxe > 0 && args.count === 32) {
                counts.wooden_pickaxe = 0; // breaks partway at 12
                counts.cobblestone += 12;
                return { ok: false, status: 'tool_broken', reason: 'tool_broken', progressCount: 12 };
            }
            if (args.target === 'stone' && (counts.wooden_pickaxe > 0 || counts.stone_pickaxe > 0)) {
                counts.cobblestone += args.count;
                return { ok: true, progressCount: args.count };
            }
            if (args.target === 'oak_log') {
                counts.oak_log += args.count;
                return { ok: true, progressCount: args.count };
            }
            return { ok: false, reason: 'missing_required_tool' };
        },
        craftItem: (_ctx, args) => {
            actionsLog.push(`craft:${args.item}`);
            counts[args.item] = (counts[args.item] || 0) + (args.count || 1);
            return { ok: true, progressCount: args.count || 1 };
        },
        placeStation: (_ctx, args) => {
            workstations.push({ name: args.block, distance: 1 });
            actionsLog.push(`place:${args.block}`);
            return { ok: true };
        },
        pickupStation: (_ctx, args) => {
            actionsLog.push(`pickup:${args.block}`);
            return { ok: true };
        },
        equipItem: (_ctx, args) => {
            actionsLog.push(`equip:${args.item}`);
            return { ok: true };
        },
    });

    const mem = new MemoryEngine(':memory:');
    const taskMem = new TaskMemory(mem.db);
    const reservation = new ResourceReservation();
    const planner = new HybridPlanner({ preparation: new PreparationEngine() });
    const executor = new AdaptiveExecutor({
        skillRegistry: registry,
        planner,
        worldEngine,
        taskMemory: taskMem,
        memoryEngine: mem,
        reservation,
    });

    const plan = planner.plan({ taskId: 'stone32', type: 'gather', target: 'stone', count: 32 }, worldEngine.capture(), reservation);
    assert.equal(plan.ok, true);

    const res = await executor.executePlan('stone32', 'добыть 32 камня', plan);
    assert.equal(res.ok, true);
    assert.equal(counts.cobblestone, 32);
    assert.ok(actionsLog.includes('gather:stone:32'));
    assert.ok(actionsLog.includes('gather:stone:20'));
    assert.equal(actionsLog.includes('craft:wooden_pickaxe'), true);
    assert.equal(taskMem.getActiveTask(), null);
    mem.close();
});

test('HybridPlanner verifies unloaded house or repairs damaged house instead of duplicating, and idempotent give prevents double delivery', async () => {
    const mem = new MemoryEngine(':memory:');
    const assets = new AssetRegistry(mem.db);
    const planner = new HybridPlanner({ assetRegistry: assets });

    assets.registerAsset({ kind: 'house', name: 'Дом у сосны', dimension: 'overworld', x: 50, y: 64, z: 50, status: 'unverified_unloaded' });
    const planUnloaded = planner.plan({ type: 'build_house' }, { observedFacts: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } } });
    assert.equal(planUnloaded.strategy, 'htn_verify_existing');

    assets.updateAssetStatus('house:overworld:50,64,50', 'needs_repair');
    const planRepair = planner.plan({ type: 'build_house' }, { observedFacts: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } } });
    assert.equal(planRepair.strategy, 'htn_repair');

    // Idempotent give step never fires twice after committed token
    let giveCalls = 0;
    const registry = registerDefaultSkills(new SkillRegistry(), {
        giveToPlayer: () => { giveCalls++; return { ok: true }; },
    });
    const taskMem = new TaskMemory(mem.db);
    const stepToken = 'give:t1:SPIDIDY:bread:4';
    taskMem.recordIdempotentStep(stepToken, 't1', { ok: true });
    const executor = new AdaptiveExecutor({
        skillRegistry: registry,
        planner,
        worldEngine: { capture: () => ({ observedFacts: { inventory: { counts: {} } } }) },
        taskMemory: taskMem,
        memoryEngine: mem,
    });
    const givePlan = {
        ok: true,
        steps: [{ skillId: 'give_to_player', args: { player: 'SPIDIDY', item: 'bread', count: 4 }, idempotentKey: stepToken }],
    };
    const r = await executor.executePlan('t1', 'отдать хлеб', givePlan);
    assert.equal(r.ok, true);
    assert.equal(giveCalls, 0);
    mem.close();
});

test('ResourceReservation protects reserved stock and AdaptiveExecutor stops infinite failure loops cleanly', async () => {
    const reservation = new ResourceReservation();
    reservation.reserve('house_build', { oak_planks: 24 });
    assert.equal(reservation.getAvailable('oak_planks', 30, 'other_task'), 6);
    assert.equal(reservation.getAvailable('oak_planks', 30, 'house_build'), 30);

    const registry = registerDefaultSkills(new SkillRegistry(), {
        navigateTo: () => ({ ok: false, status: 'no_path', reason: 'no_path' }),
        escapeWater: () => ({ ok: true }),
    });
    const planner = new HybridPlanner();
    const executor = new AdaptiveExecutor({
        skillRegistry: registry,
        planner,
        worldEngine: { capture: () => ({ observedFacts: { inventory: { counts: {} } } }) },
        maxRecoveryAttempts: 2,
    });
    const res = await executor.executePlan('loop-test', 'дойти до точки', {
        ok: true,
        steps: [{ skillId: 'navigate_to', args: { x: 999, y: 64, z: 999 } }],
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'recovery_limit');
});

test('SkillRegistry unbound handlers return explicit failure and HarnessRuntimeHub binds production skills', async () => {
    const bare = registerDefaultSkills(new SkillRegistry(), {});
    const pickupRes = await bare.invoke('pickup_station', {}, { block: 'crafting_table' });
    assert.equal(pickupRes.ok, false);
    assert.equal(pickupRes.reason, 'not_bound');

    const inspectRes = await bare.invoke('inspect_asset', {}, { assetKey: 'house:1' });
    assert.equal(inspectRes.ok, false);
    assert.equal(inspectRes.reason, 'not_bound');

    const { HarnessRuntimeHub } = await import('./runtime-hub.js');
    const unloadedBot = {
        game: { dimension: 'overworld' },
        blockAt: () => null,
        inventory: { items: () => [], emptySlotCount: () => 20 },
    };
    const hub = new HarnessRuntimeHub({ name: 'SkillBindCheck', bot: unloadedBot }, { useDisk: false, disableEmbedder: true });
    try {
        for (const id of [
            'gather_block', 'craft_item', 'smelt_item', 'equip_item', 'navigate_to',
            'escape_water', 'give_to_player', 'place_station', 'pickup_station',
            'build_shelter', 'store_in_chest', 'inspect_asset', 'eat_food',
        ]) {
            assert.ok(hub.skillRegistry.has(id), `missing skill ${id}`);
        }
        hub.assetRegistry.registerAsset({ kind: 'house', name: 'Дом', dimension: 'overworld', x: 100, y: 64, z: 100 });
        const unloadedInspect = await hub.skillRegistry.invoke('inspect_asset', {}, { assetKey: 'house:overworld:100,64,100' });
        assert.equal(unloadedInspect.ok, false);
        assert.equal(unloadedInspect.status, 'unverified_unloaded');
    } finally {
        hub.dispose();
    }
});

test('AdaptiveExecutor supports real suspend/resume, cancel without auto-resume, and partial progress retention', async () => {
    let calls = 0;
    let gatheredTotal = 0;
    const registry = registerDefaultSkills(new SkillRegistry(), {
        gatherBlock: (_ctx, args) => {
            calls++;
            const take = Math.min(args.count, 5);
            gatheredTotal += take;
            return { ok: true, status: take < args.count ? 'partial' : 'ok', progressCount: take };
        },
    });
    const mem = new MemoryEngine(':memory:');
    const taskMem = new TaskMemory(mem.db);
    const executor = new AdaptiveExecutor({
        skillRegistry: registry,
        planner: new HybridPlanner(),
        worldEngine: { capture: () => ({ observedFacts: { inventory: { counts: { wooden_pickaxe: 1 } } } }) },
        taskMemory: taskMem,
        memoryEngine: mem,
        retryPauseMs: 0,
    });

    // Partial ok=true must keep frame until 10/10 reached (two batches of 5)
    const partialRes = await executor.executePlan('p1', 'добыть 10', {
        ok: true,
        steps: [{ skillId: 'gather_block', args: { target: 'oak_log', count: 10 }, targetCount: 10 }],
    });
    assert.equal(partialRes.ok, true);
    assert.equal(gatheredTotal, 10);
    assert.equal(calls, 2);

    // Suspend mid-task then resume completes; cancel aborts without auto-resume
    let stepCalls = 0;
    const suspendReg = registerDefaultSkills(new SkillRegistry(), {
        craftItem: () => {
            stepCalls++;
            if (stepCalls === 1) {
                executor.suspend('creeper');
                setTimeout(() => executor.resume(), 20);
            }
            return { ok: true };
        },
    });
    const suspendExec = new AdaptiveExecutor({
        skillRegistry: suspendReg,
        planner: new HybridPlanner(),
        worldEngine: { capture: () => ({ observedFacts: { inventory: { counts: {} } } }) },
        taskMemory: taskMem,
        retryPauseMs: 0,
    });
    const origCraft = suspendReg.get('craft_item');
    origCraft.run = (_ctx, args) => {
        stepCalls++;
        if (stepCalls === 1) {
            suspendExec.suspend('creeper');
            setTimeout(() => suspendExec.resume(), 20);
        }
        return { ok: true, progressCount: args?.count || 1 };
    };
    const resResumed = await suspendExec.executePlan('s1', 'два шага', {
        ok: true,
        steps: [
            { skillId: 'craft_item', args: { item: 'stick', count: 1 } },
            { skillId: 'craft_item', args: { item: 'torch', count: 1 } },
        ],
    });
    assert.equal(resResumed.ok, true);
    assert.equal(stepCalls, 2);

    // Cancel while suspended clears activeTask and never resumes
    let cancelCalls = 0;
    origCraft.run = (_ctx, args) => {
        cancelCalls++;
        suspendExec.suspend('lava');
        setTimeout(() => suspendExec.cancel('stop_command'), 20);
        return { ok: true, progressCount: args?.count || 1 };
    };
    const resCancelled = await suspendExec.executePlan('s2', 'отмена', {
        ok: true,
        steps: [
            { skillId: 'craft_item', args: { item: 'stick', count: 1 } },
            { skillId: 'craft_item', args: { item: 'torch', count: 1 } },
        ],
    });
    assert.equal(resCancelled.ok, false);
    assert.equal(resCancelled.status, 'cancelled');
    assert.equal(cancelCalls, 1);
    assert.equal(taskMem.getActiveTask(), null);
    mem.close();
});
