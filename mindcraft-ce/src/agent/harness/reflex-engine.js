import Vec3 from 'vec3';
import { isActiveThreat } from '../../utils/mob-policy.js';
import { allowedAt, safeFloor } from './territory.js';
import { MOTION_PRIORITY } from './motion-arbiter.js';
import { escapeWater, createSafeMovements } from './navigation.js';

const FOOD_PRIORITY = [
    'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken',
    'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato', 'golden_carrot',
    'apple', 'carrot', 'sweet_berries', 'melon_slice', 'cookie',
];

function selectBestFood(bot) {
    const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
    const byScore = [];
    for (const item of items) {
        if (!item || !item.name) continue;
        if (item.name === 'rotten_flesh' || item.name === 'spider_eye' || item.name === 'poisonous_potato') continue;
        const idx = FOOD_PRIORITY.indexOf(item.name);
        if (idx >= 0) {
            byScore.push({ item, score: 100 - idx });
            continue;
        }
        const def = bot?.registry?.foodsByName?.[item.name];
        if (def && !item.name.includes('raw_')) {
            byScore.push({ item, score: Number(def.foodPoints || 2) });
        }
    }
    byScore.sort((a, b) => b.score - a.score);
    return byScore[0]?.item || null;
}

function findSafeRetreatPoint(bot, threatPos) {
    const pos = bot?.entity?.position;
    if (!pos) return null;
    const base = pos.floored();
    const hasGrid = typeof bot.blockAt === 'function';
    if (!hasGrid) {
        const dx = pos.x - (threatPos?.x ?? pos.x - 1);
        const dz = pos.z - (threatPos?.z ?? pos.z);
        const len = Math.hypot(dx, dz) || 1;
        return new Vec3(
            Math.round(pos.x + (dx / len) * 10),
            pos.y,
            Math.round(pos.z + (dz / len) * 10)
        );
    }

    const oldDist = threatPos ? pos.distanceTo(threatPos) : 0;
    let best = null;
    let bestScore = -Infinity;
    for (const radius of [5, 8, 11]) {
        for (let i = 0; i < 12; i++) {
            const angle = (i * Math.PI * 2) / 12;
            for (const dy of [0, 1, -1, 2, -2]) {
                const q = base.offset(
                    Math.round(Math.cos(angle) * radius),
                    dy,
                    Math.round(Math.sin(angle) * radius)
                );
                if (!allowedAt(bot, q) || !allowedAt(bot, q.offset(0, 1, 0))) continue;
                const floor = bot.blockAt(q.offset(0, -1, 0));
                const feet = bot.blockAt(q);
                const head = bot.blockAt(q.offset(0, 1, 0));
                if (!floor || !feet || !head) continue;
                if (!safeFloor(floor) || feet.name !== 'air' || head.name !== 'air') continue;
                const gain = threatPos ? (q.distanceTo(threatPos) - oldDist) : radius;
                const score = gain - 0.25 * q.distanceTo(pos);
                if (score > bestScore) {
                    bestScore = score;
                    best = q;
                }
            }
        }
    }
    return best;
}

export class ReflexEngine {
    constructor(agentOrBot, options = {}) {
        this.agent = agentOrBot?.bot ? agentOrBot : null;
        this.bot = agentOrBot?.bot || agentOrBot;
        this.arbiter = options.arbiter || this.agent?.motionArbiter || null;
        this.hearing = options.hearing || this.agent?.hearing || null;
        this.worldEngine = options.worldEngine || this.agent?.worldEngine || null;
        this.observability = options.observability || this.agent?.observability || null;
        this.onSuspend = typeof options.onSuspend === 'function' ? options.onSuspend : null;
        this.onResume = typeof options.onResume === 'function' ? options.onResume : null;
        this.activeReflex = null;
        this.lastSoundAlert = null;
        this._unsubSound = null;
        this._lifecycleHandlers = null;
        this._busy = false;
        this._lastAteAt = 0;
    }

    attach() {
        if (this.hearing && !this._unsubSound) {
            this._unsubSound = this.hearing.onDangerousSound((ev) => {
                if (ev.kind === 'creeper_prime' || ev.kind === 'tnt_prime') {
                    this.lastSoundAlert = ev;
                }
            });
        }
        if (this.bot && typeof this.bot.on === 'function' && !this._lifecycleHandlers) {
            const resetLifecycle = () => {
                this.activeReflex = null;
                this.lastSoundAlert = null;
                this._lastWaterEscapeAt = 0;
                this._busy = false;
                if (this.bot) this.bot.hudojnikReflexActive = false;
            };
            this._lifecycleHandlers = { resetLifecycle };
            this.bot.on('death', resetLifecycle);
            this.bot.on('spawn', resetLifecycle);
        }
    }

    detach() {
        this._unsubSound?.();
        this._unsubSound = null;
        if (this.bot && this._lifecycleHandlers && typeof this.bot.off === 'function') {
            this.bot.off('death', this._lifecycleHandlers.resetLifecycle);
            this.bot.off('spawn', this._lifecycleHandlers.resetLifecycle);
        }
        this._lifecycleHandlers = null;
    }

    detectUrgentHazard(now = Date.now()) {
        const bot = this.bot;
        const pos = bot?.entity?.position;
        if (!pos) return null;

        const feetBlock = typeof bot.blockAt === 'function' ? bot.blockAt(pos.floored()) : null;
        const headBlock = typeof bot.blockAt === 'function' ? bot.blockAt(pos.floored().offset(0, 1, 0)) : null;

        if (bot.entity.isInLava || bot.entity.onFire || feetBlock?.name === 'lava' || feetBlock?.name === 'fire' || headBlock?.name === 'lava') {
            return { kind: 'lava_fire', priority: 100, position: pos.clone(), reason: 'Огонь или лава' };
        }

        // Visual OR auditory creeper prime triggers instant retreat
        const entities = Object.values(bot.entities || {});
        const closeCreeper = entities.find((e) =>
            e && e.name === 'creeper' && e.position && pos.distanceTo(e.position) <= 7.5
        );
        if (closeCreeper) {
            return {
                kind: 'creeper_evade',
                priority: 95,
                position: closeCreeper.position.clone(),
                reason: 'Крипер рядом',
            };
        }

        const recentCreeperSound = (this.hearing?.getRecentSounds({ now, dangerousOnly: true, maxDistance: 12, limit: 3 }) || [])
            .find((s) => (s.kind === 'creeper_prime' || s.kind === 'tnt_prime') && !s.occluded);
        if (recentCreeperSound) {
            return {
                kind: 'creeper_evade',
                priority: 95,
                position: recentCreeperSound.position ? new Vec3(recentCreeperSound.position.x, recentCreeperSound.position.y, recentCreeperSound.position.z) : null,
                reason: `${recentCreeperSound.labelRu} (${recentCreeperSound.directionRu})`,
            };
        }

        const underwater = headBlock?.name === 'water';
        const deepWater = underwater && feetBlock?.name === 'water';
        const hasO2 = Number.isFinite(bot.oxygenLevel);
        const lowO2 = hasO2 && bot.oxygenLevel <= 12;
        const submergedLowO2 = underwater && (!hasO2 ? deepWater : bot.oxygenLevel <= 16);
        const waterCooldownOk = (now - (this._lastWaterEscapeAt || 0)) > 6000;
        if (waterCooldownOk && (submergedLowO2 || (bot.entity.isInWater && lowO2))) {
            this._lastWaterEscapeAt = now;
            return { kind: 'drowning_escape', priority: 85, position: pos.clone(), reason: 'Угроза утопления' };
        }

        if ((bot.entity.velocity?.y ?? 0) < -0.65) {
            return { kind: 'fall_recovery', priority: 80, position: pos.clone(), reason: 'Падение с высоты' };
        }

        if (Number.isFinite(bot.food) && bot.food <= 6 && (now - this._lastAteAt > 3000) && selectBestFood(bot)) {
            return { kind: 'hunger_eat', priority: 65, reason: 'Низкий уровень еды' };
        }

        const meleeAttacker = entities.find((e) =>
            e && e !== bot.entity && e.name !== 'creeper' && e.position
            && isActiveThreat(bot, e)
            && pos.distanceTo(e.position) <= 4.2
        );
        if (Number.isFinite(bot.health) && bot.health <= 7 && meleeAttacker) {
            return {
                kind: 'low_health_retreat',
                priority: 88,
                position: meleeAttacker.position.clone(),
                reason: `Низкое здоровье при угрозе ${meleeAttacker.name}`,
            };
        }
        if (meleeAttacker && !this.agent?.harness?.state?.manualActive) {
            return {
                kind: 'hostile_defense',
                priority: 75,
                entity: meleeAttacker,
                position: meleeAttacker.position.clone(),
                reason: `Атака моба ${meleeAttacker.name}`,
            };
        }

        return null;
    }

    async tick(now = Date.now()) {
        if (this._busy) return { triggered: false, busy: true };
        const hazard = this.detectUrgentHazard(now);
        if (!hazard) {
            if (this.activeReflex) {
                const cleared = this.activeReflex;
                this.activeReflex = null;
                try {
                    await this.onResume?.(cleared);
                } catch (err) {
                    console.warn('[ReflexEngine] onResume error:', err?.message || err);
                }
            }
            return { triggered: false };
        }

        this._busy = true;
        const prevSuspended = !this.activeReflex;
        this.activeReflex = hazard;
        if (this.bot) this.bot.hudojnikReflexActive = true;
        this.observability?.logEvent?.('reflex_triggered', {
            kind: hazard.kind,
            priority: hazard.priority,
            reason: hazard.reason,
            entityName: hazard.entity?.name || null,
            position: hazard.position ? { x: Math.round(hazard.position.x), y: Math.round(hazard.position.y), z: Math.round(hazard.position.z) } : null,
        });

        if (prevSuspended && this.onSuspend) {
            try {
                await this.onSuspend(hazard);
            } catch (err) {
                console.warn('[ReflexEngine] onSuspend error:', err?.message || err);
            }
        }

        const lease = this.arbiter?.acquire('reflex_engine', MOTION_PRIORITY.REFLEX, hazard.reason, { resetMotion: true });
        if (this.arbiter && !lease?.ok) {
            this._busy = false;
            return { triggered: false, blockedBy: lease?.blockedBy };
        }
        const token = lease?.token ?? 'reflex_engine';

        try {
            if (hazard.kind === 'lava_fire') {
                await this._handleLavaOrFire(token, hazard);
            } else if (hazard.kind === 'creeper_evade' || hazard.kind === 'low_health_retreat') {
                await this._handleCreeperEvade(token, hazard);
            } else if (hazard.kind === 'drowning_escape') {
                lease?.release?.();
                await escapeWater(this.bot, this.arbiter, { maxMs: 3000, priority: MOTION_PRIORITY.REFLEX });
            } else if (hazard.kind === 'fall_recovery') {
                await this._handleFallRecovery(token);
            } else if (hazard.kind === 'hunger_eat') {
                await this._handleEat(token);
            } else if (hazard.kind === 'hostile_defense') {
                await this._handleMeleeDefense(token, hazard.entity);
            }
            return { triggered: true, hazard: hazard.kind, reason: hazard.reason };
        } finally {
            if (this.bot) this.bot.hudojnikReflexActive = false;
            lease?.release?.();
            this._busy = false;
        }
    }

    async _handleCreeperEvade(token, hazard) {
        const dest = findSafeRetreatPoint(this.bot, hazard.position);
        if (!dest) return false;
        const moves = createSafeMovements(this.bot, { allowDig: false, allowParkour: true });
        this.arbiter?.setMovements(token, moves) ?? this.bot.pathfinder?.setMovements?.(moves);
        if (this.bot.pathfinder?.setGoal) {
            const pfMod = await import('mineflayer-pathfinder');
            const pf = pfMod.default;
            this.arbiter?.setGoal(token, new pf.goals.GoalNear(dest.x, dest.y, dest.z, 1), true)
                ?? this.bot.pathfinder.setGoal(new pf.goals.GoalNear(dest.x, dest.y, dest.z, 1), true);
        }
        this.arbiter?.setControlState(token, 'sprint', true) ?? this.bot.setControlState?.('sprint', true);
        return true;
    }

    async _handleLavaOrFire(token, hazard) {
        const items = typeof this.bot?.inventory?.items === 'function' ? this.bot.inventory.items() : [];
        const bucket = items.find((i) => i.name === 'water_bucket');
        if (bucket && typeof this.bot.activateItem === 'function') {
            const below = this.bot.entity.position.floored().offset(0, -1, 0);
            if (typeof this.bot.lookAt === 'function') {
                await (this.arbiter ? this.arbiter.lookAt(token, below, true) : this.bot.lookAt(below, true));
            }
            const equipped = this.arbiter ? await this.arbiter.equip(token, bucket, 'hand') : (await this.bot.equip?.(bucket, 'hand'), true);
            if (equipped && (!this.arbiter || this.arbiter.isOwner(token))) {
                await this.bot.activateItem();
            }
        }
        const dest = findSafeRetreatPoint(this.bot, hazard.position);
        if (dest && this.bot.pathfinder?.setGoal && (!this.arbiter || this.arbiter.isOwner(token))) {
            const pfMod = await import('mineflayer-pathfinder');
            const pf = pfMod.default;
            this.arbiter?.setMovements(token, createSafeMovements(this.bot, { allowDig: false }));
            this.arbiter?.setGoal(token, new pf.goals.GoalNear(dest.x, dest.y, dest.z, 1), true);
        }
        this.arbiter?.setControlState(token, 'jump', true) ?? this.bot.setControlState?.('jump', true);
    }

    async _handleFallRecovery(token) {
        const items = typeof this.bot?.inventory?.items === 'function' ? this.bot.inventory.items() : [];
        const bucket = items.find((i) => i.name === 'water_bucket');
        if (bucket && typeof this.bot.activateItem === 'function') {
            const below = this.bot.entity.position.floored().offset(0, -1, 0);
            await (this.arbiter ? this.arbiter.lookAt(token, below, true) : this.bot.lookAt?.(below, true));
            await (this.arbiter ? this.arbiter.equip(token, bucket, 'hand') : this.bot.equip?.(bucket, 'hand'));
            this.bot.activateItem();
        }
    }

    async _handleEat(token) {
        const food = selectBestFood(this.bot);
        if (!food || typeof this.bot?.consume !== 'function') return false;
        this._lastAteAt = Date.now();
        await (this.arbiter ? this.arbiter.equip(token, food, 'hand') : this.bot.equip?.(food, 'hand'));
        await this.bot.consume();
        return true;
    }

    async _handleMeleeDefense(token, entity) {
        if (!entity) return false;
        const items = typeof this.bot?.inventory?.items === 'function' ? this.bot.inventory.items() : [];
        const weapons = items.filter((i) => i.name.endsWith('_sword') || i.name.endsWith('_axe'));
        if (weapons.length > 0) {
            weapons.sort((a, b) => (b.attackDamage || 0) - (a.attackDamage || 0));
            await (this.arbiter ? this.arbiter.equip(token, weapons[0], 'hand') : this.bot.equip?.(weapons[0], 'hand'));
        }
        if (typeof this.bot?.attack === 'function') {
            await this.bot.attack(entity);
            return true;
        }
        return false;
    }
}
