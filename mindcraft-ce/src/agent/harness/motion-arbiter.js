export const MOTION_PRIORITY = {
    IDLE: 10,
    AUTONOMOUS: 30,
    TASK: 50,
    MANUAL: 70,
    REFLEX: 95,
    EMERGENCY_STOP: 100,
};

export class MotionArbiter {
    constructor(bot) {
        this.bot = bot;
        this.activeLease = null;
        this.preemptCount = 0;
        this._nextToken = 1;
        this._epoch = 1;
        this._attachedBots = new WeakMap();
    }

    attachBot(bot) {
        this.bot = bot;
        if (!bot || this._attachedBots.has(bot)) return;
        const onDeath = () => this.stopAll('bot_death');
        const onEnd = () => this.stopAll('bot_end');
        this._attachedBots.set(bot, { onDeath, onEnd });
        if (typeof bot.on === 'function') {
            bot.on('death', onDeath);
            bot.on('end', onEnd);
        }
    }

    detachBot(bot = this.bot) {
        if (!bot) return;
        const handlers = this._attachedBots.get(bot);
        if (!handlers) return;
        this._attachedBots.delete(bot);
        if (typeof bot.off === 'function') {
            bot.off('death', handlers.onDeath);
            bot.off('end', handlers.onEnd);
        } else if (typeof bot.removeListener === 'function') {
            bot.removeListener('death', handlers.onDeath);
            bot.removeListener('end', handlers.onEnd);
        }
    }

    acquire(owner, priority = MOTION_PRIORITY.TASK, reason = '', options = {}) {
        const current = this.activeLease;
        if (current && priority < current.priority) {
            return {
                ok: false,
                blockedBy: {
                    owner: current.owner,
                    priority: current.priority,
                    reason: current.reason,
                },
            };
        }

        if (current && current.owner !== owner) {
            this.preemptCount++;
            try {
                current.onPreempt?.(owner, priority, reason);
            } catch (err) {
                console.warn('[MotionArbiter] onPreempt failed:', err?.message || err);
            }
            this._haltLowLevel();
        } else if (current && options.resetMotion) {
            this._haltLowLevel();
        }

        const token = this._nextToken++;
        const epoch = this._epoch;
        const lease = {
            token,
            epoch,
            owner,
            priority,
            reason,
            acquiredAt: Date.now(),
            onPreempt: typeof options.onPreempt === 'function' ? options.onPreempt : null,
            release: () => this.release(token),
        };
        this.activeLease = lease;
        return { ok: true, lease, token, release: lease.release };
    }

    release(tokenOrOwner) {
        if (!this.activeLease || tokenOrOwner == null) return false;
        const matches = typeof tokenOrOwner === 'number'
            ? (this.activeLease.token === tokenOrOwner && this.activeLease.epoch === this._epoch)
            : this.activeLease.owner === tokenOrOwner;
        if (!matches) return false;
        this.activeLease = null;
        return true;
    }

    isOwner(tokenOrOwner) {
        if (!this.activeLease || tokenOrOwner == null) return false;
        if (this.activeLease.epoch !== this._epoch) return false;
        return typeof tokenOrOwner === 'number'
            ? this.activeLease.token === tokenOrOwner
            : this.activeLease.owner === tokenOrOwner;
    }

    assertOwner(tokenOrOwner) {
        if (!this.isOwner(tokenOrOwner)) {
            const err = new Error('Motion lease is missing, released, or preempted');
            err.code = 'motion_preempted';
            throw err;
        }
    }

    isIdleAllowed() {
        if (this.activeLease && this.activeLease.priority > MOTION_PRIORITY.IDLE) {
            return false;
        }
        if (this.bot?.pathfinder?.isMoving?.()) return false;
        return true;
    }

    setMovements(tokenOrOwner, movements) {
        if (!this.isOwner(tokenOrOwner)) return false;
        this.bot?.pathfinder?.setMovements?.(movements);
        return true;
    }

    setGoal(tokenOrOwner, goal, dynamic = false) {
        if (!this.isOwner(tokenOrOwner)) return false;
        this.bot?.pathfinder?.setGoal?.(goal, dynamic);
        return true;
    }

    async goto(tokenOrOwner, goal) {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.pathfinder?.goto !== 'function') return false;
        await this.bot.pathfinder.goto(goal);
        return this.isOwner(tokenOrOwner);
    }

    async look(tokenOrOwner, yaw, pitch, force = false) {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.look !== 'function') return false;
        await this.bot.look(yaw, pitch, force);
        return this.isOwner(tokenOrOwner);
    }

    async lookAt(tokenOrOwner, point, force = false) {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.lookAt !== 'function' || !point) return false;
        await this.bot.lookAt(point, force);
        return this.isOwner(tokenOrOwner);
    }

    setControlState(tokenOrOwner, control, state) {
        if (!this.isOwner(tokenOrOwner)) return false;
        this.bot?.setControlState?.(control, Boolean(state));
        return true;
    }

    clearControls(tokenOrOwner = null) {
        if (tokenOrOwner != null && !this.isOwner(tokenOrOwner)) return false;
        this.bot?.clearControlStates?.();
        return true;
    }

    async equip(tokenOrOwner, item, destination = 'hand') {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.equip !== 'function' || !item) return false;
        await this.bot.equip(item, destination);
        return this.isOwner(tokenOrOwner);
    }

    async dig(tokenOrOwner, block, forceLook = true, digFace = 'raycast') {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.dig !== 'function' || !block) return false;
        await this.bot.dig(block, forceLook, digFace);
        return this.isOwner(tokenOrOwner);
    }

    async placeBlock(tokenOrOwner, refBlock, faceVec) {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.placeBlock !== 'function' || !refBlock || !faceVec) return false;
        await this.bot.placeBlock(refBlock, faceVec);
        return this.isOwner(tokenOrOwner);
    }

    pvpAttack(tokenOrOwner, entity) {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.pvp?.attack !== 'function' || !entity) return false;
        this.bot.pvp.attack(entity);
        return true;
    }

    pvpStop(tokenOrOwner = null) {
        if (tokenOrOwner != null && !this.isOwner(tokenOrOwner)) return false;
        this.bot?.pvp?.stop?.();
        return true;
    }

    stopAll(reason = 'stop') {
        const prev = this.activeLease;
        this.activeLease = null;
        this._epoch++;
        if (prev?.onPreempt) {
            try {
                prev.onPreempt('emergency_stop', MOTION_PRIORITY.EMERGENCY_STOP, reason);
            } catch (err) {
                console.warn('[MotionArbiter] stop onPreempt failed:', err?.message || err);
            }
        }
        this._haltLowLevel();
        return true;
    }

    _haltLowLevel() {
        const safeCall = (fn) => {
            try {
                const res = fn();
                if (res && typeof res.then === 'function') {
                    res.catch(() => {});
                }
            } catch {
                // Ignore absent or mock stop gaps
            }
        };
        safeCall(() => this.bot?.stopDigging?.());
        safeCall(() => this.bot?.stopFishing?.());
        safeCall(() => this.bot?.collectBlock?.cancelTask?.());
        safeCall(() => this.bot?.pathfinder?.stop?.());
        safeCall(() => this.bot?.pathfinder?.setGoal?.(null));
        safeCall(() => this.bot?.pvp?.stop?.());
        safeCall(() => this.bot?.clearControlStates?.());
        safeCall(() => (this.bot?.currentWindow ? this.bot?.closeWindow?.(this.bot.currentWindow) : null));
    }

    getStatus() {
        const l = this.activeLease;
        return {
            owner: l?.owner || null,
            priority: l?.priority || 0,
            reason: l?.reason || null,
            sinceMs: l ? Date.now() - l.acquiredAt : 0,
            moving: Boolean(this.bot?.pathfinder?.isMoving?.()),
            preemptCount: this.preemptCount,
        };
    }
}
