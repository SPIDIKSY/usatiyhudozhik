import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { isAuthorizedControlRequest } from '../../mindcraft/security.js';

const ACTION_MAP = {
    stop: 'стоп',
    approach: 'подойди ко мне',
    follow: 'иди за мной',
    island_resume: 'выживай самостоятельно',
    island_pause: '!islandpause',
    island_clear: 'отвяжи остров',
    island_here: 'перенеси базу сюда',
};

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

export function mountHudojnikControlApi(app, agentConnections, options = {}) {
    const { hostPublic = false, controlToken = null } = options;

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
        const agentName = String(req.query?.agent || 'UsatyiHudojnik');
        const conn = agentConnections?.[agentName] || null;
        const botDir = path.resolve('bots', agentName);
        const status = readJsonSafe(path.join(botDir, 'harness-status.json'));
        const island = readJsonSafe(path.join(botDir, 'island-state.json'));

        res.json({
            ok: true,
            agent: agentName,
            inGame: Boolean(conn?.in_game),
            connected: Boolean(conn?.socket),
            status,
            homeZone: island?.region || null,
            autonomousEnabled: Boolean(island?.enabled),
            house: island?.house || null,
        });
    });

    app.post('/api/hudojnik/action', (req, res) => {
        const agentName = String(req.body?.agent || 'UsatyiHudojnik');
        const action = String(req.body?.action || '').trim();
        const rawMsg = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
        const text = action === 'message' ? rawMsg : (ACTION_MAP[action] || rawMsg);

        if (!text) {
            res.status(400).json({ ok: false, error: 'Specify action or message' });
            return;
        }

        const conn = agentConnections?.[agentName];
        if (!conn?.socket) {
            res.status(503).json({ ok: false, error: `Agent ${agentName} is not connected` });
            return;
        }

        conn.socket.emit('send-message', { from: 'SPIDIDY', message: text });
        res.json({ ok: true, agent: agentName, dispatched: text });
    });
}
