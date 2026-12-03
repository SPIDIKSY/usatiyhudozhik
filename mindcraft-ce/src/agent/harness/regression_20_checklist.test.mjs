import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import minecraftData from 'minecraft-data';
import Vec3 from 'vec3';
import { HarnessRuntimeHub } from './runtime-hub.js';
import { MOTION_PRIORITY } from './motion-arbiter.js';
import { navigateSafely } from './navigation.js';
import { executeRequest } from './requests.js';
import { ActionManager } from '../action_manager.js';
import { guardBotActions } from '../action_context.js';

function makeBot() {
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.registry = minecraftData('26.3');
    bot.version = '26.3';
    bot.username = 'UsatyiHudojnik';
    bot.health = 20;
    bot.food = 20;
    bot.oxygenLevel = 20;
    bot.game = { minY: -64, dimension: 'overworld' };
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
    bot.inventory = { items: () => [], emptySlotCount: () => 20 };
    bot.blockAt = () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(0, 64, 0) });
    bot.setControlState = () => {};
    bot.clearControlStates = () => {};
    bot.lookAt = async () => { await Promise.resolve(); };
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: () => {},
        goto: async () => { await Promise.resolve(); },
        stop: () => {},
        isMoving: () => false,
    };
    bot.pvp = { stop: () => {} };
    bot.collectBlock = { cancelTask: () => {} };
    bot.stopDigging = () => {};
    guardBotActions(bot);
    return bot;
}

test('Denied MotionArbiter lease prevents conflicting action launch', async () => {
    const bot = makeBot();
    let gotoCalls = 0;
    bot.pathfinder.goto = async () => {
        await Promise.resolve();
        gotoCalls++;
    };
    const hub = new HarnessRuntimeHub({ name: 'LeaseDenyBot', bot }, { useDisk: false, disableEmbedder: true });
    hub.attachBot(bot);
    try {
        const reflexLease = hub.motionArbiter.acquire('reflex_engine', MOTION_PRIORITY.REFLEX, 'danger');
        assert.equal(reflexLease.ok, true);

        const navRes = await navigateSafely(bot, { x: 10, y: 64, z: 10 }, {
            arbiter: hub.motionArbiter,
            priority: MOTION_PRIORITY.TASK,
            escapeWaterFirst: false,
        });
        assert.equal(navRes.ok, false);
        assert.equal(navRes.reason, 'arbiter_blocked');
        assert.equal(gotoCalls, 0);

        const equipRes = await hub.skillRegistry.invoke('equip_item', {}, { item: 'stone_pickaxe' });
        assert.equal(equipRes.ok, false);
        reflexLease.release();
    } finally {
        hub.dispose();
    }
});

test('Stop cancels active AdaptiveExecutor task and dialogue does not interrupt active mining', async () => {
    const bot = makeBot();
    let releaseStep;
    const stepStarted = new Promise((resolve) => {
        releaseStep = resolve;
    });
    let allowFinish;
    const finishGate = new Promise((resolve) => {
        allowFinish = resolve;
    });

    const hub = new HarnessRuntimeHub({ name: 'StopAndDialogueBot', bot }, {
        useDisk: false,
        disableEmbedder: true,
        skillActions: {
            gatherBlock: async (ctx) => {
                releaseStep();
                await finishGate;
                if (ctx.isAborted?.()) return { ok: false, status: 'cancelled' };
                return { ok: true, progressCount: 4 };
            },
            equipItem: () => ({ ok: true }),
            escapeWater: () => ({ ok: true }),
            navigateTo: () => ({ ok: true }),
            inspectAsset: () => ({ ok: true }),
        },
    });
    hub.attachBot(bot);

    try {
        const execPromise = hub.executeGoal('mine-1', 'добыть 4 бревна', {
            type: 'gather',
            target: 'oak_log',
            count: 4,
            taskId: 'mine-1',
        });
        await stepStarted;

        // Dialogue/read-only query must NOT cancel the running task
        const readRes = await hub.handleInboundText('SPIDIDY', 'Усатый, ты что, камни опять рубишь?');
        assert.equal(readRes.handled, true);
        assert.equal(readRes.skippedLLM, true);
        assert.ok(hub.executor.activeTask !== null);

        // Stop command immediately cancels active task & motion
        const stopRes = await hub.handleInboundText('SPIDIDY', 'Стоп');
        assert.equal(stopRes.interrupted, true);
        allowFinish();

        const finalExec = await execPromise;
        assert.equal(finalExec.ok, false);
        assert.equal(finalExec.status, 'cancelled');
        assert.equal(hub.executor.activeTask, null);
    } finally {
        hub.dispose();
    }
});

test('executeRequest routes work through unified HarnessRuntimeHub AdaptiveExecutor without parallel competing executor', async () => {
    const bot = makeBot();
    const replies = [];
    const hub = new HarnessRuntimeHub({ name: 'UnifiedExecBot', bot }, {
        useDisk: false,
        disableEmbedder: true,
        skillActions: {
            gatherBlock: () => ({ ok: true, progressCount: 3 }),
            craftItem: () => ({ ok: true, progressCount: 1 }),
            equipItem: () => ({ ok: true }),
            escapeWater: () => ({ ok: true }),
            navigateTo: () => ({ ok: true }),
            inspectAsset: () => ({ ok: true }),
        },
    });
    hub.attachBot(bot);

    let executeGoalCalls = 0;
    const origExecuteGoal = hub.executeGoal.bind(hub);
    hub.executeGoal = (...args) => {
        executeGoalCalls++;
        return origExecuteGoal(...args);
    };

    const agent = {
        name: 'UnifiedExecBot',
        bot,
        _foregroundVersion: 1,
        harness: { state: { region: null, enabled: false }, runtime: hub },
        history: { getHistory: () => [], add: () => {}, save: () => {} },
        clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt: () => { bot.interrupt_code = true; },
        routeResponse: (_to, text) => { replies.push(text); },
    };
    agent.actions = new ActionManager(agent);

    try {
        const handled = await executeRequest(agent, 'SPIDIDY', 'Сделай каменную кирку', 'task', 1);
        assert.equal(handled, true);
        assert.equal(executeGoalCalls, 1);
        assert.equal(replies.length, 1);
    } finally {
        hub.dispose();
    }
});
