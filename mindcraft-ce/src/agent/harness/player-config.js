import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PLAYERS = [
    { username: 'SPIDIDY', role: 'owner', trust: 'full', allowTasks: true, allowControl: true, allowVoice: true },
    { username: 'PiDiDi', role: 'dog_companion', trust: 'playful', allowTasks: false, allowControl: false, allowVoice: false },
];

let cachedConfig = null;

export function loadPlayerConfig(configPath = process.env.HUDOJNIK_PLAYERS_CONFIG || path.resolve('bots', 'players.json')) {
    const entries = [...DEFAULT_PLAYERS];
    const envOwner = String(process.env.HUDOJNIK_OWNER || '').trim();
    if (envOwner && !entries.some((p) => p.username.toLowerCase() === envOwner.toLowerCase())) {
        entries.unshift({ username: envOwner, role: 'owner', trust: 'full', allowTasks: true, allowControl: true, allowVoice: true });
    }
    try {
        if (configPath && fs.existsSync(configPath)) {
            const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            const list = Array.isArray(raw?.players) ? raw.players : (Array.isArray(raw) ? raw : []);
            for (const item of list) {
                if (!item?.username) continue;
                const idx = entries.findIndex((p) => p.username.toLowerCase() === String(item.username).trim().toLowerCase());
                const normalized = {
                    username: String(item.username).trim(),
                    role: String(item.role || 'guest'),
                    trust: String(item.trust || 'limited'),
                    allowTasks: Boolean(item.allowTasks),
                    allowControl: Boolean(item.allowControl),
                    allowVoice: Boolean(item.allowVoice ?? item.allowControl),
                };
                if (idx >= 0) entries[idx] = normalized;
                else entries.push(normalized);
            }
        }
    } catch (err) {
        console.warn('[PlayerConfig] Failed to load custom players config:', err?.message || err);
    }
    const byLower = new Map(entries.map((p) => [p.username.toLowerCase(), p]));
    const owners = entries.filter((p) => p.role === 'owner').map((p) => p.username);
    return { entries, byLower, primaryOwner: owners[0] || 'SPIDIDY', owners };
}

export function getPlayerConfig(reload = false) {
    if (!cachedConfig || reload) {
        cachedConfig = loadPlayerConfig();
    }
    return cachedConfig;
}

export function getPrimaryOwner() {
    return getPlayerConfig().primaryOwner;
}

export function isOwnerUsername(username) {
    const clean = String(username || '').trim().toLowerCase();
    if (!clean) return false;
    return getPlayerConfig().byLower.get(clean)?.role === 'owner';
}

export function resolvePlayerIdentity(sender) {
    const clean = String(sender || '').trim();
    const profile = getPlayerConfig().byLower.get(clean.toLowerCase());
    if (profile) return { ...profile };
    return { username: clean || 'unknown', role: 'guest', trust: 'limited', allowTasks: false, allowControl: false, allowVoice: false };
}

export function getAllowedVoiceSpeakers() {
    return new Set(getPlayerConfig().entries.filter((p) => p.allowVoice).map((p) => p.username));
}
