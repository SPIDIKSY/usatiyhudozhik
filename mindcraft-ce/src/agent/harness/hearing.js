import Vec3 from 'vec3';

const DEFAULT_TTL_MS = 8000;
const CRITICAL_TTL_MS = 5000;
const MAX_BUFFER_EVENTS = 64;
const DUPLICATE_WINDOW_MS = 350;

const HOSTILE_PREFIXES = [
    'entity.creeper.',
    'entity.zombie.',
    'entity.skeleton.',
    'entity.spider.',
    'entity.cave_spider.',
    'entity.enderman.',
    'entity.drowned.',
    'entity.husk.',
    'entity.stray.',
    'entity.phantom.',
    'entity.witch.',
    'entity.pillager.',
    'entity.vindicator.',
    'entity.evoker.',
    'entity.ravager.',
    'entity.blaze.',
    'entity.ghast.',
    'entity.piglin_brute.',
    'entity.hoglin.',
    'entity.zoglin.',
    'entity.warden.',
    'entity.breeze.',
    'entity.bogged.',
    'entity.slime.',
    'entity.magma_cube.',
];

const PASSABLE_BLOCKS = new Set([
    'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern',
    'water', 'torch', 'wall_torch', 'redstone_torch', 'oak_sign', 'glass',
]);

function normalizeSoundName(rawName) {
    if (!rawName || typeof rawName !== 'string') return '';
    return rawName.replace(/^minecraft:/, '');
}

/**
 * Resolve Minecraft sound name across 26.3 0-based soundId packets and inline custom sound events.
 */
export function resolvePacketSoundName(bot, packet) {
    if (!packet || typeof packet !== 'object') return '';
    if (packet.soundEvent?.resource) {
        return normalizeSoundName(packet.soundEvent.resource);
    }
    if (typeof packet.soundName === 'string' && packet.soundName) {
        return normalizeSoundName(packet.soundName);
    }
    if (Number.isInteger(packet.soundId) && packet.soundId >= 0) {
        const registry = bot?.registry;
        // Minecraft 26.3 minecraft-protocol ItemSoundHolder decodes registry index as 0-based (n - 1),
        // while minecraft-data.sounds is 1-based keyed object. soundsArray aligns 0-based.
        const fromArray = registry?.soundsArray?.[packet.soundId]?.name;
        if (fromArray) return normalizeSoundName(fromArray);
        const fromPlusOne = registry?.sounds?.[packet.soundId + 1]?.name;
        if (fromPlusOne) return normalizeSoundName(fromPlusOne);
        const fromDirect = registry?.sounds?.[packet.soundId]?.name;
        if (fromDirect) return normalizeSoundName(fromDirect);
    }
    return '';
}

export function classifySound(soundName, category = null) {
    const name = normalizeSoundName(soundName).toLowerCase();
    if (!name) return { kind: 'unknown', severity: 'none', dangerous: false, labelRu: 'неизвестный звук' };

    if (name === 'entity.creeper.primed') {
        return { kind: 'creeper_prime', severity: 'critical', dangerous: true, labelRu: 'шипение крипера' };
    }
    if (name === 'entity.tnt.primed') {
        return { kind: 'tnt_prime', severity: 'critical', dangerous: true, labelRu: 'шипение динамита' };
    }
    if (name.includes('explode') || name === 'block.respawn_anchor.deplete') {
        return { kind: 'explosion', severity: 'high', dangerous: true, labelRu: 'взрыв' };
    }
    if (name.startsWith('block.lava.') || name === 'block.fire.ambient') {
        return { kind: 'lava_fire', severity: 'high', dangerous: true, labelRu: 'лава или огонь рядом' };
    }
    if (HOSTILE_PREFIXES.some((prefix) => name.startsWith(prefix)) && !name.endsWith('.death')) {
        return { kind: 'hostile_nearby', severity: 'medium', dangerous: true, labelRu: 'звук враждебного моба' };
    }
    if (name === 'entity.player.hurt' || name === 'entity.generic.hurt') {
        return { kind: 'damage_taken', severity: 'medium', dangerous: true, labelRu: 'звук получения урона' };
    }
    if (name.includes('water') || name.includes('.swim') || name.includes('.splash')) {
        return { kind: 'water', severity: 'low', dangerous: false, labelRu: 'вода рядом' };
    }
    if (name.includes('door') || name.includes('chest') || name.includes('barrel')) {
        return { kind: 'interaction', severity: 'low', dangerous: false, labelRu: 'звук двери или сундука' };
    }
    if (name.endsWith('.step') || name.endsWith('.fall')) {
        return { kind: 'footsteps', severity: 'low', dangerous: false, labelRu: 'шаги' };
    }
    if (category === 'hostile') {
        return { kind: 'hostile_nearby', severity: 'medium', dangerous: true, labelRu: 'враждебный звук' };
    }
    return { kind: 'ambient', severity: 'none', dangerous: false, labelRu: name };
}

function relativeDirectionRu(botPos, botYaw, targetPos) {
    if (!botPos || !targetPos) return 'рядом';
    const dx = targetPos.x - botPos.x;
    const dz = targetPos.z - botPos.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < 1.5) {
        if (targetPos.y - botPos.y > 2.5) return 'сверху';
        if (botPos.y - targetPos.y > 2.5) return 'снизу';
        return 'вплотную';
    }
    const worldAngle = Math.atan2(-dx, -dz);
    const yaw = Number.isFinite(botYaw) ? botYaw : 0;
    let delta = worldAngle - yaw;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    const abs = Math.abs(delta);
    if (abs <= Math.PI / 4) return 'спереди';
    if (abs >= (3 * Math.PI) / 4) return 'сзади';
    return delta > 0 ? 'слева' : 'справа';
}

function checkOcclusion(bot, botPos, soundPos) {
    if (!botPos || !soundPos || typeof bot?.blockAt !== 'function') {
        return { occluded: null, solidBlocksBetween: 0 };
    }
    const dist = Math.hypot(soundPos.x - botPos.x, soundPos.y - botPos.y, soundPos.z - botPos.z);
    if (dist < 1.5 || dist > 24) {
        return { occluded: false, solidBlocksBetween: 0 };
    }
    const steps = Math.min(12, Math.max(2, Math.ceil(dist * 2)));
    let solidCount = 0;
    let unknownCount = 0;
    const eyeY = botPos.y + 1.5;
    const targetY = soundPos.y + 1.0;
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const sample = new Vec3(
            Math.floor(botPos.x + (soundPos.x - botPos.x) * t),
            Math.floor(eyeY + (targetY - eyeY) * t),
            Math.floor(botPos.z + (soundPos.z - botPos.z) * t)
        );
        const block = bot.blockAt(sample);
        if (!block) {
            unknownCount++;
            continue;
        }
        if (!PASSABLE_BLOCKS.has(block.name)) {
            solidCount++;
        }
    }
    if (solidCount > 0) return { occluded: true, solidBlocksBetween: solidCount };
    if (unknownCount === steps - 1) return { occluded: null, solidBlocksBetween: 0 };
    return { occluded: false, solidBlocksBetween: 0 };
}

export class HearingEngine {
    constructor(bot, options = {}) {
        this.bot = bot;
        this.ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS;
        this.criticalTtlMs = Number.isFinite(options.criticalTtlMs) ? options.criticalTtlMs : CRITICAL_TTL_MS;
        this.events = [];
        this.dangerousListeners = new Set();
        this._bound = false;
        this._handlers = [];
    }

    attach() {
        if (this._bound || !this.bot) return;
        this._bound = true;

        const onSoundEffect = (packet) => {
            const name = resolvePacketSoundName(this.bot, packet);
            if (!name) return;
            const pos = (Number.isFinite(packet.x) && Number.isFinite(packet.y) && Number.isFinite(packet.z))
                ? new Vec3(packet.x / 8, packet.y / 8, packet.z / 8)
                : null;
            this.recordSound({
                name,
                position: pos,
                volume: Number.isFinite(packet.volume) ? packet.volume : 1,
                pitch: Number.isFinite(packet.pitch) ? packet.pitch : 1,
                category: packet.soundCategory ?? null,
                packetType: 'sound_effect',
            });
        };

        const onEntitySoundEffect = (packet) => {
            const name = resolvePacketSoundName(this.bot, packet);
            if (!name) return;
            const entity = this.bot?.entities?.[packet.entityId];
            this.recordSound({
                name,
                position: entity?.position ? entity.position.clone() : null,
                entityId: packet.entityId ?? null,
                entityName: entity?.name || entity?.username || null,
                volume: Number.isFinite(packet.volume) ? packet.volume : 1,
                pitch: Number.isFinite(packet.pitch) ? packet.pitch : 1,
                category: packet.soundCategory ?? null,
                packetType: 'entity_sound_effect',
            });
        };

        const onNamedSound = (packet) => {
            const name = resolvePacketSoundName(this.bot, packet);
            if (!name) return;
            const pos = (Number.isFinite(packet.x) && Number.isFinite(packet.y) && Number.isFinite(packet.z))
                ? new Vec3(packet.x / 8, packet.y / 8, packet.z / 8)
                : null;
            this.recordSound({
                name,
                position: pos,
                volume: Number.isFinite(packet.volume) ? packet.volume : 1,
                pitch: Number.isFinite(packet.pitch) ? packet.pitch : 1,
                category: packet.soundCategory ?? null,
                packetType: 'named_sound_effect',
            });
        };

        const onFallbackEffectHeard = (soundName, position, volume, pitch) => {
            if (!soundName) return;
            this.recordSound({
                name: normalizeSoundName(soundName),
                position: position ? new Vec3(position.x, position.y, position.z) : null,
                volume: Number.isFinite(volume) ? volume : 1,
                pitch: Number.isFinite(pitch) ? pitch : 1,
                packetType: 'soundEffectHeard',
            });
        };

        const client = this.bot._client;
        if (typeof client?.on === 'function') {
            client.on('sound_effect', onSoundEffect);
            client.on('entity_sound_effect', onEntitySoundEffect);
            client.on('named_sound_effect', onNamedSound);
            this._handlers.push(
                [client, 'sound_effect', onSoundEffect],
                [client, 'entity_sound_effect', onEntitySoundEffect],
                [client, 'named_sound_effect', onNamedSound],
            );
        }
        if (typeof this.bot.on === 'function') {
            this.bot.on('soundEffectHeard', onFallbackEffectHeard);
            this._handlers.push([this.bot, 'soundEffectHeard', onFallbackEffectHeard]);
        }
    }

    detach() {
        for (const [emitter, event, fn] of this._handlers) {
            emitter?.off?.(event, fn);
            emitter?.removeListener?.(event, fn);
        }
        this._handlers = [];
        this._bound = false;
    }

    onDangerousSound(listener) {
        if (typeof listener !== 'function') return () => {};
        this.dangerousListeners.add(listener);
        return () => this.dangerousListeners.delete(listener);
    }

    recordSound(raw, now = Date.now()) {
        const name = normalizeSoundName(raw?.name);
        if (!name) return null;

        this.prune(now);
        const pos = raw.position ? {
            x: Number(raw.position.x),
            y: Number(raw.position.y),
            z: Number(raw.position.z),
        } : null;

        // Deduplicate rapid double delivery between raw packet hook and mineflayer fallback.
        const isDuplicate = this.events.some((ev) => {
            if (ev.name !== name || now - ev.timestamp > DUPLICATE_WINDOW_MS) return false;
            if (!ev.position || !pos) return true;
            return Math.hypot(ev.position.x - pos.x, ev.position.y - pos.y, ev.position.z - pos.z) < 1.5;
        });
        if (isDuplicate) return null;

        const botPos = this.bot?.entity?.position;
        const botYaw = this.bot?.entity?.yaw;
        const distance = (botPos && pos)
            ? Number(Math.hypot(pos.x - botPos.x, pos.y - botPos.y, pos.z - botPos.z).toFixed(2))
            : null;
        const directionRu = (botPos && pos) ? relativeDirectionRu(botPos, botYaw, pos) : 'рядом';
        const occlusion = (botPos && pos) ? checkOcclusion(this.bot, botPos, pos) : { occluded: null, solidBlocksBetween: 0 };
        const info = classifySound(name, raw.category);

        const entry = {
            name,
            kind: info.kind,
            severity: info.severity,
            dangerous: info.dangerous,
            labelRu: info.labelRu,
            position: pos,
            distance,
            directionRu,
            occluded: occlusion.occluded,
            solidBlocksBetween: occlusion.solidBlocksBetween,
            entityId: raw.entityId ?? null,
            entityName: raw.entityName ?? null,
            volume: raw.volume ?? 1,
            pitch: raw.pitch ?? 1,
            packetType: raw.packetType || 'packet',
            timestamp: now,
            expiresAt: now + (info.severity === 'critical' ? this.criticalTtlMs : this.ttlMs),
        };

        this.events.push(entry);
        if (this.events.length > MAX_BUFFER_EVENTS) {
            this.events.splice(0, this.events.length - MAX_BUFFER_EVENTS);
        }

        if (entry.dangerous && (entry.distance == null || entry.distance <= 16)) {
            for (const listener of this.dangerousListeners) {
                try {
                    listener(entry);
                } catch (err) {
                    console.warn('[HearingEngine] dangerous listener failed:', err?.message || err);
                }
            }
        }
        return entry;
    }

    prune(now = Date.now()) {
        this.events = this.events.filter((ev) => ev.expiresAt > now);
    }

    getRecentSounds({ now = Date.now(), dangerousOnly = false, maxDistance = 24, limit = 8 } = {}) {
        this.prune(now);
        const filtered = this.events.filter((ev) => {
            if (dangerousOnly && !ev.dangerous) return false;
            if (ev.distance != null && ev.distance > maxDistance) return false;
            return true;
        });
        return filtered.slice(-limit).reverse();
    }

    getSummary(now = Date.now()) {
        const recent = this.getRecentSounds({ now, limit: 6 });
        if (recent.length === 0) return 'Слышимые звуки: тишина.';
        const parts = recent.map((ev) => {
            const dist = ev.distance != null ? `~${Math.round(ev.distance)}м` : 'рядом';
            const wall = ev.occluded === true ? ', за стеной' : '';
            return `${ev.labelRu} (${ev.directionRu}, ${dist}${wall})`;
        });
        return `Слышимые звуки: ${parts.join('; ')}.`;
    }
}
