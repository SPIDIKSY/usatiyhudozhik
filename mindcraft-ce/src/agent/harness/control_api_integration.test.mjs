import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { mountHudojnikControlApi, resolveSafeBotDir } from './control-api.js';

function requestJson(server, method, reqPath, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const addr = server.address();
        const req = http.request({
            hostname: '127.0.0.1',
            port: addr.port,
            path: reqPath,
            method,
            headers: {
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...headers,
            },
        }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, json: JSON.parse(data) });
                } catch {
                    resolve({ status: res.statusCode, raw: data });
                }
            });
        });
        req.on('error', reject);
        if (body) req.write(JSON.stringify(body));
        req.end();
    });
}

test('Control API blocks path traversal, validates actions, enforces owner identity, and handles disconnected bots', async () => {
    assert.equal(resolveSafeBotDir('../secrets'), null);
    assert.equal(resolveSafeBotDir('a/b'), null);
    assert.equal(resolveSafeBotDir('UsatyiHudojnik')?.agentName, 'UsatyiHudojnik');

    const emitted = [];
    const connections = {
        UsatyiHudojnik: {
            in_game: true,
            socket: { emit: (ev, payload) => emitted.push({ ev, payload }) },
        },
        DisconnectedBot: {
            in_game: false,
            socket: null,
        },
    };

    const app = express();
    mountHudojnikControlApi(app, connections, { hostPublic: true, controlToken: 'secret-tok' });
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
        // Unauthorized request blocked when hostPublic=true
        const unauth = await requestJson(server, 'GET', '/api/hudojnik/status');
        assert.equal(unauth.status, 403);

        // Path traversal rejected
        const trav = await requestJson(server, 'GET', '/api/hudojnik/status?agent=../../etc', null, {
            Authorization: 'Bearer secret-tok',
        });
        assert.equal(trav.status, 400);

        // Invalid action rejected
        const badAct = await requestJson(server, 'POST', '/api/hudojnik/action', {
            agent: 'UsatyiHudojnik',
            action: 'drop_database',
        }, { Authorization: 'Bearer secret-tok' });
        assert.equal(badAct.status, 400);

        // Disconnected bot returns 503 cleanly
        const offlineAct = await requestJson(server, 'POST', '/api/hudojnik/action', {
            agent: 'DisconnectedBot',
            action: 'stop',
        }, { Authorization: 'Bearer secret-tok' });
        assert.equal(offlineAct.status, 503);

        // Valid action forces verified owner sender regardless of client-supplied "from"
        const okAct = await requestJson(server, 'POST', '/api/hudojnik/action', {
            agent: 'UsatyiHudojnik',
            action: 'stop',
            from: 'PiDiDi',
        }, { Authorization: 'Bearer secret-tok' });
        assert.equal(okAct.status, 200);
        assert.equal(okAct.json.state, 'accepted');
        assert.equal(emitted[0].payload.from, 'SPIDIDY');
        assert.equal(emitted[0].payload.message, 'стоп');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
