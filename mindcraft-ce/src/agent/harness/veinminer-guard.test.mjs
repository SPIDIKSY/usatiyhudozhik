import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { encodeVeinminerJoinPayload, disableVeinminerForBot } from './veinminer-guard.js';
import { installTerritoryGuard } from './territory.js';

test('encodeVeinminerJoinPayload writes FriendlyByteBuf UTF-8 length prefix and version', () => {
    const buf = encodeVeinminerJoinPayload('2.14.0');
    assert.equal(buf[0], 6);
    assert.equal(buf.subarray(1).toString('utf8'), '2.14.0');
});

test('disableVeinminerForBot sends veinminer:join once per client connection', () => {
    const packets = [];
    const bot = {
        _client: {
            write: (name, payload) => packets.push({ name, payload }),
        },
    };

    const first = disableVeinminerForBot(bot);
    const second = disableVeinminerForBot(bot);

    assert.equal(first.ok, true);
    assert.equal(second.alreadySent, true);
    assert.equal(packets.length, 1);
    assert.equal(packets[0].name, 'custom_payload');
    assert.equal(packets[0].payload.channel, 'veinminer:join');
    assert.deepEqual(packets[0].payload.data, encodeVeinminerJoinPayload('2.14.0'));
});

test('installTerritoryGuard clears sneak before digging', async () => {
    let sneaking = true;
    const bot = new EventEmitter();
    bot.game = { dimension: 'overworld' };
    bot.entity = { position: { x: 0, y: 64, z: 0 } };
    bot.pathfinder = {};
    bot.chat = () => {};
    bot.placeBlock = () => {};
    bot.getControlState = (k) => (k === 'sneak' ? sneaking : false);
    bot.setControlState = (k, v) => { if (k === 'sneak') sneaking = Boolean(v); };
    bot.dig = () => Promise.resolve(sneaking);

    installTerritoryGuard(bot);
    const sneakDuringDig = await bot.dig({ name: 'oak_log', position: { x: 1, y: 64, z: 0 } });
    assert.equal(sneakDuringDig, false);
    assert.equal(sneaking, false);
});
