import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE_KEY_RE = /(?:^|[_-])(api[_-]?key|token|secret|password|authorization|bearer)$/i;
const MAX_BUFFER = 200;

export function redactSecrets(value) {
    if (value == null) return value;
    if (typeof value === 'string') {
        return value
            .replace(/tc_live_[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
            .replace(/sk-or-v1-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
            .replace(/AQ\.[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]')
            .replace(/gsk_[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]')
            .replace(/sk-[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]')
            .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[REDACTED_KEY]');
    }
    if (Array.isArray(value)) return value.map((item) => redactSecrets(item));
    if (typeof value === 'object') {
        const clean = {};
        for (const [k, v] of Object.entries(value)) {
            const isSecretValue = typeof v === 'string' && !/tokens$/i.test(k);
            clean[k] = (SENSITIVE_KEY_RE.test(k) && isSecretValue) ? '[REDACTED]' : redactSecrets(v);
        }
        return clean;
    }
    return value;
}

export class Observability {
    constructor(options = {}) {
        this.logPath = options.logPath || null;
        this.events = [];
        this.counters = {};
        if (this.logPath) {
            fs.mkdirSync(path.dirname(path.resolve(this.logPath)), { recursive: true });
        }
    }

    logEvent(eventType, payload = {}, now = Date.now()) {
        const record = {
            ts: new Date(now).toISOString(),
            type: String(eventType || 'event'),
            data: redactSecrets(payload),
        };
        this.counters[record.type] = (this.counters[record.type] || 0) + 1;
        this.events.push(record);
        if (this.events.length > MAX_BUFFER) {
            this.events.shift();
        }
        if (this.logPath) {
            try {
                fs.appendFileSync(this.logPath, `${JSON.stringify(record)}\n`, 'utf8');
            } catch {
                // Never crash bot logic on trace disk write failure
            }
        }
        return record;
    }

    getRecentEvents(limit = 25) {
        return this.events.slice(-limit);
    }

    getSummary() {
        return {
            counters: { ...this.counters },
            recentCount: this.events.length,
            logPath: this.logPath,
        };
    }
}
