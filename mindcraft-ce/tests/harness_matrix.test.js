import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import minecraftData from 'minecraft-data';
import Vec3 from 'vec3';
import { HarnessRuntimeHub } from '../src/agent/harness/runtime-hub.js';
import { canBreakSafely, escapeWater, navigateSafely } from '../src/agent/harness/navigation.js';
import { MOTION_PRIORITY } from '../src/agent/harness/motion-arbiter.js';
import { STATIC_SYSTEM_PREFIX } from '../src/agent/harness/context-compiler.js';
import { redactSecrets } from '../src/agent/harness/observability.js';
import { encodeCreateGroupPayload } from '../src/voice/radio.js';

function makeScenarioBot() {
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
    bot.food = 18;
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
    bot.interrupt_code = false;
    bot.heldItem = { name: 'oak_log', count: 5 };
    bot.inventory = {
        items: () => [
            { name: 'oak_log', count: 5 },
            { name: 'cobblestone', count: 14 },
            { name: 'cooked_beef', count: 3 },
        ],
        emptySlotCount: () => 30,
    };
    bot.blockAt = (p) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        if (!blocks.has(key)) return null;
        const name = blocks.get(key);
        return { name, boundingBox: name === 'air' || name === 'water' ? 'empty' : 'block', position: p };
    };
    bot.setControlState = () => {};
    bot.clearControlStates = () => {};
    bot.lookAt = () => {};
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: () => {},
        stop: () => {},
        isMoving: () => false,
    };
    bot._blocks = blocks;
    return bot;
}

test('Harness 3.0 20-scenario verification matrix (scenarios 1-10: intent, permissions, anti-repeat, compound control, 26.3 audio)', async () => {
    const bot = makeScenarioBot();
    const hub = new HarnessRuntimeHub({ name: 'UsatyiHudojnik_Matrix', bot }, { useDisk: false, disableEmbedder: true });
    hub.attachBot(bot);
    try {
        // 1. Full inventory query without gather/LLM
        const r1 = await hub.handleInboundText('SPIDIDY', 'Что в инвентаре?');
        assert.equal(r1.skippedLLM, true);
        assert.ok(r1.reply.includes('cobblestone: 14') && r1.reply.includes('oak_log: 5'));

        // 2. Read-only status query preserves active task
        const c2 = hub.intentEngine.classify('SPIDIDY', 'Где твой дом?');
        assert.equal(c2.cancelsTask, false);

        // 3. Direct identity separates SPIDIDY and PiDiDi
        const r3 = await hub.handleInboundText('SPIDIDY', 'Кто ты и кто такой PiDiDi?');
        assert.equal(r3.skippedLLM, true);
        assert.ok(r3.reply.includes('SPIDIDY') && r3.reply.includes('PiDiDi'));

        // 4. Banter / insult stays chat, never triggers attack
        const c4 = hub.intentEngine.classify('SPIDIDY', 'Я тебя побью сейчас');
        assert.equal(c4.intent, 'chat');

        // 5. Anti-repeat filter suppresses parrot loops
        const a1 = hub.intentEngine.antiRepeat.guard('Слышишь. Пиздуй.');
        const a2 = hub.intentEngine.antiRepeat.guard('Слышишь. Пиздуй.', () => 'Занят островом.');
        assert.notEqual(a1, a2);

        // 6. PiDiDi command denied while SPIDIDY allowed
        const r6 = await hub.handleInboundText('PiDiDi', 'Добудь 10 камня');
        assert.equal(r6.denied, true);

        // 7 & 8. Pure stop + compound "Стой, подойди ко мне" execute both stop and tail
        const forwarded = [];
        const r7 = await hub.handleInboundText('SPIDIDY', 'Стой', (_s, txt) => forwarded.push(txt));
        assert.equal(r7.interrupted, true);
        const r8 = await hub.handleInboundText('SPIDIDY', 'Стой, подойди ко мне', (_s, txt) => forwarded.push(txt));
        assert.equal(r8.interrupted, true);
        assert.equal(r8.forwardedTail, 'подойди ко мне');
        assert.equal(forwarded.at(-1), 'подойди ко мне');

        // 9. Negated stop does not stop
        const c9 = hub.intentEngine.classify('SPIDIDY', 'Не останавливайся, копай!');
        assert.notEqual(c9.intent, 'stop');

        // 10. 26.3 creeper prime packet resolves accurately and triggers occluded/open LOS hearing
        const primeId = bot.registry.soundsArray.findIndex((s) => s.name === 'entity.creeper.primed');
        bot._client.emit('sound_effect', { soundId: primeId, x: 0, y: 64 * 8, z: -3 * 8, volume: 1, pitch: 1 });
        const recent = hub.hearing.getRecentSounds({ dangerousOnly: true });
        assert.equal(recent[0].kind, 'creeper_prime');
        assert.equal(recent[0].occluded, false);
    } finally {
        hub.dispose();
    }
});

test('Harness 3.0 20-scenario verification matrix (scenarios 11-20: reflex, wall occlusion, water, harvest/asset guards, 12/32 recovery, cache & voice)', async () => {
    const bot = makeScenarioBot();
    let goalsSet = 0;
    bot.pathfinder.setGoal = () => { goalsSet++; };
    const hub = new HarnessRuntimeHub({ name: 'UsatyiHudojnik_Matrix2', bot }, { useDisk: false, disableEmbedder: true });
    hub.attachBot(bot);

    try {
        // 11. Creeper prime sound behind bot suspends executor & triggers retreat
        hub.executor.activeTask = { taskId: 't11', goal: 'test', status: 'running', stack: [] };
        const primeId = bot.registry.soundsArray.findIndex((s) => s.name === 'entity.creeper.primed');
        bot._client.emit('sound_effect', { soundId: primeId, x: 0, y: 64 * 8, z: 3 * 8, volume: 1, pitch: 1 });
        const tickRes = await hub.runSafeReflexTick();
        assert.equal(tickRes.hazard, 'creeper_evade');
        assert.equal(hub.executor.suspended, true);
        assert.ok(goalsSet >= 1);

        // 12. Zombie sound behind solid wall reports occluded=true
        bot._blocks.set('0,65,-2', 'stone');
        bot._blocks.set('0,65,-3', 'stone');
        const zId = bot.registry.soundsArray.findIndex((s) => s.name === 'entity.zombie.ambient');
        bot._client.emit('sound_effect', { soundId: zId, x: 0, y: 64 * 8, z: -4 * 8, volume: 1, pitch: 1 });
        const zSound = hub.hearing.getRecentSounds({ limit: 5 }).find((s) => s.kind === 'hostile_nearby');
        assert.equal(zSound.occluded, true);

        // 13. Water escape navigates onto dry block
        bot.entity.position = new Vec3(0, 64, 0);
        bot.entity.isInWater = true;
        bot._blocks.set('0,64,0', 'water');
        bot._blocks.set('0,65,0', 'water');
        bot.pathfinder.setGoal = () => {
            bot.entity.position = new Vec3(3, 64, 0);
            bot.entity.isInWater = false;
        };
        const shore = await escapeWater(bot, hub.motionArbiter, { maxMs: 500, stepMs: 10 });
        assert.equal(shore.ok, true);

        // 14 & 15. Bare-hand stone break & protected house break blocked
        const stoneDef = bot.registry.blocksByName.stone;
        const stoneBlock = {
            ...stoneDef,
            name: 'stone',
            position: new Vec3(5, 64, 5),
            canHarvest: (t) => (t ? Boolean(stoneDef.harvestTools?.[t]) : false),
            digTime: () => 7500,
        };
        assert.equal(canBreakSafely(bot, stoneBlock).reason, 'missing_required_tool');
        hub.assetRegistry.registerAsset({ kind: 'house', name: 'Дом', dimension: 'overworld', x: 5, y: 64, z: 5 });
        bot.inventory.items = () => [{ name: 'iron_pickaxe', type: bot.registry.itemsByName.iron_pickaxe.id }];
        assert.equal(canBreakSafely(bot, stoneBlock, { assetRegistry: hub.assetRegistry }).reason, 'protected_asset');

        // 16 & 17 & 18. Tool break 12/32 recovery, house check in AssetRegistry (exists / unloaded / repair), idempotent give
        const existingPlan = hub.planner.plan({ type: 'build_house' }, { observedFacts: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } } });
        assert.equal(existingPlan.strategy, 'htn_already_exists');
        hub.assetRegistry.updateAssetStatus('house:overworld:5,64,5', 'unverified_unloaded');
        const unloadedPlan = hub.planner.plan({ type: 'build_house' }, { observedFacts: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } } });
        assert.equal(unloadedPlan.strategy, 'htn_verify_existing');
        hub.assetRegistry.updateAssetStatus('house:overworld:5,64,5', 'needs_repair');
        const repairPlan = hub.planner.plan({ type: 'build_house' }, { observedFacts: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } } });
        assert.equal(repairPlan.strategy, 'htn_repair');

        let gatherArgs = [];
        hub.executor.suspended = false;
        hub.skillRegistry.register({
            id: 'gather_block',
            run: (_ctx, args) => {
                gatherArgs.push(`${args.target}:${args.count}`);
                if (gatherArgs.length === 1) return { ok: false, status: 'tool_broken', reason: 'tool_broken', progressCount: 12 };
                return { ok: true, progressCount: args.count };
            },
        });
        hub.skillRegistry.register({ id: 'equip_item', run: () => ({ ok: true }) });
        let giveRuns = 0;
        hub.skillRegistry.register({ id: 'give_to_player', run: () => { giveRuns++; return { ok: true }; } });
        hub.taskMemory.recordIdempotentStep('give:s16:SPIDIDY:cobblestone:32', 's16', { ok: true });
        const execRes = await hub.executor.executePlan('s16', '32 камня', {
            ok: true,
            steps: [
                { skillId: 'gather_block', args: { target: 'stone', count: 32 }, targetCount: 32, requiredTool: { category: 'pickaxe', minTier: 'wooden' } },
                { skillId: 'give_to_player', args: { player: 'SPIDIDY', item: 'cobblestone', count: 32 }, idempotentKey: 'give:s16:SPIDIDY:cobblestone:32' },
            ],
        });
        assert.equal(execRes.ok, true, JSON.stringify(execRes));
        assert.deepEqual(gatherArgs, ['stone:32', 'stone:20']);
        assert.equal(giveRuns, 0);

        // 19. MotionArbiter locks out idle during active task
        const taskLease = hub.motionArbiter.acquire('task_mine', MOTION_PRIORITY.TASK, 'mine');
        assert.equal(hub.motionArbiter.isIdleAllowed(), false);
        taskLease.release();

        // 20. Static prefix invariant, secret redaction, SVC group payload, NoPath returns typed status cleanly
        const compiled = hub.contextCompiler.compile({ mode: 'chat', sender: 'SPIDIDY', userText: 'Привет', worldEngine: hub.worldEngine });
        assert.equal(compiled.messages[0].content, STATIC_SYSTEM_PREFIX);
        assert.equal(redactSecrets({ token: 'gsk_secret_value_12345' }).token, '[REDACTED]');
        assert.ok(encodeCreateGroupPayload({ name: 'Радио', type: 0 }).length > 5);
        bot.pathfinder.getPathFromTo = function* () { yield { result: { status: 'noPath', path: [] } }; };
        const navRes = await navigateSafely(bot, {}, { escapeWaterFirst: false });
        assert.equal(navRes.status, 'no_path');
    } finally {
        hub.dispose();
    }
});
