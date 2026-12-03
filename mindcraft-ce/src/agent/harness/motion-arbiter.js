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
        const lease = {
            token,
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
        if (!this.activeLease) return false;
        const matches = typeof tokenOrOwner === 'number'
            ? this.activeLease.token === tokenOrOwner
            : this.activeLease.owner === tokenOrOwner;
        if (!matches) return false;
        this.activeLease = null;
        return true;
    }

    isOwner(tokenOrOwner) {
        if (!this.activeLease) return true;
        return typeof tokenOrOwner === 'number'
            ? this.activeLease.token === tokenOrOwner
            : this.activeLease.owner === tokenOrOwner;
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
        return true;
    }

    async lookAt(tokenOrOwner, point, force = false) {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.lookAt !== 'function' || !point) return false;
        await this.bot.lookAt(point, force);
        return true;
    }

    setControlState(tokenOrOwner, control, state) {
        if (!this.isOwner(tokenOrOwner)) return false;
        this.bot?.setControlState?.(control, Boolean(state));
        return true;
    }

    clearControls(tokenOrOwner) {
        if (tokenOrOwner != null && !this.isOwner(tokenOrOwner)) return false;
        this.bot?.clearControlStates?.();
        return true;
    }

    async equip(tokenOrOwner, item, destination = 'hand') {
        if (!this.isOwner(tokenOrOwner)) return false;
        if (typeof this.bot?.equip !== 'function' || !item) return false;
        await this.bot.equip(item, destination);
        return true;
    }

    stopAll(reason = 'stop') {
        const prev = this.activeLease;
        this.activeLease = null;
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
        try {
            this.bot?.pathfinder?.stop?.();
        } catch {
            // Mock bots may omit stop implementation details
        }
        try {
            this.bot?.pvp?.stop?.();
        } catch {
            // Ignore absent pvp plugin
        }
        try {
            this.bot?.clearControlStates?.();
        } catch {
            // Ignore absent control states
        }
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
