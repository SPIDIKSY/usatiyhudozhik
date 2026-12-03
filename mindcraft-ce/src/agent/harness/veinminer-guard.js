import { writeVarInt } from '../../voice/radio.js';

const SENT_CLIENTS = new WeakSet();

/**
 * Encodes Miraculixx Veinminer JoinInformation (FriendlyByteBuf.writeUtf(version)).
 */
export function encodeVeinminerJoinPayload(version = '2.14.0') {
    const textBytes = Buffer.from(String(version || '2.14.0'), 'utf8');
    return Buffer.concat([writeVarInt(textBytes.length), textBytes]);
}

/**
 * Registers the bot as a Veinminer-aware client with no activation key held,
 * preventing server-side fallback auto-veinmining on every block the bot breaks.
 */
export function disableVeinminerForBot(bot, options = {}) {
    if (process.env.HUDOJNIK_ALLOW_VEINMINER === '1') {
        return { ok: false, reason: 'explicitly_allowed' };
    }
    const client = bot?._client;
    if (!client || typeof client.write !== 'function') {
        return { ok: false, reason: 'no_client_transport' };
    }
    if (SENT_CLIENTS.has(client)) {
        return { ok: true, alreadySent: true };
    }
    SENT_CLIENTS.add(client);

    const version = options.version || process.env.HUDOJNIK_VEINMINER_VERSION || '2.14.0';
    const data = encodeVeinminerJoinPayload(version);
    try {
        client.write('custom_payload', {
            channel: 'veinminer:join',
            data,
        });
        return { ok: true, channel: 'veinminer:join', version };
    } catch (err) {
        return { ok: false, reason: err?.message || String(err) };
    }
}
