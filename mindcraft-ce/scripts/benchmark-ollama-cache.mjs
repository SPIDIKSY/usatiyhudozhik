import { OllamaRuntime } from '../src/agent/harness/llm-runtime.js';
import { ContextCompiler } from '../src/agent/harness/context-compiler.js';

async function runBenchmark() {
    const runtime = new OllamaRuntime({ model: process.env.HUDOJNIK_MODEL || 'hudojnik-instruct' });
    const compiler = new ContextCompiler();

    console.log(`Benchmarking Ollama runtime (${runtime.model}) at ${runtime.baseUrl}...`);
    // Warm up model weights so load_duration doesn't distort first-turn prompt eval comparison
    await runtime.chat({
        messages: [{ role: 'user', content: 'Скажи: готов.' }],
        options: { numPredict: 8, temperature: 0.1 },
    });

    const states = [
        { pos: '(-120, 65, -240)', hp: 20, stone: 4 },
        { pos: '(-118, 65, -242)', hp: 19, stone: 12 },
        { pos: '(-115, 66, -245)', hp: 18, stone: 24 },
    ];

    console.log('\n--- 1. Naive prompt (dynamic state mixed inside system prompt) ---');
    const naiveResults = [];
    for (let i = 0; i < states.length; i++) {
        const s = states[i];
        const naiveMessages = [
            {
                role: 'system',
                content: `[t=${Date.now()}-${i}] Позиция ${s.pos}, HP ${s.hp}, камня ${s.stone}.\n${compiler.staticPrefix}`,
            },
            { role: 'user', content: `SPIDIDY: Сколько у тебя камня и что рядом? (шаг ${i + 1})` },
        ];
        const res = await runtime.chat({ messages: naiveMessages, options: { numPredict: 40, temperature: 0.2 } });
        naiveResults.push(res.metrics);
        console.log(`Turn ${i + 1}: promptEvalCount=${res.metrics.promptEvalCount}, promptEvalMs=${res.metrics.promptEvalMs}, evalMs=${res.metrics.evalMs}, wallMs=${res.metrics.wallMs}`);
    }

    console.log('\n--- 2. ContextCompiler static prefix + dynamic trailing state (KV cache friendly) ---');
    const cachedResults = [];
    for (let i = 0; i < states.length; i++) {
        const s = states[i];
        const { messages } = compiler.compile({
            mode: 'chat',
            sender: 'SPIDIDY',
            userText: `Сколько у тебя камня и что рядом? (шаг ${i + 1})`,
            worldSnapshot: {
                observedFacts: {
                    position: { x: -120 + i * 2, y: 65, z: -240 - i * 2 },
                    health: s.hp,
                    food: 18,
                    inventory: { counts: { stone: s.stone } },
                },
            },
        });
        const res = await runtime.chat({ messages, options: { numPredict: 40, temperature: 0.2 } });
        cachedResults.push(res.metrics);
        console.log(`Turn ${i + 1}: promptEvalCount=${res.metrics.promptEvalCount}, promptEvalMs=${res.metrics.promptEvalMs}, evalMs=${res.metrics.evalMs}, wallMs=${res.metrics.wallMs}`);
    }

    const avg = (arr, k) => Math.round(arr.reduce((sum, x) => sum + (x[k] || 0), 0) / Math.max(1, arr.length));
    console.log('\n--- Summary ---');
    console.log(`Naive warm turns (2-3) avg promptEvalMs: ${avg(naiveResults.slice(1), 'promptEvalMs')} ms, avg promptEvalCount: ${avg(naiveResults.slice(1), 'promptEvalCount')}`);
    console.log(`Cached prefix warm turns (2-3) avg promptEvalMs: ${avg(cachedResults.slice(1), 'promptEvalMs')} ms, avg promptEvalCount: ${avg(cachedResults.slice(1), 'promptEvalCount')}`);
}

runBenchmark().catch((err) => {
    console.error('Benchmark failed:', err?.message || err);
    process.exit(1);
});
