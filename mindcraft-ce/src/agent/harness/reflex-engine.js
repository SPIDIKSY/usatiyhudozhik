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

const SUSTAINED_REFLEX_KINDS = new Set(['creeper_evade', 'low_health_retreat', 'lava_fire']);
const DEFAULT_MAX_REFLEX_MS = 8000;
const POST_CLEAR_SETTLE_MS = 3500;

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
        this.maxReflexMs = Number.isFinite(options.maxReflexMs) ? options.maxReflexMs : DEFAULT_MAX_REFLEX_MS;
        this.activeReflex = null;
        this.lastSoundAlert = null;
        this._unsubSound = null;
        this._lifecycleHandlers = null;
        this._attachedBot = null;
        this._busy = false;
        this._lastAteAt = 0;
        this._lastWaterEscapeAt = 0;
        this._reflexLease = null;
        this._lastGoalAt = 0;
        this._retreatDest = null;
        this._cancelledByStop = false;
    }

    attach() {
        if (this.hearing && !this._unsubSound) {
            this._unsubSound = this.hearing.onDangerousSound((ev) => {
                if (ev.kind === 'creeper_prime' || ev.kind === 'tnt_prime') {
                    this.lastSoundAlert = ev;
                }
            });
        }
        if (this.bot && this._attachedBot && this._attachedBot !== this.bot) {
            this.detach();
        }
        if (this.bot && typeof this.bot.on === 'function' && !this._lifecycleHandlers) {
            const resetLifecycle = () => {
                this._releaseReflexState({ stopMotion: true, cancelled: true });
                this.lastSoundAlert = null;
                this._lastWaterEscapeAt = 0;
                this._busy = false;
            };
            this._lifecycleHandlers = { resetLifecycle };
            this._attachedBot = this.bot;
            this.bot.on('death', resetLifecycle);
            this.bot.on('spawn', resetLifecycle);
            this.bot.on('end', resetLifecycle);
        }
    }

    detach() {
        this._unsubSound?.();
        this._unsubSound = null;
        const targetBot = this._attachedBot || this.bot;
        if (targetBot && this._lifecycleHandlers) {
            if (typeof targetBot.off === 'function') {
                targetBot.off('death', this._lifecycleHandlers.resetLifecycle);
                targetBot.off('spawn', this._lifecycleHandlers.resetLifecycle);
                targetBot.off('end', this._lifecycleHandlers.resetLifecycle);
            } else if (typeof targetBot.removeListener === 'function') {
                targetBot.removeListener('death', this._lifecycleHandlers.resetLifecycle);
                targetBot.removeListener('spawn', this._lifecycleHandlers.resetLifecycle);
                targetBot.removeListener('end', this._lifecycleHandlers.resetLifecycle);
            }
        }
        this._lifecycleHandlers = null;
        this._attachedBot = null;
    }

    _clearMotionControls(token = null) {
        const bot = this.bot;
        if (!bot) return;
        const canControl = !this.arbiter || (token != null && this.arbiter.isOwner(token));
        if (canControl) {
            if (this.arbiter && token != null) {
                this.arbiter.setControlState(token, 'sprint', false);
                this.arbiter.setControlState(token, 'jump', false);
                this.arbiter.clearControls(token);
            } else {
                bot.setControlState?.('sprint', false);
                bot.setControlState?.('jump', false);
                bot.clearControlStates?.();
            }
            try {
                bot.pathfinder?.setGoal?.(null);
                bot.pathfinder?.stop?.();
            } catch {
                // Ignore mock pathfinder gaps
            }
        }
    }

    _releaseReflexState({ stopMotion = true, cancelled = false } = {}) {
        const prev = this.activeReflex;
        const lease = this._reflexLease;
        const token = lease?.token ?? null;
        if (stopMotion) {
            this._clearMotionControls(token);
        }
        this._reflexLease = null;
        this.activeReflex = null;
        this._retreatDest = null;
        this._lastGoalAt = 0;
        if (cancelled) {
            this._cancelledByStop = true;
        }
        if (this.bot) {
            this.bot.hudojnikReflexActive = false;
        }
        if (lease && (!this.arbiter || this.arbiter.isOwner(lease.token))) {
            lease.release?.();
        }
        return prev;
    }

    _ensureLease(hazard) {
        if (!this.arbiter) {
            return { ok: true, token: 'reflex_engine', release: () => {} };
        }
        if (this._reflexLease && this.arbiter.isOwner(this._reflexLease.token)) {
            return { ok: true, token: this._reflexLease.token, reused: true, release: this._reflexLease.release };
        }
        const lease = this.arbiter.acquire('reflex_engine', MOTION_PRIORITY.REFLEX, hazard.reason, {
            resetMotion: true,
            onPreempt: (newOwner) => {
                // Emergency stop or higher-priority takeover cancels the active reflex immediately
                const stoppedByOwner = newOwner === 'emergency_stop';
                this._releaseReflexState({ stopMotion: false, cancelled: stoppedByOwner });
            },
        });
        if (!lease?.ok) return lease;
        this._reflexLease = lease;
        return lease;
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

    _hasReachedRetreatSafety(now) {
        if (!this.activeReflex) return true;
        if (now - this.activeReflex.startedAt >= this.maxReflexMs) return true;
        const pos = this.bot?.entity?.position;
        if (this._retreatDest && pos && pos.distanceTo(this._retreatDest) <= 1.8) return true;
        const moving = Boolean(this.bot?.pathfinder?.isMoving?.());
        if (!moving) return true;
        return (now - this.activeReflex.lastHazardAt) >= POST_CLEAR_SETTLE_MS;
    }

    async tick(now = Date.now()) {
        if (this._busy) return { triggered: false, busy: true };
        if (this.bot?.isAlive === false) {
            this._releaseReflexState({ stopMotion: true, cancelled: true });
            return { triggered: false };
        }

        const hazard = this.detectUrgentHazard(now);
        if (!hazard) {
            if (this.activeReflex) {
                const sustained = SUSTAINED_REFLEX_KINDS.has(this.activeReflex.kind);
                const leaseAlive = !this.arbiter || (this._reflexLease && this.arbiter.isOwner(this._reflexLease.token));
                if (sustained && leaseAlive && !this._hasReachedRetreatSafety(now)) {
                    return { triggered: false, active: this.activeReflex.kind, retaining: true };
                }
                const wasCancelled = this._cancelledByStop;
                const cleared = this._releaseReflexState({ stopMotion: true, cancelled: false });
                if (!wasCancelled) {
                    try {
                        await this.onResume?.(cleared);
                    } catch (err) {
                        console.warn('[ReflexEngine] onResume error:', err?.message || err);
                    }
                }
            }
            return { triggered: false };
        }

        // If already running a sustained reflex and a DIFFERENT hazard with LOWER priority appears, keep higher one
        if (this.activeReflex && hazard.priority < this.activeReflex.priority && now - this.activeReflex.startedAt < this.maxReflexMs) {
            return { triggered: true, hazard: this.activeReflex.kind, reason: this.activeReflex.reason, keptHigher: true };
        }

        this._busy = true;
        this._cancelledByStop = false;
        const prevActive = this.activeReflex;
        const switchedKind = Boolean(prevActive && prevActive.kind !== hazard.kind);

        // Acquire/verify lease BEFORE mutating activeReflex or calling onSuspend
        const lease = this._ensureLease(hazard);
        if (this.arbiter && !lease?.ok) {
            this._busy = false;
            return { triggered: false, blockedBy: lease?.blockedBy };
        }
        const token = lease?.token ?? 'reflex_engine';

        try {
            if (switchedKind) {
                this._clearMotionControls(token);
                this._retreatDest = null;
                this._lastGoalAt = 0;
            }

            if (prevActive && now - prevActive.startedAt >= this.maxReflexMs && SUSTAINED_REFLEX_KINDS.has(prevActive.kind) && !switchedKind) {
                // Bounded timeout reset so reflex cannot hold control indefinitely if stuck
                this._clearMotionControls(token);
                this._retreatDest = null;
                this._lastGoalAt = 0;
            }

            const startedAt = (!prevActive || switchedKind) ? now : prevActive.startedAt;
            this.activeReflex = { ...hazard, startedAt, lastHazardAt: now };
            if (this.bot) this.bot.hudojnikReflexActive = true;

            if (!prevActive) {
                this.observability?.logEvent?.('reflex_triggered', {
                    kind: hazard.kind,
                    priority: hazard.priority,
                    reason: hazard.reason,
                    entityName: hazard.entity?.name || null,
                    position: hazard.position ? { x: Math.round(hazard.position.x), y: Math.round(hazard.position.y), z: Math.round(hazard.position.z) } : null,
                });
                if (this.onSuspend) {
                    try {
                        await this.onSuspend(hazard);
                    } catch (err) {
                        console.warn('[ReflexEngine] onSuspend error:', err?.message || err);
                    }
                }
            }

            if (this.arbiter && !this.arbiter.isOwner(token)) {
                this._releaseReflexState({ stopMotion: false });
                return { triggered: false, preempted: true };
            }

            if (hazard.kind === 'lava_fire') {
                await this._handleLavaOrFire(token, hazard, now);
            } else if (hazard.kind === 'creeper_evade' || hazard.kind === 'low_health_retreat') {
                await this._handleCreeperEvade(token, hazard, now);
            } else if (hazard.kind === 'drowning_escape') {
                await escapeWater(this.bot, this.arbiter, {
                    maxMs: 3000,
                    priority: MOTION_PRIORITY.REFLEX,
                    leaseToken: this.arbiter ? token : null,
                });
                this._releaseReflexState({ stopMotion: true });
            } else if (hazard.kind === 'fall_recovery') {
                await this._handleFallRecovery(token);
                this._releaseReflexState({ stopMotion: false });
            } else if (hazard.kind === 'hunger_eat') {
                await this._handleEat(token);
                this._releaseReflexState({ stopMotion: false });
            } else if (hazard.kind === 'hostile_defense') {
                await this._handleMeleeDefense(token, hazard.entity);
                this._releaseReflexState({ stopMotion: false });
            }

            return { triggered: true, hazard: hazard.kind, reason: hazard.reason };
        } finally {
            this._busy = false;
        }
    }

    async _handleCreeperEvade(token, hazard, now = Date.now()) {
        const moving = Boolean(this.bot?.pathfinder?.isMoving?.());
        if (this._retreatDest && moving && now - this._lastGoalAt < 650) {
            this.arbiter?.setControlState(token, 'sprint', true) ?? this.bot.setControlState?.('sprint', true);
            return true;
        }
        const dest = findSafeRetreatPoint(this.bot, hazard.position);
        if (!dest) return false;
        this._retreatDest = dest;
        this._lastGoalAt = now;
        const moves = createSafeMovements(this.bot, { allowDig: false, allowParkour: true });
        if (this.arbiter && !this.arbiter.setMovements(token, moves)) return false;
        if (!this.arbiter) this.bot.pathfinder?.setMovements?.(moves);
        if (this.bot.pathfinder?.setGoal) {
            const pfMod = await import('mineflayer-pathfinder');
            const pf = pfMod.default;
            if (this.arbiter && !this.arbiter.isOwner(token)) return false;
            const goal = new pf.goals.GoalNear(dest.x, dest.y, dest.z, 1);
            if (this.arbiter) {
                if (!this.arbiter.setGoal(token, goal, true)) return false;
            } else {
                this.bot.pathfinder.setGoal(goal, true);
            }
        }
        this.arbiter?.setControlState(token, 'sprint', true) ?? this.bot.setControlState?.('sprint', true);
        return true;
    }

    async _handleLavaOrFire(token, hazard, now = Date.now()) {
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
            this._retreatDest = dest;
            this._lastGoalAt = now;
            const pfMod = await import('mineflayer-pathfinder');
            const pf = pfMod.default;
            if (!this.arbiter || this.arbiter.isOwner(token)) {
                this.arbiter?.setMovements(token, createSafeMovements(this.bot, { allowDig: false }));
                this.arbiter?.setGoal(token, new pf.goals.GoalNear(dest.x, dest.y, dest.z, 1), true);
            }
        }
        this.arbiter?.setControlState(token, 'jump', true) ?? this.bot.setControlState?.('jump', true);
    }

    async _handleFallRecovery(token) {
        const items = typeof this.bot?.inventory?.items === 'function' ? this.bot.inventory.items() : [];
        const bucket = items.find((i) => i.name === 'water_bucket');
        if (bucket && typeof this.bot.activateItem === 'function') {
            const below = this.bot.entity.position.floored().offset(0, -1, 0);
            await (this.arbiter ? this.arbiter.lookAt(token, below, true) : this.bot.lookAt?.(below, true));
            const equipped = this.arbiter
                ? await this.arbiter.equip(token, bucket, 'hand')
                : (await this.bot.equip?.(bucket, 'hand'), true);
            if (equipped && (!this.arbiter || this.arbiter.isOwner(token))) {
                await this.bot.activateItem();
            }
        }
    }

    async _handleEat(token) {
        const food = selectBestFood(this.bot);
        if (!food || typeof this.bot?.consume !== 'function') return false;
        this._lastAteAt = Date.now();
        const equipped = this.arbiter
            ? await this.arbiter.equip(token, food, 'hand')
            : (await this.bot.equip?.(food, 'hand'), true);
        if (!equipped || (this.arbiter && !this.arbiter.isOwner(token))) return false;
        await this.bot.consume();
        return true;
    }

    async _handleMeleeDefense(token, entity) {
        if (!entity) return false;
        const items = typeof this.bot?.inventory?.items === 'function' ? this.bot.inventory.items() : [];
        const weapons = items.filter((i) => i.name.endsWith('_sword') || i.name.endsWith('_axe'));
        if (weapons.length > 0) {
            weapons.sort((a, b) => (b.attackDamage || 0) - (a.attackDamage || 0));
            const equipped = this.arbiter
                ? await this.arbiter.equip(token, weapons[0], 'hand')
                : (await this.bot.equip?.(weapons[0], 'hand'), true);
            if (!equipped || (this.arbiter && !this.arbiter.isOwner(token))) return false;
        }
        if (typeof this.bot?.attack === 'function' && (!this.arbiter || this.arbiter.isOwner(token))) {
            await this.bot.attack(entity);
            return true;
        }
        return false;
    }
}
