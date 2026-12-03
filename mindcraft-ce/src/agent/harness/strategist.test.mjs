import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlanQueue } from './policy.js';
import { OllamaRuntime } from './llm-runtime.js';
import { ModelRouter } from './model-router.js';
import { IslandHarness } from './controller.js';

test('validatePlanQueue accepts fenced JSON, deduplicates and filters unknown tasks', () => {
    const raw = '```json\n{"goal":"Подготовиться к ночи","steps":["wood","fake_nether_portal","shelter","wood","place_torch"]}\n```';
    const plan = validatePlanQueue(raw, ['wood', 'shelter', 'place_torch', 'mine_stone']);
    assert.deepEqual(plan, {
        goal: 'Подготовиться к ночи',
        steps: ['wood', 'shelter', 'place_torch'],
    });
    assert.equal(validatePlanQueue('{"goal":"Пусто","steps":["invalid"]}', ['wood', 'shelter']), null);
});

test('OllamaRuntime separates fast chat model and qwen3-coder:30b planner', async () => {
    const calls = [];
    const runtime = new OllamaRuntime({
        fetchFn: (_url, init) => {
            const payload = JSON.parse(init.body);
            calls.push(payload);
            return Promise.resolve({
                ok: true,
                json: () => Promise.resolve({ message: { content: '{"goal":"База","steps":["shelter","place_torch"]}' } }),
            });
        },
    });

    await runtime.chat({ messages: [{ role: 'user', content: 'Привет' }] });
    await runtime.plan({ messages: [{ role: 'user', content: 'План' }] });

    assert.equal(calls[0].model, 'hudojnik-instruct');
    assert.equal(calls[0].keep_alive, '30m');
    assert.equal(calls[1].model, 'qwen3-coder:30b');
    assert.equal(calls[1].keep_alive, '5m');
    assert.equal(calls[1].think, false);
});

test('ModelRouter sends intent=plan to local plannerModel', async () => {
    const seenModels = [];
    const router = new ModelRouter({
        localRuntime: {
            plannerModel: 'qwen3-coder:30b',
            chat: ({ model }) => {
                seenModels.push(model || 'default-chat');
                return Promise.resolve({ text: 'ok', metrics: {} });
            },
        },
    });

    await router.generate({ intent: 'chat', messages: [{ role: 'user', content: 'Чат' }] });
    await router.generate({ intent: 'plan', messages: [{ role: 'user', content: 'Долгий план' }] });

    assert.deepEqual(seenModels, ['default-chat', 'qwen3-coder:30b']);
});

test('IslandHarness.choose plans a multi-step queue and pops sequentially', async () => {
    let planCalls = 0;
    const mockController = {
        agent: { hudPhase: '' },
        bot: {
            health: 20,
            food: 20,
            time: { timeOfDay: 12000 },
            inventory: { items: () => [{ name: 'birch_log', count: 6 }] },
        },
        state: { house: null, last: '' },
        planQueue: [],
        planGoal: '',
        lastPlannerAt: 0,
        runtime: {
            llmRuntime: {
                plannerModel: 'qwen3-coder:30b',
                chat: () => Promise.resolve({ text: '' }),
                plan: () => {
                    planCalls++;
                    return Promise.resolve({
                        text: '{"goal":"Поставить дом и факел","steps":["shelter","place_torch","mine_stone"]}',
                        metrics: { model: 'qwen3-coder:30b', wallMs: 9100 },
                    });
                },
            },
        },
    };

    const candidates = ['wood', 'shelter', 'place_torch', 'mine_stone', 'explore'];
    const first = await IslandHarness.prototype.choose.call(mockController, candidates);
    const second = await IslandHarness.prototype.choose.call(mockController, candidates);
    const third = await IslandHarness.prototype.choose.call(mockController, candidates);
    const urgent = await IslandHarness.prototype.choose.call(mockController, ['eat', ...candidates]);

    assert.equal(planCalls, 1);
    assert.equal(first, 'shelter');
    assert.equal(second, 'place_torch');
    assert.equal(third, 'mine_stone');
    assert.equal(urgent, 'eat');
});
