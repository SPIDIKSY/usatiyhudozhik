import fs from 'node:fs';
import { selectAPI, createModel } from '../../models/_model_map.js';
import { hasKey } from '../../utils/keys.js';

const STANDARD_CANDIDATES = [
    { envKey: 'DEEPSEEK_API_KEY', api: 'deepseek', defaultModel: 'deepseek/deepseek-chat' },
    { envKey: 'OPENAI_API_KEY', api: 'openai', defaultModel: 'openai/gpt-4o-mini' },
    { envKey: 'ANTHROPIC_API_KEY', api: 'anthropic', defaultModel: 'anthropic/claude-sonnet-4-6' },
    { envKey: 'GROQCLOUD_API_KEY', api: 'groq', defaultModel: 'groq/llama-3.3-70b-versatile' },
];

function readKeysJson() {
    try {
        if (fs.existsSync('./keys.json')) {
            return JSON.parse(fs.readFileSync('./keys.json', 'utf8'));
        }
    } catch {
        // Fallback to env only
    }
    return {};
}

function normalizeMessages(messages, systemPrompt) {
    const out = [];
    if (systemPrompt && String(systemPrompt).trim()) {
        out.push({ role: 'system', content: String(systemPrompt) });
    }
    for (const m of messages || []) {
        if (!m || !m.content) continue;
        const role = m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user');
        out.push({ role, content: String(m.content) });
    }
    return out;
}

export class CloudModelBridge {
    constructor(options = {}) {
        this.preferredModel = options.preferredModel || process.env.HUDOJNIK_CLOUD_MODEL || null;
        this.observability = options.observability || null;
        this.fetchFn = options.fetchFn || globalThis.fetch;
        this.cooldowns = new Map();
        this._modelCache = new Map();
        this._lastError = null;
        this._lastProvider = null;
    }

    _inCooldown(slotId) {
        return Date.now() < (this.cooldowns.get(slotId) || 0);
    }

    _setCooldown(slotId, ms, errorText) {
        this.cooldowns.set(slotId, Date.now() + ms);
        this._lastError = errorText;
    }

    _loadConfig() {
        const fileKeys = readKeysJson();
        const tookenKey = process.env.TOOKEN_API_KEY || fileKeys.TOOKEN_API_KEY || '';
        const tookenBase = (process.env.TOOKEN_BASE_URL || fileKeys.TOOKEN_BASE_URL || 'https://tooken.club/v1').replace(/\/$/, '');
        const openRouterKey = process.env.OPENROUTER_API_KEY || fileKeys.OPENROUTER_API_KEY || '';
        const geminiKeys = Array.isArray(fileKeys.GEMINI_API_KEYS) ? fileKeys.GEMINI_API_KEYS.filter(Boolean) : [];
        const singleGemini = process.env.GEMINI_API_KEY || fileKeys.GEMINI_API_KEY || '';
        if (singleGemini && !geminiKeys.includes(singleGemini)) geminiKeys.unshift(singleGemini);
        return { tookenKey, tookenBase, openRouterKey, geminiKeys };
    }

    isEnabled() {
        if (process.env.HUDOJNIK_CLOUD === '0') return false;
        const cfg = this._loadConfig();
        if (cfg.tookenKey || cfg.openRouterKey || cfg.geminiKeys.length > 0) return true;
        return STANDARD_CANDIDATES.some((c) => Boolean(hasKey(c.envKey)));
    }

    async _callOpenAICompatible({ slotId, url, apiKey, model, messages, systemPrompt, signal, maxTokens = 280, temperature = 0.55 }) {
        if (this._inCooldown(slotId)) return null;
        const res = await this.fetchFn(`${url}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            signal: signal || AbortSignal.timeout(15000),
            body: JSON.stringify({
                model,
                messages: normalizeMessages(messages, systemPrompt),
                max_tokens: maxTokens,
                temperature,
            }),
        });
        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            const hard = [400, 401, 402, 403].includes(res.status);
            this._setCooldown(slotId, hard ? 300000 : 45000, `HTTP ${res.status}: ${errBody.slice(0, 100)}`);
            this.observability?.logEvent?.('llm_route', { target: 'cloud_error', provider: slotId, status: res.status });
            return null;
        }
        const data = await res.json();
        const rawText = data?.choices?.[0]?.message?.content;
        const text = typeof rawText === 'string' ? rawText.trim() : '';
        if (!text) {
            this._setCooldown(slotId, 30000, 'Empty content response');
            return null;
        }
        this._lastProvider = slotId;
        this.observability?.logEvent?.('llm_route', { target: 'cloud', provider: slotId, ok: true });
        return { text, target: 'cloud', provider: slotId };
    }

    async _callGeminiKey(apiKey, idx, { messages, systemPrompt, signal }) {
        const slotId = `gemini:key_${idx}`;
        if (this._inCooldown(slotId)) return null;
        const contents = (messages || [])
            .filter((m) => m && m.content)
            .map((m) => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: String(m.content) }],
            }));
        if (contents.length === 0) return null;
        const body = { contents };
        if (systemPrompt) {
            body.systemInstruction = { parts: [{ text: String(systemPrompt) }] };
        }
        const res = await this.fetchFn(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: signal || AbortSignal.timeout(15000),
                body: JSON.stringify(body),
            }
        );
        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            const hard = [400, 401, 402, 403, 404].includes(res.status);
            this._setCooldown(slotId, hard ? 600000 : 60000, `HTTP ${res.status}: ${errBody.slice(0, 100)}`);
            this.observability?.logEvent?.('llm_route', { target: 'cloud_error', provider: slotId, status: res.status });
            return null;
        }
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
        if (!text) return null;
        this._lastProvider = slotId;
        this.observability?.logEvent?.('llm_route', { target: 'cloud', provider: slotId, ok: true });
        return { text, target: 'cloud', provider: slotId };
    }

    async _tryStandardProviders({ messages, systemPrompt, stopSeq, signal }) {
        for (const cand of STANDARD_CANDIDATES) {
            const slotId = `std:${cand.defaultModel}`;
            if (!hasKey(cand.envKey) || this._inCooldown(slotId)) continue;
            try {
                let model = this._modelCache.get(slotId);
                if (!model) {
                    model = createModel(selectAPI({ model: cand.defaultModel }));
                    this._modelCache.set(slotId, model);
                }
                const text = await model.sendRequest(messages, systemPrompt, stopSeq, signal);
                if (text && String(text).trim()) {
                    this._lastProvider = slotId;
                    this.observability?.logEvent?.('llm_route', { target: 'cloud', provider: slotId, ok: true });
                    return { text: String(text).trim(), target: 'cloud', provider: slotId };
                }
            } catch (err) {
                if (signal?.aborted) throw err;
                const msg = String(err?.message || err);
                const hard = /\b(401|402|403)\b/.test(msg);
                this._setCooldown(slotId, hard ? 300000 : 45000, msg.slice(0, 120));
            }
        }
        return null;
    }

    async sendWithFallback({ messages, systemPrompt, localModel, signal = null, stopSeq = null }) {
        if (signal?.aborted) {
            throw signal.reason || new Error('Request aborted');
        }
        if (process.env.HUDOJNIK_CLOUD !== '0') {
            const cfg = this._loadConfig();

            // 1. Tooken Club (primary fast low-cost models: deepseek-v4.1-flash-1017 0.35x -> qwen3.8-flash 0.25x)
            if (cfg.tookenKey) {
                const tookenModels = this.preferredModel
                    ? [this.preferredModel, 'deepseek-v4.1-flash-1017', 'qwen3.8-flash']
                    : ['deepseek-v4.1-flash-1017', 'qwen3.8-flash'];
                for (const model of [...new Set(tookenModels)]) {
                    try {
                        const hit = await this._callOpenAICompatible({
                            slotId: `tooken:${model}`,
                            url: cfg.tookenBase,
                            apiKey: cfg.tookenKey,
                            model,
                            messages,
                            systemPrompt,
                            signal,
                        });
                        if (hit) return hit;
                    } catch (err) {
                        if (signal?.aborted) throw err;
                        this._setCooldown(`tooken:${model}`, 30000, String(err?.message || err));
                    }
                }
            }

            // 2. OpenRouter free fallback
            if (cfg.openRouterKey) {
                for (const model of ['google/gemma-4-26b-a4b-it:free', 'openrouter/free']) {
                    try {
                        const hit = await this._callOpenAICompatible({
                            slotId: `openrouter:${model}`,
                            url: 'https://openrouter.ai/api/v1',
                            apiKey: cfg.openRouterKey,
                            model,
                            messages,
                            systemPrompt,
                            signal,
                            maxTokens: 320,
                        });
                        if (hit) return hit;
                    } catch (err) {
                        if (signal?.aborted) throw err;
                        this._setCooldown(`openrouter:${model}`, 45000, String(err?.message || err));
                    }
                }
            }

            // 3. Google Gemini multi-key auto-rotation (works automatically if VPN/region enabled)
            for (let i = 0; i < cfg.geminiKeys.length; i++) {
                try {
                    const hit = await this._callGeminiKey(cfg.geminiKeys[i], i, { messages, systemPrompt, signal });
                    if (hit) return hit;
                } catch (err) {
                    if (signal?.aborted) throw err;
                    this._setCooldown(`gemini:key_${i}`, 60000, String(err?.message || err));
                }
            }

            // 4. Standard Mindcraft cloud providers if configured
            const stdHit = await this._tryStandardProviders({ messages, systemPrompt, stopSeq, signal });
            if (stdHit) return stdHit;
        }

        // 5. Local Ollama fallback (NEVER run fallback if caller already cancelled the request!)
        if (signal?.aborted) {
            throw signal.reason || new Error('Request aborted');
        }
        if (!localModel || typeof localModel.sendRequest !== 'function') {
            throw new Error(this._lastError || 'No active LLM model available');
        }
        const text = await localModel.sendRequest(messages, systemPrompt, stopSeq, signal);
        this._lastProvider = 'local:ollama';
        this.observability?.logEvent?.('llm_route', { target: 'local_fallback', ok: true });
        return { text, target: 'local', provider: 'ollama' };
    }

    getStatus() {
        return {
            enabled: this.isEnabled(),
            lastProvider: this._lastProvider,
            lastError: this._lastError,
        };
    }
}
