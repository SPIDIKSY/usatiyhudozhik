export class ModelRouter {
    constructor(options = {}) {
        this.localRuntime = options.localRuntime || null;
        this.cloudHandler = options.cloudHandler || null;
        this.cloudEnabled = options.cloudEnabled === true && process.env.HUDOJNIK_CLOUD === '1';
        this.observability = options.observability || null;
        this.maxConcurrentPerScope = Number.isFinite(options.maxConcurrentPerScope) ? options.maxConcurrentPerScope : 4;
        this.controllers = new Map();
        this.metrics = { requests: 0, errors: 0, cancelled: 0, rejectedQueue: 0, cloudHits: 0, localHits: 0 };
    }

    beginScopedRequest(scope = 'chat', options = {}) {
        const key = String(scope || 'chat');
        if (options.singleFlight || key === 'plan') {
            this.cancelScope(key, 'superseded_by_new_request');
        }
        const set = this.controllers.get(key) || new Set();
        if (set.size >= this.maxConcurrentPerScope) {
            this.metrics.rejectedQueue++;
            const rejectedAc = new AbortController();
            rejectedAc.abort(Object.assign(new Error(`Очередь запросов для "${key}" переполнена.`), { code: 'queue_limit' }));
            return {
                signal: rejectedAc.signal,
                rejected: true,
                cancel: () => {},
                done: () => {},
            };
        }
        const ac = new AbortController();
        set.add(ac);
        this.controllers.set(key, set);
        return {
            signal: ac.signal,
            rejected: false,
            cancel: (reason = 'cancelled') => ac.abort(new Error(reason)),
            done: () => {
                this.controllers.get(key)?.delete(ac);
            },
        };
    }

    cancelScope(scope = 'plan', reason = 'cancelled') {
        const set = this.controllers.get(String(scope || 'plan'));
        if (!set) return 0;
        let count = 0;
        for (const ac of set) {
            if (!ac.signal.aborted) {
                ac.abort(new Error(reason));
                count++;
            }
        }
        set.clear();
        this.metrics.cancelled += count;
        return count;
    }

    routeDecision({ intent, needsCreativity = false, allowCloudFallback = true }) {
        if (intent === 'stop' || intent === 'identity' || intent === 'read_query' || intent === 'compound_control') {
            return { target: 'deterministic_code', useLLM: false };
        }
        if (this.cloudEnabled && this.cloudHandler && needsCreativity && allowCloudFallback) {
            return { target: 'cloud_with_local_fallback', useLLM: true };
        }
        return { target: 'local_ollama', useLLM: true };
    }

    async generate({ intent = 'chat', messages, options = {}, signal = null, needsCreativity = false }) {
        const decision = this.routeDecision({ intent, needsCreativity });
        if (!decision.useLLM) {
            return { ok: true, target: 'deterministic_code', text: '', skippedLLM: true };
        }
        if (signal?.aborted) {
            this.metrics.cancelled++;
            throw signal.reason || new Error('Request aborted');
        }
        this.metrics.requests++;

        if (decision.target === 'cloud_with_local_fallback') {
            try {
                const cloudRes = await this.cloudHandler({ messages, options, signal });
                if (signal?.aborted) {
                    this.metrics.cancelled++;
                    throw signal.reason || new Error('Request aborted');
                }
                if (cloudRes?.text) {
                    this.metrics.cloudHits++;
                    this.observability?.logEvent?.('router_result', { target: 'cloud', ok: true });
                    return { ok: true, target: 'cloud', text: cloudRes.text, metrics: cloudRes.metrics || null };
                }
            } catch (err) {
                if (signal?.aborted) {
                    this.metrics.cancelled++;
                    throw err;
                }
                this.observability?.logEvent?.('router_cloud_fallback', { reason: err?.message || String(err) });
            }
        }

        if (signal?.aborted) {
            this.metrics.cancelled++;
            throw signal.reason || new Error('Request aborted');
        }

        if (!this.localRuntime) {
            this.metrics.errors++;
            return { ok: false, target: 'none', text: '', reason: 'local_runtime_not_configured' };
        }

        const targetModel = options.model || (intent === 'plan' ? this.localRuntime.plannerModel : undefined);
        const chatArgs = targetModel ? { messages, model: targetModel, options, signal } : { messages, options, signal };
        try {
            const res = await this.localRuntime.chat(chatArgs);
            this.metrics.localHits++;
            return { ok: true, target: 'local_ollama', text: res.text, metrics: res.metrics };
        } catch (err) {
            if (signal?.aborted) this.metrics.cancelled++;
            else this.metrics.errors++;
            throw err;
        }
    }

    getStats() {
        return { ...this.metrics };
    }
}
