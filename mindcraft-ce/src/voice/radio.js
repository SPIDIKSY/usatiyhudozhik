export function writeVarInt(value) {
    const out = [];
    let v = value >>> 0;
    while (true) {
        if ((v & ~0x7f) === 0) {
            out.push(v);
            break;
        }
        out.push((v & 0x7f) | 0x80);
        v >>>= 7;
    }
    return Buffer.from(out);
}

export function encodeCreateGroupPayload({ name, password = null, type = 0 }) {
    const nameBytes = Buffer.from(String(name || 'Radio'), 'utf8');
    const chunks = [writeVarInt(nameBytes.length), nameBytes];
    const hasPwd = Boolean(password && String(password).length > 0);
    chunks.push(Buffer.from([hasPwd ? 1 : 0]));
    if (hasPwd) {
        const pwdBytes = Buffer.from(String(password), 'utf8');
        chunks.push(writeVarInt(pwdBytes.length), pwdBytes);
    }
    const typeBuf = Buffer.alloc(2);
    typeBuf.writeInt16BE(Number.isInteger(type) ? type : 0, 0);
    chunks.push(typeBuf);
    return Buffer.concat(chunks);
}

export class VoiceRadioManager {
    constructor(bot, options = {}) {
        this.bot = bot;
        this.groupName = options.groupName || process.env.HUDOJNIK_VOICE_GROUP || null;
        this.groupPassword = options.groupPassword || process.env.HUDOJNIK_VOICE_GROUP_PASSWORD || null;
        this.groupType = Number.isInteger(options.groupType) ? options.groupType : 0; // 0=open, 1=normal, 2=isolated
        this.activeAbortControllers = new Set();
        this.ttsInterruptHooks = new Set();
        this.joinedGroup = null;
    }

    registerLLMController(abortController) {
        if (abortController) this.activeAbortControllers.add(abortController);
        return () => this.activeAbortControllers.delete(abortController);
    }

    onInterruptSpeech(hook) {
        if (typeof hook === 'function') this.ttsInterruptHooks.add(hook);
        return () => this.ttsInterruptHooks.delete(hook);
    }

    interruptAllSpeech(reason = 'voice_stop') {
        let aborted = 0;
        for (const ac of this.activeAbortControllers) {
            try {
                if (!ac.signal.aborted) {
                    ac.abort(new Error(reason));
                    aborted++;
                }
            } catch {
                // Already aborted
            }
        }
        this.activeAbortControllers.clear();

        for (const hook of this.ttsInterruptHooks) {
            try {
                hook(reason);
            } catch (err) {
                console.warn('[VoiceRadio] TTS interrupt hook failed:', err?.message || err);
            }
        }

        try {
            this.bot?.voicechat?.stopAudio?.();
        } catch {
            // Optional API on voice plugin
        }
        return { aborted };
    }

    async ensureRadioChannel() {
        const vc = this.bot?.voicechat;
        if (!vc || !this.groupName) return { ok: false, reason: 'disabled_or_no_plugin' };

        try {
            const groups = typeof vc.getGroups === 'function' ? (await vc.getGroups()) || [] : [];
            const existing = groups.find((g) => g?.name === this.groupName);
            if (existing && typeof vc.joinGroupByUUID === 'function') {
                await vc.joinGroupByUUID(existing.id, this.groupPassword || undefined);
                this.joinedGroup = { name: this.groupName, id: existing.id, channel: 'radio' };
                return { ok: true, mode: 'joined_existing', group: this.joinedGroup };
            }

            if (typeof vc.joinGroup === 'function' && existing) {
                await vc.joinGroup(this.groupName, this.groupPassword || undefined);
                this.joinedGroup = { name: this.groupName, channel: 'radio' };
                return { ok: true, mode: 'joined_existing', group: this.joinedGroup };
            }

            if (typeof this.bot?._client?.write === 'function') {
                const payload = encodeCreateGroupPayload({
                    name: this.groupName,
                    password: this.groupPassword,
                    type: this.groupType,
                });
                this.bot._client.write('custom_payload', {
                    channel: 'voicechat:create_group',
                    data: payload,
                });
                this.joinedGroup = { name: this.groupName, channel: 'radio', created: true };
                return { ok: true, mode: 'created_group', group: this.joinedGroup };
            }
            return { ok: false, reason: 'create_group_unavailable' };
        } catch (err) {
            return { ok: false, reason: err?.message || String(err) };
        }
    }

    async leaveRadioChannel() {
        if (!this.joinedGroup) return false;
        try {
            await this.bot?.voicechat?.leaveGroup?.();
        } catch {
            // Ignore leave failures on disconnect
        }
        this.joinedGroup = null;
        return true;
    }
}
