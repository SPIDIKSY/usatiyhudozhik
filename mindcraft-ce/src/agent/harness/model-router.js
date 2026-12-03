export class ModelRouter {
    constructor(options = {}) {
        this.localRuntime = options.localRuntime || null;
        this.cloudHandler = options.cloudHandler || null;
        this.cloudEnabled = options.cloudEnabled === true && process.env.HUDOJNIK_CLOUD === '1';
        this.observability = options.observability || null;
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

        if (decision.target === 'cloud_with_local_fallback') {
            try {
                const cloudRes = await this.cloudHandler({ messages, options, signal });
                if (cloudRes?.text) {
                    this.observability?.logEvent?.('router_result', { target: 'cloud', ok: true });
                    return { ok: true, target: 'cloud', text: cloudRes.text, metrics: cloudRes.metrics || null };
                }
            } catch (err) {
                this.observability?.logEvent?.('router_cloud_fallback', { reason: err?.message || String(err) });
            }
        }

        if (!this.localRuntime) {
            return { ok: false, target: 'none', text: '', reason: 'local_runtime_not_configured' };
        }

        const targetModel = options.model || (intent === 'plan' ? this.localRuntime.plannerModel : undefined);
        const chatArgs = targetModel ? { messages, model: targetModel, options, signal } : { messages, options, signal };
        const res = await this.localRuntime.chat(chatArgs);
        return { ok: true, target: 'local_ollama', text: res.text, metrics: res.metrics };
    }
}
