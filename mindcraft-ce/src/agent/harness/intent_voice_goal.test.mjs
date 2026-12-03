import test from 'node:test';
import assert from 'node:assert/strict';
import { IntentEngine, AntiRepeatFilter, resolvePlayerIdentity } from './intent-engine.js';
import { ExperienceEngine } from './experience-engine.js';
import { GoalEngine } from './goal-engine.js';
import { MemoryEngine } from './memory-engine.js';
import { AssetRegistry } from './asset-registry.js';
import { VoiceRadioManager, encodeCreateGroupPayload } from '../../voice/radio.js';

test('IntentEngine handles SPIDIDY vs PiDiDi permissions, compound stop+command, read queries, and attack safety', () => {
    const engine = new IntentEngine();

    assert.equal(resolvePlayerIdentity('SPIDIDY').allowControl, true);
    assert.equal(resolvePlayerIdentity('PiDiDi').role, 'dog_companion');
    assert.equal(resolvePlayerIdentity('PiDiDi').allowControl, false);

    // Compound command: "Стой, подойди ко мне" must BOTH interrupt old task AND emit nextIntent=approach_player
    const compound = engine.classify('SPIDIDY', 'Стой, подойди ко мне');
    assert.equal(compound.intent, 'compound_control');
    assert.equal(compound.interruptFirst, true);
    assert.equal(compound.authorized, true);
    assert.equal(compound.nextIntent.action, 'approach_player');

    // Read-only queries never cancel an active task
    const invQuery = engine.classify('SPIDIDY', 'Что у тебя в инвентаре?');
    assert.equal(invQuery.intent, 'read_query');
    assert.equal(invQuery.queryType, 'inventory');
    assert.equal(invQuery.cancelsTask, false);

    const invReply = engine.answerDeterministicQuery(invQuery, {
        observedFacts: {
            heldItem: { name: 'stone_pickaxe', count: 1 },
            inventory: { counts: { stone_pickaxe: 1, oak_log: 6, cobblestone: 12 } },
        },
    });
    assert.ok(invReply.includes('oak_log: 6'));
    assert.ok(invReply.includes('cobblestone: 12'));

    // Banter / insult never creates attack_player
    const banter = engine.classify('SPIDIDY', 'Я тебя убью сейчас, дурак');
    assert.equal(banter.intent, 'chat');
    assert.equal(banter.cancelsTask, false);

    // Negated stop does not stop
    const negated = engine.classify('SPIDIDY', 'Не останавливайся, копай дальше');
    assert.notEqual(negated.intent, 'stop');

    // Profanity + typo compound stop+approach from live log ("сука стой и иди ког мне")
    const noisyCompound = engine.classify('SPIDIDY', 'сука стой и иди ког мне');
    assert.equal(noisyCompound.intent, 'compound_control');
    assert.equal(noisyCompound.tailText, 'иди ко мне');
    assert.equal(noisyCompound.nextIntent.action, 'approach_player');

    // "деревья есть, иди руби их" must gather wood, never reply with inventory list
    const chopCmd = engine.classify('SPIDIDY', 'У тебя вон деревья есть выращенные, иди руби их');
    assert.equal(chopCmd.intent, 'task');
    assert.equal(chopCmd.action, 'gather');

    // Whisper mishearing "графин" in clear command maps to gravel
    const gravelCmd = engine.classify('SPIDIDY', 'Ты этот графин нахуй уберешь отсюда?');
    assert.equal(gravelCmd.intent, 'task');
    assert.equal(gravelCmd.target, 'gravel');

    // Question about ongoing mining is a status query, NOT a new gather task
    const workQuestion = engine.classify('SPIDIDY', 'Усатый, ты что, камни опять рубишь?');
    assert.equal(workQuestion.intent, 'read_query');
    assert.equal(workQuestion.queryType, 'status');
    assert.equal(workQuestion.cancelsTask, false);

    // Note request stores memory without cancelling task
    const noteReq = engine.classify('SPIDIDY', 'Усатый, запомни: сундук под дубом');
    assert.equal(noteReq.intent, 'note');
    assert.equal(noteReq.cancelsTask, false);
});

test('AntiRepeatFilter blocks identical reply loops like toxic parrot syndrome', () => {
    const filter = new AntiRepeatFilter(6);
    const first = filter.guard('Слышишь. Пиздуй, что хочешь.');
    const second = filter.guard('Слышишь. Пиздуй, что хочешь.', () => 'Я проверяю остров и инвентарь.');
    assert.equal(first, 'Слышишь. Пиздуй, что хочешь.');
    assert.equal(second, 'Я проверяю остров и инвентарь.');

    // Repeated factual answers with allowRepeat stay intact
    const inv1 = filter.guard('В руке: пусто. Всего в инвентаре: stone: 5.', null, { allowRepeat: true });
    const inv2 = filter.guard('В руке: пусто. Всего в инвентаре: stone: 5.', null, { allowRepeat: true });
    assert.equal(inv1, inv2);
});

test('ExperienceEngine ranks reliable faster methods higher and GoalEngine repairs damaged assets first', () => {
    const mem = new MemoryEngine(':memory:');
    try {
        const exp = new ExperienceEngine(mem.db);
        exp.recordOutcome('gather_wood', 'direct_chop', { ok: true, durationMs: 2000 });
        exp.recordOutcome('gather_wood', 'direct_chop', { ok: true, durationMs: 2200 });
        exp.recordOutcome('gather_wood', 'far_island', { ok: false, durationMs: 9000, reason: 'no_path' });
        const ranked = exp.rankMethods('gather_wood', ['far_island', 'direct_chop']);
        assert.equal(ranked[0].method, 'direct_chop');

        const assets = new AssetRegistry(mem.db);
        assets.registerAsset({ kind: 'house', name: 'Дом', dimension: 'overworld', x: 5, y: 64, z: 5, status: 'needs_repair' });
        const goalEngine = new GoalEngine({ assetRegistry: assets, experienceEngine: exp });
        const goal = goalEngine.selectAutonomousGoal({
            observedFacts: {
                dimension: 'overworld',
                waterState: { inWater: false },
                inventory: { counts: { stone_pickaxe: 1 } },
                time: { phase: 'день' },
            },
        }, { manualActive: false, activeTask: false, reflexActive: false });
        assert.equal(goal?.type, 'repair_shelter');

        const explanation = goalEngine.explainState({
            activeTask: { goal: 'Добыть 32 булыжника', status: 'running', step: 'gather_block(12/32)' },
        });
        assert.ok(explanation.includes('32') && explanation.includes('12/32'));
    } finally {
        mem.close();
    }
});

test('VoiceRadioManager encodes SVC CreateGroupPacket and interrupts in-flight speech and LLM requests immediately', async () => {
    const writes = [];
    let ttsAborted = false;
    const bot = {
        _client: { write: (pkt, data) => writes.push({ pkt, data }) },
        voicechat: { getGroups: () => [] },
    };
    const radio = new VoiceRadioManager(bot, { groupName: 'Художник-Радио', groupType: 0 });
    const ac = new AbortController();
    radio.registerLLMController(ac);
    radio.onInterruptSpeech(() => { ttsAborted = true; });

    const joinRes = await radio.ensureRadioChannel();
    assert.equal(joinRes.ok, true);
    assert.equal(joinRes.mode, 'created_group');
    assert.equal(writes[0].pkt, 'custom_payload');
    assert.equal(writes[0].data.channel, 'voicechat:create_group');

    const payload = encodeCreateGroupPayload({ name: 'Test', password: '123', type: 1 });
    assert.ok(Buffer.isBuffer(payload) && payload.length > 8);

    const stopRes = radio.interruptAllSpeech('SPIDIDY_stop');
    assert.equal(stopRes.aborted, 1);
    assert.equal(ac.signal.aborted, true);
    assert.equal(ttsAborted, true);
});
