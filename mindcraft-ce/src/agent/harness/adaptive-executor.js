const GATHER_OUTPUT_MAP = {
    stone: 'cobblestone',
    coal_ore: 'coal',
    deepslate_coal_ore: 'coal',
    iron_ore: 'raw_iron',
    deepslate_iron_ore: 'raw_iron',
    copper_ore: 'raw_copper',
    deepslate_copper_ore: 'raw_copper',
    gold_ore: 'raw_gold',
    deepslate_gold_ore: 'raw_gold',
    diamond_ore: 'diamond',
    deepslate_diamond_ore: 'diamond',
};

const SMELT_OUTPUT_MAP = {
    raw_iron: 'iron_ingot',
    iron_ore: 'iron_ingot',
    deepslate_iron_ore: 'iron_ingot',
    raw_copper: 'copper_ingot',
    copper_ore: 'copper_ingot',
    deepslate_copper_ore: 'copper_ingot',
    raw_gold: 'gold_ingot',
    gold_ore: 'gold_ingot',
    deepslate_gold_ore: 'gold_ingot',
    sand: 'glass',
    cobblestone: 'stone',
    oak_log: 'charcoal',
    birch_log: 'charcoal',
    spruce_log: 'charcoal',
    beef: 'cooked_beef',
    porkchop: 'cooked_porkchop',
    mutton: 'cooked_mutton',
    chicken: 'cooked_chicken',
    cod: 'cooked_cod',
    salmon: 'cooked_salmon',
    potato: 'baked_potato',
};

function regionsEqual(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.minX === b.minX && a.maxX === b.maxX
        && a.minZ === b.minZ && a.maxZ === b.maxZ
        && a.dimension === b.dimension;
}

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
        this.longRunningDurationMs = Number.isFinite(options.longRunningDurationMs) ? options.longRunningDurationMs : 1800000;
        this.retryPauseMs = Number.isFinite(options.retryPauseMs) ? options.retryPauseMs : 50;
        this.suspendTimeoutMs = Number.isFinite(options.suspendTimeoutMs) ? options.suspendTimeoutMs : 60000;
        this.persistedTtlMs = Number.isFinite(options.persistedTtlMs) ? options.persistedTtlMs : 30 * 60 * 1000;
        this._legacySuspended = false;
        this._cancelled = false;
        this._suspendWaiters = new Set();
        this._nextRunId = 0;
        this._activeRun = null;
        this._startQueue = Promise.resolve();
        this._pendingManualCount = 0;
        this.activeTask = null;
    }

    get suspended() {
        return this._activeRun ? this._activeRun.suspended : this._legacySuspended;
    }

    set suspended(val) {
        const next = Boolean(val);
        this._legacySuspended = next;
        if (this._activeRun) {
            this._activeRun.suspended = next;
        }
    }

    _wakeWaiters(waiters = this._suspendWaiters) {
        for (const resolve of waiters) resolve();
        waiters.clear();
    }

    suspend(reason = 'reflex') {
        const run = this._activeRun;
        this._legacySuspended = true;
        if (run) run.suspended = true;
        if (this.activeTask) {
            this.activeTask.status = 'suspended';
            this.activeTask.suspendedReason = reason;
            this.taskMemory?.saveTask(this.activeTask);
            this.observability?.logEvent?.('task_suspended', {
                taskId: this.activeTask.taskId,
                runId: run?.runId || null,
                reason,
            });
        }
    }

    resume() {
        const run = this._activeRun;
        this._legacySuspended = false;
        if (run) {
            run.suspended = false;
            this._wakeWaiters(run.suspendWaiters);
        }
        this._wakeWaiters(this._suspendWaiters);

        const aborted = run ? run.aborted : this._cancelled;
        if (this.activeTask && !aborted) {
            this.activeTask.status = 'running';
            this.activeTask.suspendedReason = null;
            this.taskMemory?.saveTask(this.activeTask);
            this.observability?.logEvent?.('task_resumed', {
                taskId: this.activeTask.taskId,
                runId: run?.runId || null,
            });
        }
    }

    cancel(reason = 'cancelled') {
        this._cancelled = true;
        this._legacySuspended = false;
        this._wakeWaiters(this._suspendWaiters);

        const run = this._activeRun;
        if (run) {
            run.cancel(reason);
        }
        if (this.activeTask) {
            this.observability?.logEvent?.('task_cancelled', {
                taskId: this.activeTask.taskId,
                runId: run?.runId || null,
                reason,
            });
            // If activeTask was attached without a running loop (or idle state), clean it up immediately.
            if (!run) {
                const taskId = this.activeTask.taskId;
                this.activeTask = null;
                if (this.reservation && taskId) this.reservation.release(taskId);
                if (this.taskMemory && taskId) {
                    this.taskMemory.completeAndArchive(taskId, { ok: false, status: 'cancelled', summary: 'Задача отменена.' }, this.memoryEngine);
                }
            }
        } else if (!run && this.taskMemory && ['stop_command', 'compound_control', 'voice_stop', 'user_stop'].includes(reason)) {
            const persisted = this.taskMemory.getActiveTask?.();
            if (persisted?.taskId) {
                this.taskMemory.completeAndArchive(
                    persisted.taskId,
                    { ok: false, status: 'cancelled', summary: `Отменено (${reason})` },
                    this.memoryEngine
                );
            }
        }
    }

    async _waitWhileSuspended(run, ctx) {
        if (!run.suspended || run.aborted || ctx?.isAborted?.()) return;
        const deadline = Date.now() + this.suspendTimeoutMs;
        while (run.suspended && !run.aborted && !ctx?.isAborted?.()) {
            const left = deadline - Date.now();
            if (left <= 0) {
                run.suspended = false;
                if (this._activeRun === run) this._legacySuspended = false;
                throw Object.assign(new Error('Задача слишком долго находилась в паузе из-за опасности.'), { code: 'suspend_timeout' });
            }
            await new Promise((resolve) => {
                const done = () => {
                    clearTimeout(timer);
                    run.suspendWaiters.delete(done);
                    resolve();
                };
                const timer = setTimeout(done, Math.min(250, left));
                run.suspendWaiters.add(done);
            });
        }
    }

    _isCountedFrame(frame) {
        if (!frame) return false;
        if (this.skillRegistry?.isCounted?.(frame.skillId, frame.args)) return true;
        return (frame.targetCount || 1) > 1;
    }

    _resolveMaxDurationMs(planResult, stack, ctx = {}) {
        if (Number.isFinite(ctx.maxDurationMs) && ctx.maxDurationMs > 0) return ctx.maxDurationMs;
        if (Number.isFinite(planResult?.maxDurationMs) && planResult.maxDurationMs > 0) return planResult.maxDurationMs;
        const hasLongRunning = (stack || []).some((s) => this.skillRegistry?.get?.(s.skillId)?.longRunning);
        if (hasLongRunning) return Math.max(this.maxDurationMs, this.longRunningDurationMs);
        return this.maxDurationMs;
    }

    _enqueueStart(fn) {
        const next = this._startQueue.then(fn, fn);
        this._startQueue = next.catch(() => {});
        return next;
    }

    async executePlan(taskId, goal, planResult, ctx = {}) {
        if (!planResult?.ok || !Array.isArray(planResult.steps) || planResult.steps.length === 0) {
            return { ok: false, status: 'plan_invalid', reason: planResult?.reason || 'Пустой план.' };
        }

        const priority = ctx.priority || (String(taskId || '').startsWith('island-') ? 'autonomous' : 'manual');
        if (priority === 'manual') this._pendingManualCount++;

        let run;
        try {
            run = await this._enqueueStart(async () => {
                if (priority === 'autonomous' && (this._activeRun?.priority === 'manual' || this._pendingManualCount > 0)) {
                    return null;
                }

                if (this._activeRun) {
                    const prev = this._activeRun;
                    prev.cancel('superseded');
                    if (prev.promise) {
                        await Promise.race([
                            prev.promise.catch(() => {}),
                            new Promise((r) => setTimeout(r, 3000)),
                        ]);
                    }
                }

                if (ctx.isAborted?.()) {
                    return { abortedBeforeStart: true };
                }

                const runId = ++this._nextRunId;
                const initialStack = [...planResult.steps].reverse().map((step, idx) => ({
                    id: `${taskId}:step:${idx}`,
                    skillId: step.skillId,
                    args: { ...(step.args || {}) },
                    targetCount: step.targetCount ?? step.args?.count ?? 1,
                    progress: step.progress ?? 0,
                    idempotentKey: step.idempotentKey || null,
                    requiredTool: step.requiredTool || null,
                    lastAttempt: null,
                }));

                const newRun = {
                    runId,
                    taskId,
                    priority,
                    aborted: false,
                    abortReason: null,
                    suspended: false,
                    suspendWaiters: new Set(),
                    maxDurationMs: this._resolveMaxDurationMs(planResult, initialStack, ctx),
                    startedAt: Date.now(),
                    promise: null,
                    cancel: (reason = 'cancelled') => {
                        if (newRun.aborted) return;
                        newRun.aborted = true;
                        newRun.abortReason = reason;
                        newRun.suspended = false;
                        this._wakeWaiters(newRun.suspendWaiters);
                    },
                };

                this._cancelled = false;
                this._legacySuspended = false;
                this._activeRun = newRun;
                if (this.reservation && planResult.reservations) {
                    this.reservation.reserve(taskId, planResult.reservations);
                }

                const now = Date.now();
                this.activeTask = {
                    taskId,
                    runId,
                    priority,
                    goal,
                    status: 'running',
                    stack: initialStack,
                    tempInfra: [...(planResult.tempInfra || [])],
                    recoveryCount: 0,
                    totalStepsExecuted: 0,
                    signatureCounts: {},
                    meta: ctx.meta ? { ...ctx.meta } : null,
                    createdAt: now,
                    updatedAt: now,
                };
                newRun.promise = this._runActiveTask(newRun, ctx);
                return newRun;
            });
        } finally {
            if (priority === 'manual') this._pendingManualCount = Math.max(0, this._pendingManualCount - 1);
        }

        if (!run) {
            return {
                ok: false,
                status: 'preempted_by_manual',
                reason: 'Выполняется ручное поручение владельца.',
                taskId,
            };
        }
        if (run.abortedBeforeStart) {
            return { ok: false, status: 'cancelled', reason: 'Задача отменена до запуска.', taskId };
        }
        return await run.promise;
    }

    _validatePersistedCompatibility(saved, expectedMeta = null) {
        if (!saved || !Array.isArray(saved.stack) || saved.stack.length === 0) {
            return { ok: false, reason: 'empty_or_invalid' };
        }
        if (!['running', 'suspended'].includes(saved.status)) {
            return { ok: false, reason: `non_resumable_status:${saved.status}` };
        }
        const ageMs = Date.now() - (saved.updatedAt || saved.createdAt || 0);
        if (ageMs > this.persistedTtlMs) {
            return { ok: false, reason: 'expired', archiveStatus: 'expired', archiveSummary: 'Старая незавершённая задача истекла' };
        }
        if (expectedMeta && saved.meta) {
            if (expectedMeta.worldIdentity && saved.meta.worldIdentity && expectedMeta.worldIdentity !== saved.meta.worldIdentity) {
                return { ok: false, reason: 'world_mismatch', archiveStatus: 'invalid_world', archiveSummary: 'Другой мир или сервер' };
            }
            if (expectedMeta.dimension && saved.meta.dimension && expectedMeta.dimension !== saved.meta.dimension) {
                return { ok: false, reason: 'dimension_mismatch' };
            }
            if (expectedMeta.owner && saved.meta.owner && expectedMeta.owner !== saved.meta.owner) {
                return { ok: false, reason: 'owner_mismatch', archiveStatus: 'invalid_owner', archiveSummary: 'Изменился владелец' };
            }
            if (expectedMeta.region && saved.meta.region && !regionsEqual(expectedMeta.region, saved.meta.region)) {
                return { ok: false, reason: 'region_mismatch', archiveStatus: 'invalid_region', archiveSummary: 'Изменилась территория базы' };
            }
        }
        return { ok: true };
    }

    _reconcilePersistedTopFrame(task, world) {
        const stack = task.stack;
        while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            if (frame.idempotentKey && this.taskMemory?.getIdempotentStep(frame.idempotentKey)) {
                frame.lastAttempt = null;
                stack.pop();
                continue;
            }
            const attempt = frame.lastAttempt;
            if (!attempt) break;

            const beforeCounts = attempt.beforeCounts || {};
            const nowCounts = world?.observedFacts?.inventory?.counts || {};

            if (attempt.skillId === 'give_to_player') {
                if (attempt.args?.all) {
                    return {
                        uncertain: true,
                        summary: 'Передача всего инвентаря прервалась при перезапуске; нужна проверка игрока перед повтором.',
                    };
                }
                const itemName = attempt.args?.item;
                const before = itemName ? (beforeCounts[itemName] || 0) : 0;
                const now = itemName ? (nowCounts[itemName] || 0) : 0;
                if (before > now) {
                    return {
                        uncertain: true,
                        summary: `Передача ${itemName} прервалась после списания ${before - now} шт. из инвентаря; повтор без проверки запрещён.`,
                    };
                }
                frame.lastAttempt = null;
                break;
            }

            if (attempt.skillId === 'store_in_chest') {
                const itemName = attempt.args?.item;
                if (itemName) {
                    const before = beforeCounts[itemName] || 0;
                    const now = nowCounts[itemName] || 0;
                    if (before > now) {
                        return {
                            uncertain: true,
                            summary: `Складирование ${itemName} прервалось после списания из инвентаря; проверь сундук.`,
                        };
                    }
                } else {
                    const anyDecreased = Object.entries(beforeCounts).some(([k, v]) => (nowCounts[k] || 0) < v);
                    if (anyDecreased) {
                        return {
                            uncertain: true,
                            summary: 'Складирование прервалось после изменения инвентаря; проверь сундук.',
                        };
                    }
                }
                frame.lastAttempt = null;
                break;
            }

            if (attempt.skillId === 'gather_block' || attempt.skillId === 'craft_item' || attempt.skillId === 'smelt_item') {
                const outItem = attempt.skillId === 'gather_block'
                    ? (GATHER_OUTPUT_MAP[attempt.args?.target] || attempt.args?.target)
                    : (attempt.skillId === 'smelt_item'
                        ? (SMELT_OUTPUT_MAP[attempt.args?.item] || attempt.args?.item)
                        : attempt.args?.item);
                if (outItem) {
                    const gained = Math.max(0, (nowCounts[outItem] || 0) - (beforeCounts[outItem] || 0));
                    if (gained > 0) {
                        frame.progress = Math.min(frame.targetCount || Infinity, (frame.progress || 0) + gained);
                    }
                }
                frame.lastAttempt = null;
                if (frame.progress >= (frame.targetCount || 1)) {
                    if (frame.idempotentKey) {
                        this.taskMemory?.recordIdempotentStep(frame.idempotentKey, task.taskId, { ok: true, reconciled: true });
                    }
                    stack.pop();
                    continue;
                }
                break;
            }

            if (attempt.skillId === 'place_station') {
                const blockName = attempt.args?.block;
                const workstations = world?.observedFacts?.workstations || [];
                if (blockName && workstations.some((w) => w.name === blockName && (w.distance ?? 99) <= 10)) {
                    frame.lastAttempt = null;
                    stack.pop();
                    continue;
                }
                if (blockName && (nowCounts[blockName] || 0) < (beforeCounts[blockName] || 0)) {
                    return {
                        uncertain: true,
                        summary: `Установка ${blockName} прервалась после расхода предмета, блок не подтверждён.`,
                    };
                }
                frame.lastAttempt = null;
                break;
            }

            frame.lastAttempt = null;
            break;
        }
        return { uncertain: false };
    }

    async resumePersistedTask(ctx = {}) {
        if (this._activeRun || this.activeTask || this._pendingManualCount > 0 || ctx.manualActive) return null;
        const saved = this.taskMemory?.getActiveTask?.();
        const check = this._validatePersistedCompatibility(saved, ctx.expectedMeta || null);
        if (!check.ok) {
            if (saved?.taskId && check.archiveStatus) {
                this.taskMemory?.completeAndArchive(
                    saved.taskId,
                    { ok: false, status: check.archiveStatus, summary: check.archiveSummary || check.reason },
                    this.memoryEngine
                );
            }
            return null;
        }

        const world = this.worldEngine?.capture?.() || ctx.world || {};
        const restored = {
            ...saved,
            stack: saved.stack.map((s) => ({ ...s, args: { ...(s.args || {}) } })),
            status: 'running',
            suspendedReason: null,
        };

        const recon = this._reconcilePersistedTopFrame(restored, world);
        if (recon.uncertain) {
            this.observability?.logEvent?.('task_uncertain_after_restart', {
                taskId: restored.taskId,
                goal: restored.goal,
                summary: recon.summary,
            });
            this.taskMemory?.completeAndArchive(
                restored.taskId,
                { ok: false, status: 'uncertain', summary: recon.summary },
                this.memoryEngine
            );
            return { ok: false, status: 'uncertain', summary: recon.summary, taskId: restored.taskId };
        }

        if (restored.stack.length === 0) {
            const summary = `Задача "${restored.goal}" подтверждена после перезапуска.`;
            this.taskMemory?.completeAndArchive(restored.taskId, { ok: true, status: 'completed', summary }, this.memoryEngine);
            return { ok: true, status: 'completed', summary, taskId: restored.taskId };
        }

        const run = await this._enqueueStart(() => {
            if (this._activeRun || this.activeTask || this._pendingManualCount > 0 || ctx.manualActive) return null;
            const runId = ++this._nextRunId;
            const newRun = {
                runId,
                taskId: restored.taskId,
                priority: restored.priority || ctx.priority || 'manual',
                aborted: false,
                abortReason: null,
                suspended: false,
                suspendWaiters: new Set(),
                maxDurationMs: this._resolveMaxDurationMs(null, restored.stack, ctx),
                startedAt: Date.now(),
                promise: null,
                cancel: (reason = 'cancelled') => {
                    if (newRun.aborted) return;
                    newRun.aborted = true;
                    newRun.abortReason = reason;
                    newRun.suspended = false;
                    this._wakeWaiters(newRun.suspendWaiters);
                },
            };
            this._cancelled = false;
            this._legacySuspended = false;
            this._activeRun = newRun;
            restored.runId = runId;
            this.activeTask = restored;
            this.taskMemory?.saveTask(this.activeTask);
            this.observability?.logEvent?.('task_restored', {
                taskId: restored.taskId,
                runId,
                goal: restored.goal,
                remainingFrames: restored.stack.length,
            });
            newRun.promise = this._runActiveTask(newRun, ctx);
            return newRun;
        });

        if (!run) return null;
        return await run.promise;
    }

    async _runActiveTask(run, ctx = {}) {
        const task = this.activeTask;
        const taskId = task.taskId;
        const goal = task.goal;
        this.taskMemory?.saveTask(task);
        this.observability?.logEvent?.('task_started', { taskId, runId: run.runId, goal, steps: task.stack.length });

        const execCtx = {
            ...ctx,
            runId: run.runId,
            isAborted: () => Boolean(run.aborted || ctx.isAborted?.()),
        };

        try {
            while (task.stack.length > 0) {
                if (execCtx.isAborted()) {
                    return this._finish(run, task, false, 'cancelled', 'Задача отменена.');
                }
                if (run.suspended) {
                    await this._waitWhileSuspended(run, execCtx);
                    if (execCtx.isAborted()) {
                        return this._finish(run, task, false, 'cancelled', 'Задача отменена во время паузы.');
                    }
                }
                if (Date.now() - run.startedAt > run.maxDurationMs) {
                    return this._finish(run, task, false, 'timeout', 'Превышен общий бюджет времени задачи.');
                }
                if (task.totalStepsExecuted >= this.maxTotalSteps) {
                    return this._finish(run, task, false, 'step_limit', 'Превышен лимит шагов плана (защита от зацикливания).');
                }

                const frame = task.stack[task.stack.length - 1];
                const world = this.worldEngine?.capture?.() || execCtx.world || {};

                if (frame.idempotentKey && this.taskMemory?.getIdempotentStep(frame.idempotentKey)) {
                    task.stack.pop();
                    this.taskMemory.saveTask(task);
                    continue;
                }

                const isCounted = this._isCountedFrame(frame);
                const remaining = Math.max(1, (frame.targetCount || 1) - (frame.progress || 0));
                const execArgs = { ...frame.args };
                if (isCounted || frame.targetCount > 1) {
                    execArgs.count = remaining;
                }

                const invCounts = world?.observedFacts?.inventory?.counts || {};
                const sig = `${frame.skillId}:${execArgs.target || execArgs.item || ''}:${frame.progress || 0}:${remaining}:${Object.keys(invCounts).length}`;
                task.signatureCounts[sig] = (task.signatureCounts[sig] || 0) + 1;
                if (task.signatureCounts[sig] > 3) {
                    return this._finish(run, task, false, 'cycle_detected', `Обнаружен повтор шага "${frame.skillId}" без прогресса.`);
                }

                // Persist pre-step intent snapshot before mutating world/inventory
                frame.lastAttempt = {
                    at: Date.now(),
                    skillId: frame.skillId,
                    args: { ...execArgs },
                    beforeCounts: { ...invCounts },
                };
                task.totalStepsExecuted++;
                this.taskMemory?.saveTask(task);

                const res = await this.skillRegistry.invoke(frame.skillId, { ...execCtx, world, taskId, frame }, execArgs);

                if (execCtx.isAborted()) {
                    return this._finish(run, task, false, 'cancelled', 'Задача отменена.');
                }

                // Centralize result accounting ONCE per skill call before any suspend wait
                const rawGained = Number.isFinite(res?.progressCount) && res.progressCount > 0 ? res.progressCount : 0;
                if (rawGained > 0) {
                    frame.progress = Math.min(frame.targetCount || Infinity, (frame.progress || 0) + rawGained);
                }
                frame.lastAttempt = null;
                this.taskMemory?.saveTask(task);

                if (run.suspended) {
                    await this._waitWhileSuspended(run, execCtx);
                    if (execCtx.isAborted()) {
                        return this._finish(run, task, false, 'cancelled', 'Задача отменена во время паузы.');
                    }
                    if (!res?.ok && (res?.status === 'preempted' || res?.status === 'interrupted' || res?.reason === 'motion_preempted' || res?.reason === 'arbiter_blocked')) {
                        task.signatureCounts[sig] = Math.max(0, (task.signatureCounts[sig] || 1) - 1);
                        continue;
                    }
                }

                const hasConfirmedProgress = Number.isFinite(res?.progressCount) && res.progressCount >= 0;
                const targetDone = isCounted
                    ? (hasConfirmedProgress && frame.progress >= (frame.targetCount || 1))
                    : Boolean(res?.ok);

                if (res?.ok && targetDone) {
                    if (frame.idempotentKey) {
                        this.taskMemory?.recordIdempotentStep(frame.idempotentKey, taskId, res);
                    }
                    task.stack.pop();
                    this.taskMemory?.saveTask(task);
                    continue;
                }

                if (res?.ok && isCounted && !targetDone) {
                    if (rawGained > 0 && frame.progress < (frame.targetCount || 1)) {
                        continue;
                    }
                    // Counted skill claimed ok without valid progressCount -> fail/replan, never falsely complete
                    res.ok = false;
                    res.status = 'unconfirmed_progress';
                    res.reason = res.reason || 'Количественный навык не подтвердил progressCount.';
                }

                if (task.recoveryCount >= this.maxRecoveryAttempts) {
                    return this._finish(run, task, false, 'recovery_limit', res?.reason || 'Исчерпаны попытки восстановления.');
                }

                const freshWorld = this.worldEngine?.capture?.() || world;
                const replan = this.planner?.replanOnFailure(frame, res, freshWorld, this.reservation);
                if (!replan?.ok || !replan.recoverySteps?.length) {
                    return this._finish(run, task, false, res?.status || 'failed', replan?.reason || res?.reason || 'Шаг не выполнен.');
                }

                if (task.stack.length + replan.recoverySteps.length > this.maxStackDepth) {
                    return this._finish(run, task, false, 'stack_depth_limit', 'Слишком глубокая цепочка подзадач.');
                }

                task.recoveryCount++;
                if (Array.isArray(replan.tempInfra)) {
                    for (const infra of replan.tempInfra) {
                        if (!task.tempInfra.includes(infra)) task.tempInfra.push(infra);
                    }
                }
                for (let i = replan.recoverySteps.length - 1; i >= 0; i--) {
                    const sub = replan.recoverySteps[i];
                    task.stack.push({
                        id: `${taskId}:rec:${task.recoveryCount}:${i}`,
                        skillId: sub.skillId,
                        args: { ...(sub.args || {}) },
                        targetCount: sub.targetCount ?? sub.args?.count ?? 1,
                        progress: 0,
                        idempotentKey: sub.idempotentKey || null,
                        lastAttempt: null,
                    });
                }
                this.taskMemory?.saveTask(task);
                this.observability?.logEvent?.('subtask_pushed', {
                    taskId,
                    runId: run.runId,
                    reason: replan.reason,
                    recoveryCount: task.recoveryCount,
                    remainingAfterRecovery: (frame.targetCount || 1) - (frame.progress || 0),
                });
                if (this.retryPauseMs > 0) {
                    await new Promise((r) => setTimeout(r, this.retryPauseMs));
                }
            }

            if (execCtx.isAborted()) {
                return this._finish(run, task, false, 'cancelled', 'Задача отменена.');
            }
            await this._cleanupTempInfra(task, execCtx);
            return this._finish(run, task, true, 'completed', `Задача "${goal}" выполнена.`);
        } catch (err) {
            return this._finish(run, task, false, err?.code || 'error', err?.message || String(err));
        }
    }

    async _cleanupTempInfra(task, ctx) {
        if (!task?.tempInfra?.length || !this.skillRegistry?.has('pickup_station')) return;
        for (const block of task.tempInfra) {
            if (ctx?.isAborted?.()) break;
            try {
                await this.skillRegistry.invoke('pickup_station', ctx, { block });
            } catch {
                // Best-effort cleanup
            }
        }
    }

    _finish(run, task, ok, status, summary) {
        const taskId = task?.taskId;
        this.observability?.logEvent?.(ok ? 'task_completed' : 'task_failed', {
            taskId,
            runId: run?.runId || null,
            status,
            summary,
        });
        if (this.reservation && taskId) {
            this.reservation.release(taskId);
        }
        if (this.taskMemory && taskId) {
            this.taskMemory.completeAndArchive(taskId, { ok, status, summary }, this.memoryEngine);
        }
        // Only clear shared executor state if this run is STILL the current active run!
        if (this._activeRun === run) {
            this._activeRun = null;
            this._legacySuspended = false;
            if (this.activeTask === task) {
                this.activeTask = null;
            }
        }
        return { ok, status, summary, taskId, runId: run?.runId || null };
    }
}
