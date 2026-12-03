import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContextCompiler, STATIC_SYSTEM_PREFIX, estimateTokens } from './context-compiler.js';
import { ModelRouter } from './model-router.js';
import { Observability, redactSecrets } from './observability.js';
import { createLlmRuntime } from './llm-runtime.js';
import { CloudModelBridge } from './cloud-bridge.js';
import { collectDiagnostics } from '../../../scripts/collect-diagnostics.mjs';

test('ContextCompiler preserves byte-identical static prefix and removes duplicate assistant spam', () => {
    const compiler = new ContextCompiler({ maxContextTokens: 8192 });
    const c1 = compiler.compile({
        mode: 'chat',
        sender: 'SPIDIDY',
        userText: 'Привет',
        worldSnapshot: { observedFacts: { position: { x: 1, y: 64, z: 2 }, health: 20, food: 20 } },
        recentTurns: [
            { role: 'assistant', content: 'Повтор' },
            { role: 'assistant', content: 'Повтор' },
        ],
    });
    const c2 = compiler.compile({
        mode: 'plan',
        sender: 'SPIDIDY',
        userText: 'Построй склад',
        worldSnapshot: { observedFacts: { position: { x: 99, y: 70, z: -30 }, health: 12, food: 10 } },
    });

    assert.equal(c1.messages[0].content, STATIC_SYSTEM_PREFIX);
    assert.equal(c2.messages[0].content, STATIC_SYSTEM_PREFIX);
    assert.equal(c1.stats.historyTurns, 1);
    assert.ok(c1.stats.withinBudget);
    assert.ok(estimateTokens(STATIC_SYSTEM_PREFIX) < 500);
});

test('ModelRouter skips LLM for deterministic intents and falls back to local Ollama when cloud fails', async () => {
    let localCalls = 0;
    const localRuntime = {
        chat: async () => {
            await Promise.resolve();
            localCalls++;
            return { text: 'Ответ локальной модели', metrics: { promptEvalMs: 25 } };
        },
    };
    const prevCloud = process.env.HUDOJNIK_CLOUD;
    process.env.HUDOJNIK_CLOUD = '1';
    try {
        const router = new ModelRouter({
            localRuntime,
            cloudEnabled: true,
            cloudHandler: () => { throw new Error('HTTP 403 Forbidden'); },
        });
        const det = await router.generate({ intent: 'read_query', messages: [] });
        assert.equal(det.skippedLLM, true);
        assert.equal(localCalls, 0);

        const fallback = await router.generate({ intent: 'chat', needsCreativity: true, messages: [{ role: 'user', content: 'Привет' }] });
        assert.equal(fallback.ok, true);
        assert.equal(fallback.target, 'local_ollama');
        assert.equal(localCalls, 1);
    } finally {
        process.env.HUDOJNIK_CLOUD = prevCloud;
    }
});

test('Observability writes JSONL without leaking keys and collectDiagnostics bundles redacted snapshot', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hudojnik-obs-'));
    try {
        const logPath = path.join(tmpRoot, 'bots', 'UsatyiHudojnik', 'logs', 'harness-events.jsonl');
        const obs = new Observability({ logPath });
        obs.logEvent('test_event', { prefixTokens: 412, apiKey: 'gsk_secret_1234567890abcdef', note: 'gsk_secret_1234567890abcdef' });
        const line = fs.readFileSync(logPath, 'utf8');
        assert.ok(!line.includes('gsk_secret'));
        assert.ok(line.includes('412'));
        assert.equal(redactSecrets({ token: 'abc', totalEstimatedTokens: 500 }).token, '[REDACTED]');
        assert.equal(redactSecrets({ token: 'abc', totalEstimatedTokens: 500 }).totalEstimatedTokens, 500);

        fs.writeFileSync(path.join(tmpRoot, 'keys.json'), JSON.stringify({ GROQ_API_KEY: 'gsk_real_key_do_not_leak' }));
        const { outPath, bundle } = collectDiagnostics(tmpRoot, 'UsatyiHudojnik');
        assert.ok(fs.existsSync(outPath));
        assert.equal(bundle.keysConfigured.GROQ_API_KEY, true);
        assert.ok(!fs.readFileSync(outPath, 'utf8').includes('gsk_real_key'));
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('createLlmRuntime creates OllamaRuntime and experimental LlamaCppRuntime interfaces', async () => {
    const o = createLlmRuntime({ backend: 'ollama' });
    const l = createLlmRuntime({ backend: 'llama_cpp' });
    assert.equal(o.getCapabilities().prefixCacheMode, 'automatic_static_prefix_kv');
    assert.equal(l.getCapabilities().experimental, true);
    assert.equal(l.getCapabilities().supportsSlots, true);

    const prevCloud = process.env.HUDOJNIK_CLOUD;
    process.env.HUDOJNIK_CLOUD = '0';
    try {
        const bridge = new CloudModelBridge();
        const res = await bridge.sendWithFallback({
            messages: [{ role: 'user', content: 'Привет' }],
            systemPrompt: 'test',
            localModel: { sendRequest: () => 'локальный ответ' },
        });
        assert.equal(res.target, 'local');
        assert.equal(res.text, 'локальный ответ');
    } finally {
        process.env.HUDOJNIK_CLOUD = prevCloud;
    }
});

test('ModelRouter scopes cancellation independently and aborted cloud request never triggers local fallback', async () => {
    let localCalled = 0;
    const localRuntime = {
        chat: async () => {
            await Promise.resolve();
            localCalled++;
            return { text: 'local' };
        },
    };
    const prevCloud = process.env.HUDOJNIK_CLOUD;
    process.env.HUDOJNIK_CLOUD = '1';
    try {
        const router = new ModelRouter({
            localRuntime,
            cloudEnabled: true,
            cloudHandler: async ({ signal }) => {
                await Promise.resolve();
                if (signal?.aborted) throw new Error('aborted');
                return { text: 'cloud' };
            },
        });
        const planReq = router.beginScopedRequest('plan');
        const chatReq = router.beginScopedRequest('chat');
        router.cancelScope('plan', 'stop');
        assert.equal(planReq.signal.aborted, true);
        assert.equal(chatReq.signal.aborted, false);

        await assert.rejects(
            () => router.generate({ intent: 'chat', needsCreativity: true, signal: planReq.signal, messages: [{ role: 'user', content: 'hi' }] })
        );
        assert.equal(localCalled, 0);
        chatReq.done();

        const bridge = new CloudModelBridge();
        const ac = new AbortController();
        ac.abort(new Error('user_stop'));
        await assert.rejects(
            () => bridge.sendWithFallback({
                messages: [{ role: 'user', content: 'hi' }],
                systemPrompt: 'sys',
                localModel: { sendRequest: () => { localCalled++; return 'bad'; } },
                signal: ac.signal,
            })
        );
        assert.equal(localCalled, 0);
    } finally {
        process.env.HUDOJNIK_CLOUD = prevCloud;
    }
});
