import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { isAuthorizedControlRequest } from '../../mindcraft/security.js';
import { getPrimaryOwner } from './player-config.js';

const ACTION_MAP = {
    stop: 'стоп',
    approach: 'подойди ко мне',
    follow: 'иди за мной',
    island_resume: 'выживай самостоятельно',
    island_pause: '!islandpause',
    island_clear: 'отвяжи остров',
    island_here: 'перенеси базу сюда',
};

const VALID_AGENT_NAME_RE = /^[A-Za-z0-9_]{1,16}$/;

function isLoopback(req) {
    const addr = String(req.socket?.remoteAddress || req.ip || '');
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readJsonSafe(filePath) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        }
    } catch {
        // Ignore partial/missing files
    }
    return null;
}

export function resolveSafeBotDir(agentName, botsRoot = path.resolve('bots')) {
    const clean = String(agentName || '').trim();
    if (!VALID_AGENT_NAME_RE.test(clean)) return null;
    const rootResolved = path.resolve(botsRoot);
    const candidate = path.resolve(rootResolved, clean);
    if (!candidate.startsWith(rootResolved + path.sep)) return null;
    return { agentName: clean, botDir: candidate };
}

export function mountHudojnikControlApi(app, agentConnections, options = {}) {
    const { hostPublic = false, controlToken = null, botsRoot = path.resolve('bots') } = options;

    const requireLocalOrToken = (req, res, next) => {
        if (!hostPublic && isLoopback(req)) {
            next();
            return;
        }
        const bearer = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
        if (controlToken && isAuthorizedControlRequest(bearer, controlToken)) {
            next();
            return;
        }
        res.status(403).json({ ok: false, error: 'Localhost or control token required' });
    };

    app.use('/api/hudojnik', requireLocalOrToken, express.json({ limit: '16kb' }));

    app.get('/api/hudojnik/status', (req, res) => {
        const rawAgent = req.query?.agent === undefined ? 'UsatyiHudojnik' : String(req.query.agent);
        const resolved = resolveSafeBotDir(rawAgent, botsRoot);
        if (!resolved) {
            res.status(400).json({ ok: false, error: 'Invalid agent name' });
            return;
        }
        const { agentName, botDir } = resolved;
        const registered = Object.hasOwn(agentConnections || {}, agentName);
        if (!registered && Object.keys(agentConnections || {}).length > 0 && agentName !== 'UsatyiHudojnik') {
            res.status(404).json({ ok: false, error: 'Unknown agent' });
            return;
        }

        const conn = registered ? agentConnections[agentName] : null;
        const status = readJsonSafe(path.join(botDir, 'harness-status.json'));
        const island = readJsonSafe(path.join(botDir, 'island-state.json'));

        res.json({
            ok: true,
            agent: agentName,
            registered,
            inGame: Boolean(conn?.in_game),
            connected: Boolean(conn?.socket),
            status,
            homeZone: island?.region || null,
            autonomousEnabled: Boolean(island?.enabled),
            house: island?.house || null,
        });
    });

    app.post('/api/hudojnik/action', (req, res) => {
        const rawAgent = req.body?.agent === undefined ? 'UsatyiHudojnik' : String(req.body.agent);
        const resolved = resolveSafeBotDir(rawAgent, botsRoot);
        if (!resolved) {
            res.status(400).json({ ok: false, error: 'Invalid agent name' });
            return;
        }
        const { agentName } = resolved;

        if (typeof req.body?.action !== 'string' || !req.body.action.trim()) {
            res.status(400).json({ ok: false, error: 'Invalid action parameter' });
            return;
        }
        const action = req.body.action.trim();
        if (action !== 'message' && !Object.hasOwn(ACTION_MAP, action)) {
            res.status(400).json({ ok: false, error: `Unsupported action: ${action}` });
            return;
        }

        if (req.body?.message !== undefined && typeof req.body.message !== 'string') {
            res.status(400).json({ ok: false, error: 'Message must be a string' });
            return;
        }
        const rawMsg = typeof req.body?.message === 'string'
            ? req.body.message.replace(/[\r\n\0]/g, ' ').trim().slice(0, 400)
            : '';
        const text = action === 'message' ? rawMsg : ACTION_MAP[action];
        if (!text) {
            res.status(400).json({ ok: false, error: 'Specify message text' });
            return;
        }

        const conn = Object.hasOwn(agentConnections || {}, agentName) ? agentConnections[agentName] : null;
        if (!conn?.socket) {
            res.status(503).json({ ok: false, error: `Agent ${agentName} is not connected` });
            return;
        }

        // Never trust client-supplied sender/from fields; always emit as configured owner.
        conn.socket.emit('send-message', { from: getPrimaryOwner(), message: text });
        res.json({ ok: true, state: 'accepted', agent: agentName, dispatched: text });
    });
}
