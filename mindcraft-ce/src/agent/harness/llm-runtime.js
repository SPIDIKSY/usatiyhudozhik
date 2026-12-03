export class LlmRuntime {
    constructor(name) {
        this.name = name;
    }

    async chat() {
        await Promise.resolve();
        throw new Error(`${this.name}: chat() not implemented`);
    }

    async embed() {
        await Promise.resolve();
        throw new Error(`${this.name}: embed() not implemented`);
    }

    getCapabilities() {
        return { prefixCacheMode: 'unknown', supportsTokenize: false, supportsSlots: false };
    }
}

export class OllamaRuntime extends LlmRuntime {
    constructor(options = {}) {
        super('ollama');
        this.baseUrl = (options.baseUrl || process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
        this.model = options.model || 'hudojnik-instruct';
        this.plannerModel = options.plannerModel || process.env.HUDOJNIK_PLANNER_MODEL || 'qwen3-coder:30b';
        this.embedModel = options.embedModel || 'embeddinggemma';
        this.fetchFn = options.fetchFn || globalThis.fetch;
        this.observability = options.observability || null;
    }

    getCapabilities() {
        return {
            backend: 'ollama',
            prefixCacheMode: 'automatic_static_prefix_kv',
            supportsTokenize: false,
            supportsSlots: false,
            keepAlive: '30m',
        };
    }

    async chat({ messages, model = this.model, options = {}, signal = null }) {
        const startedAt = Date.now();
        const isPlanner = Boolean(this.plannerModel && model === this.plannerModel);
        const timeoutMs = options.timeoutMs ?? (isPlanner ? 65000 : 25000);
        const reqSignal = timeoutMs > 0
            ? (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs))
            : signal;
        const res = await this.fetchFn(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: reqSignal,
            body: JSON.stringify({
                model,
                messages,
                stream: false,
                think: options.think ?? false,
                keep_alive: options.keepAlive || (isPlanner ? '5m' : '30m'),
                options: {
                    num_ctx: options.numCtx || 8192,
                    num_predict: options.numPredict || 384,
                    temperature: options.temperature ?? 0.65,
                },
            }),
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`Ollama /api/chat HTTP ${res.status}: ${errText.slice(0, 200)}`);
        }
        const data = await res.json();
        const metrics = {
            backend: 'ollama',
            model,
            wallMs: Date.now() - startedAt,
            promptEvalCount: data.prompt_eval_count ?? null,
            promptEvalMs: data.prompt_eval_duration ? Math.round(data.prompt_eval_duration / 1e6) : null,
            evalCount: data.eval_count ?? null,
            evalMs: data.eval_duration ? Math.round(data.eval_duration / 1e6) : null,
            loadMs: data.load_duration ? Math.round(data.load_duration / 1e6) : null,
            totalMs: data.total_duration ? Math.round(data.total_duration / 1e6) : null,
        };
        this.observability?.logEvent?.('llm_metrics', metrics);
        return {
            text: data?.message?.content || '',
            metrics,
        };
    }

    plan({ messages, options = {}, signal = null }) {
        return this.chat({
            messages,
            model: options.model || this.plannerModel,
            options: {
                keepAlive: '5m',
                numCtx: 4096,
                numPredict: 320,
                temperature: 0.25,
                timeoutMs: 65000,
                ...options,
            },
            signal,
        });
    }

    async embed(input, model = this.embedModel, signal = null) {
        const timeoutMs = 12000;
        const reqSignal = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs);
        const res = await this.fetchFn(`${this.baseUrl}/api/embed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: reqSignal,
            body: JSON.stringify({ model, input, keep_alive: '30m' }),
        });
        if (!res.ok) {
            throw new Error(`Ollama /api/embed HTTP ${res.status}`);
        }
        const data = await res.json();
        if (Array.isArray(data?.embeddings?.[0])) return data.embeddings[0];
        if (Array.isArray(data?.embedding)) return data.embedding;
        return null;
    }
}

/**
 * Experimental direct llama-server runtime interface supporting explicit cache_prompt,
 * /tokenize and /slots introspection when llama-server is launched directly.
 */
export class LlamaCppRuntime extends LlmRuntime {
    constructor(options = {}) {
        super('llama_cpp_experimental');
        this.baseUrl = (options.baseUrl || 'http://127.0.0.1:8080').replace(/\/$/, '');
        this.model = options.model || 'hudojnik-instruct';
        this.fetchFn = options.fetchFn || globalThis.fetch;
        this.observability = options.observability || null;
    }

    getCapabilities() {
        return {
            backend: 'llama_cpp',
            experimental: true,
            prefixCacheMode: 'explicit_cache_prompt_slots',
            supportsTokenize: true,
            supportsSlots: true,
        };
    }

    async chat({ messages, options = {}, signal = null }) {
        const startedAt = Date.now();
        const res = await this.fetchFn(`${this.baseUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
                model: this.model,
                messages,
                temperature: options.temperature ?? 0.65,
                max_tokens: options.numPredict || 384,
                cache_prompt: true,
                slot_id: options.slotId ?? 0,
            }),
        });
        if (!res.ok) {
            throw new Error(`llama-server HTTP ${res.status}`);
        }
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content || '';
        const timings = data?.timings || {};
        const metrics = {
            backend: 'llama_cpp',
            wallMs: Date.now() - startedAt,
            promptEvalCount: timings.prompt_n ?? data?.usage?.prompt_tokens ?? null,
            promptEvalMs: timings.prompt_ms ?? null,
            cacheN: timings.cache_n ?? null,
            evalCount: timings.predicted_n ?? data?.usage?.completion_tokens ?? null,
            evalMs: timings.predicted_ms ?? null,
        };
        this.observability?.logEvent?.('llm_metrics', metrics);
        return { text, metrics };
    }

    async tokenize(content) {
        const res = await this.fetchFn(`${this.baseUrl}/tokenize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: String(content || '') }),
        });
        if (!res.ok) return null;
        return res.json();
    }

    async getSlots() {
        const res = await this.fetchFn(`${this.baseUrl}/slots`);
        if (!res.ok) return null;
        return res.json();
    }
}

export function createLlmRuntime(config = {}) {
    if (config.backend === 'llama_cpp') return new LlamaCppRuntime(config);
    return new OllamaRuntime(config);
}
