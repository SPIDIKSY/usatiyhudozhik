export class AdaptiveExecutor {
    constructor(options = {}) {
        this.skillRegistry = options.skillRegistry;
        this.planner = options.planner;
        this.worldEngine = options.worldEngine;
        this.taskMemory = options.taskMemory || null;
        this.memoryEngine = options.memoryEngine || null;
        this.reservation = options.reservation || null;
        this.observability = options.observability || null;
        this.maxStackDepth = Number.isFinite(options.maxStackDepth) ? options.maxStackDepth : 16;
        this.maxRecoveryAttempts = Number.isFinite(options.maxRecoveryAttempts) ? options.maxRecoveryAttempts : 4;
        this.maxTotalSteps = Number.isFinite(options.maxTotalSteps) ? options.maxTotalSteps : 32;
        this.maxDurationMs = Number.isFinite(options.maxDurationMs) ? options.maxDurationMs : 300000;
        this.retryPauseMs = Number.isFinite(options.retryPauseMs) ? options.retryPauseMs : 50;
        this.suspendTimeoutMs = Number.isFinite(options.suspendTimeoutMs) ? options.suspendTimeoutMs : 60000;
        this.suspended = false;
        this._cancelled = false;
        this._suspendWaiters = new Set();
        this.activeTask = null;
    }

    _wakeWaiters() {
        for (const resolve of this._suspendWaiters) resolve();
        this._suspendWaiters.clear();
    }

    suspend(reason = 'reflex') {
        this.suspended = true;
        if (this.activeTask) {
            this.activeTask.status = 'suspended';
            this.activeTask.suspendedReason = reason;
            this.taskMemory?.saveTask(this.activeTask);
            this.observability?.logEvent?.('task_suspended', { taskId: this.activeTask.taskId, reason });
        }
    }

    resume() {
        this.suspended = false;
        if (this.activeTask && !this._cancelled) {
            this.activeTask.status = 'running';
            this.activeTask.suspendedReason = null;
            this.taskMemory?.saveTask(this.activeTask);
            this.observability?.logEvent?.('task_resumed', { taskId: this.activeTask.taskId });
        }
        this._wakeWaiters();
    }

    cancel(reason = 'cancelled') {
        this._cancelled = true;
        this.suspended = false;
        this._wakeWaiters();
        if (this.activeTask) {
            this.observability?.logEvent?.('task_cancelled', { taskId: this.activeTask.taskId, reason });
        }
    }

    async _waitWhileSuspended(ctx) {
        if (!this.suspended || this._cancelled || ctx?.isAborted?.()) return;
        const deadline = Date.now() + this.suspendTimeoutMs;
        while (this.suspended && !this._cancelled && !ctx?.isAborted?.()) {
            const left = deadline - Date.now();
            if (left <= 0) {
                this.suspended = false;
                throw Object.assign(new Error('Задача слишком долго находилась в паузе из-за опасности.'), { code: 'suspend_timeout' });
            }
            await new Promise((resolve) => {
                const timer = setTimeout(() => {
                    this._suspendWaiters.delete(done);
                    resolve();
                }, Math.min(250, left));
                const done = () => {
                    clearTimeout(timer);
                    this._suspendWaiters.delete(done);
                    resolve();
                };
                this._suspendWaiters.add(done);
            });
        }
    }

    async executePlan(taskId, goal, planResult, ctx = {}) {
        if (!planResult?.ok || !Array.isArray(planResult.steps) || planResult.steps.length === 0) {
            return { ok: false, status: 'plan_invalid', reason: planResult?.reason || 'Пустой план.' };
        }

        this._cancelled = false;
        this.suspended = false;
        if (this.reservation && planResult.reservations) {
            this.reservation.reserve(taskId, planResult.reservations);
        }

        const initialStack = [...planResult.steps].reverse().map((step, idx) => ({
            id: `${taskId}:step:${idx}`,
            skillId: step.skillId,
            args: { ...(step.args || {}) },
            targetCount: step.targetCount ?? step.args?.count ?? 1,
            progress: step.progress ?? 0,
            idempotentKey: step.idempotentKey || null,
            requiredTool: step.requiredTool || null,
        }));

        this.activeTask = {
            taskId,
            goal,
            status: 'running',
            stack: initialStack,
            tempInfra: [...(planResult.tempInfra || [])],
            recoveryCount: 0,
            totalStepsExecuted: 0,
            signatureCounts: {},
            createdAt: Date.now(),
        };
        return await this._runActiveTask(ctx);
    }

    async resumePersistedTask(ctx = {}) {
        if (this.activeTask) return null;
        const saved = this.taskMemory?.getActiveTask?.();
        if (!saved || !Array.isArray(saved.stack) || saved.stack.length === 0) return null;
        if (Date.now() - (saved.updatedAt || saved.createdAt || 0) > 30 * 60 * 1000) {
            this.taskMemory?.completeAndArchive(saved.taskId, { ok: false, status: 'expired', summary: 'Старая незавершённая задача истекла' }, this.memoryEngine);
            return null;
        }
        this._cancelled = false;
        this.suspended = false;
        this.activeTask = {
            ...saved,
            status: 'running',
            suspendedReason: null,
            createdAt: Date.now(),
        };
        this.taskMemory?.saveTask(this.activeTask);
        this.observability?.logEvent?.('task_restored', { taskId: saved.taskId, goal: saved.goal, remainingFrames: saved.stack.length });
        return await this._runActiveTask(ctx);
    }

    async _runActiveTask(ctx = {}) {
        const taskId = this.activeTask.taskId;
        const goal = this.activeTask.goal;
        this.taskMemory?.saveTask(this.activeTask);
        this.observability?.logEvent?.('task_started', { taskId, goal, steps: this.activeTask.stack.length });

        const execCtx = {
            ...ctx,
            isAborted: () => Boolean(this._cancelled || ctx.isAborted?.()),
        };

        try {
            while (this.activeTask.stack.length > 0) {
                if (execCtx.isAborted()) {
                    return this._finish(false, 'cancelled', 'Задача отменена.');
                }
                if (this.suspended) {
                    await this._waitWhileSuspended(execCtx);
                    if (execCtx.isAborted()) {
                        return this._finish(false, 'cancelled', 'Задача отменена во время паузы.');
                    }
                }
                if (Date.now() - this.activeTask.createdAt > this.maxDurationMs) {
                    return this._finish(false, 'timeout', 'Превышен общий бюджет времени задачи.');
                }
                if (this.activeTask.totalStepsExecuted >= this.maxTotalSteps) {
                    return this._finish(false, 'step_limit', 'Превышен лимит шагов плана (защита от зацикливания).');
                }

                const frame = this.activeTask.stack[this.activeTask.stack.length - 1];
                const world = this.worldEngine?.capture?.() || execCtx.world || {};

                // Idempotent step check (e.g., avoid duplicate give after restart)
                if (frame.idempotentKey && this.taskMemory?.getIdempotentStep(frame.idempotentKey)) {
                    this.activeTask.stack.pop();
                    this.taskMemory.saveTask(this.activeTask);
                    continue;
                }

                // Compute remaining count for partial progress frames (e.g., 12/32 mined before pickaxe broke)
                const remaining = Math.max(1, (frame.targetCount || 1) - (frame.progress || 0));
                const execArgs = { ...frame.args };
                if (frame.targetCount > 1 || frame.skillId === 'gather_block') {
                    execArgs.count = remaining;
                }

                const invCounts = world?.observedFacts?.inventory?.counts || {};
                const sig = `${frame.skillId}:${execArgs.target || execArgs.item || ''}:${frame.progress || 0}:${remaining}:${Object.keys(invCounts).length}`;
                this.activeTask.signatureCounts[sig] = (this.activeTask.signatureCounts[sig] || 0) + 1;
                if (this.activeTask.signatureCounts[sig] > 3) {
                    return this._finish(false, 'cycle_detected', `Обнаружен повтор шага "${frame.skillId}" без прогресса.`);
                }

                this.activeTask.totalStepsExecuted++;
                const res = await this.skillRegistry.invoke(frame.skillId, { ...execCtx, world, taskId, frame }, execArgs);

                if (execCtx.isAborted()) {
                    return this._finish(false, 'cancelled', 'Задача отменена.');
                }

                if (this.suspended) {
                    if (Number.isFinite(res.progressCount) && res.progressCount > 0) {
                        frame.progress = Math.min(frame.targetCount || Infinity, (frame.progress || 0) + res.progressCount);
                        this.taskMemory?.saveTask(this.activeTask);
                    }
                    await this._waitWhileSuspended(execCtx);
                    if (execCtx.isAborted()) {
                        return this._finish(false, 'cancelled', 'Задача отменена.');
                    }
                    if ((frame.targetCount || 1) > 1 && (frame.progress || 0) < frame.targetCount) {
                        continue;
                    }
                }

                const gained = Number.isFinite(res.progressCount) && res.progressCount > 0 ? res.progressCount : 0;
                if (gained > 0) {
                    frame.progress = Math.min(frame.targetCount || Infinity, (frame.progress || 0) + gained);
                }

                const counted = (frame.targetCount || 1) > 1 || frame.skillId === 'gather_block';
                const targetDone = !counted || (frame.progress >= frame.targetCount) || (res.ok && res.progressCount === undefined);

                if (res.ok && targetDone) {
                    if (frame.idempotentKey) {
                        this.taskMemory?.recordIdempotentStep(frame.idempotentKey, taskId, res);
                    }
                    this.activeTask.stack.pop();
                    this.taskMemory?.saveTask(this.activeTask);
                    continue;
                }

                if (res.ok && !targetDone) {
                    if (gained > 0) {
                        this.taskMemory?.saveTask(this.activeTask);
                        continue;
                    }
                    // Reported ok on a counted step with zero progress: treat as failed so we don't loop infinitely
                }

                // Attempt reactive recovery (e.g., broken pickaxe -> use spare or craft pickaxe -> resume remaining 20)
                if (this.activeTask.recoveryCount >= this.maxRecoveryAttempts) {
                    return this._finish(false, 'recovery_limit', res.reason || 'Исчерпаны попытки восстановления.');
                }

                const freshWorld = this.worldEngine?.capture?.() || world;
                const replan = this.planner?.replanOnFailure(frame, res, freshWorld, this.reservation);
                if (!replan?.ok || !replan.recoverySteps?.length) {
                    return this._finish(false, res.status || 'failed', replan?.reason || res.reason || 'Шаг не выполнен.');
                }

                if (this.activeTask.stack.length + replan.recoverySteps.length > this.maxStackDepth) {
                    return this._finish(false, 'stack_depth_limit', 'Слишком глубокая цепочка подзадач.');
                }

                this.activeTask.recoveryCount++;
                if (Array.isArray(replan.tempInfra)) {
                    for (const infra of replan.tempInfra) {
                        if (!this.activeTask.tempInfra.includes(infra)) this.activeTask.tempInfra.push(infra);
                    }
                }
                for (let i = replan.recoverySteps.length - 1; i >= 0; i--) {
                    const sub = replan.recoverySteps[i];
                    this.activeTask.stack.push({
                        id: `${taskId}:rec:${this.activeTask.recoveryCount}:${i}`,
                        skillId: sub.skillId,
                        args: { ...(sub.args || {}) },
                        targetCount: sub.targetCount ?? sub.args?.count ?? 1,
                        progress: 0,
                        idempotentKey: sub.idempotentKey || null,
                    });
                }
                this.taskMemory?.saveTask(this.activeTask);
                this.observability?.logEvent?.('subtask_pushed', {
                    taskId,
                    reason: replan.reason,
                    recoveryCount: this.activeTask.recoveryCount,
                    remainingAfterRecovery: (frame.targetCount || 1) - (frame.progress || 0),
                });
                if (this.retryPauseMs > 0) {
                    await new Promise((r) => setTimeout(r, this.retryPauseMs));
                }
            }

            await this._cleanupTempInfra(execCtx);
            return this._finish(true, 'completed', `Задача "${goal}" выполнена.`);
        } catch (err) {
            return this._finish(false, err?.code || 'error', err?.message || String(err));
        }
    }

    async _cleanupTempInfra(ctx) {
        if (!this.activeTask?.tempInfra?.length || !this.skillRegistry?.has('pickup_station')) return;
        for (const block of this.activeTask.tempInfra) {
            try {
                await this.skillRegistry.invoke('pickup_station', ctx, { block });
            } catch {
                // Best-effort cleanup
            }
        }
    }

    _finish(ok, status, summary) {
        const taskId = this.activeTask?.taskId;
        this.observability?.logEvent?.(ok ? 'task_completed' : 'task_failed', { taskId, status, summary });
        if (this.reservation && taskId) {
            this.reservation.release(taskId);
        }
        if (this.taskMemory && taskId) {
            this.taskMemory.completeAndArchive(taskId, { ok, status, summary }, this.memoryEngine);
        }
        this.activeTask = null;
        return { ok, status, summary, taskId };
    }
}
