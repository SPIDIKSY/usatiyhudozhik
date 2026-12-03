import { PreparationEngine, requiredToolForTarget, getBestCarriedTool } from './preparation.js';

export class HybridPlanner {
    constructor(options = {}) {
        this.preparation = options.preparation || new PreparationEngine();
        this.assetRegistry = options.assetRegistry || null;
        this.experienceEngine = options.experienceEngine || null;
    }

    /**
     * Build a structured plan combining HTN scenarios, AssetRegistry checks, and GOAP readiness.
     */
    plan(goalSpec, worldSnapshot, reservation = null) {
        const type = goalSpec?.type || 'generic';
        const steps = [];
        const tempInfra = [];
        const notes = [];
        const reservations = {};

        if (type === 'build_house' || type === 'build_shelter') {
            const dim = worldSnapshot?.observedFacts?.dimension || 'overworld';
            const existing = this.assetRegistry?.findNearestAsset?.('house', worldSnapshot?.observedFacts?.position, dim)
                || this.assetRegistry?.findNearestAsset?.('shelter', worldSnapshot?.observedFacts?.position, dim);
            if (existing && existing.status === 'unverified_unloaded') {
                steps.push({ skillId: 'navigate_to', args: { x: existing.x, y: existing.y, z: existing.z, targetName: existing.name } });
                steps.push({ skillId: 'inspect_asset', args: { assetKey: existing.assetKey } });
                notes.push('Сначала проверяем уже известный дом вместо постройки дубля.');
                return { ok: true, strategy: 'htn_verify_existing', steps, tempInfra, reservations, notes };
            }
            if (existing && existing.status === 'needs_repair') {
                steps.push({ skillId: 'navigate_to', args: { x: existing.x, y: existing.y, z: existing.z } });
                steps.push({ skillId: 'build_shelter', args: { mode: 'repair', assetKey: existing.assetKey } });
                notes.push('Обнаружено повреждение существующего дома — режим ремонта.');
                return { ok: true, strategy: 'htn_repair', steps, tempInfra, reservations, notes };
            }
            if (existing && existing.status === 'verified' && !goalSpec.forceNew) {
                steps.push({ skillId: 'inspect_asset', args: { assetKey: existing.assetKey } });
                notes.push('У дома уже есть подтверждённая запись в реестре — дубликат не нужен.');
                return { ok: true, strategy: 'htn_already_exists', steps, tempInfra, reservations, notes };
            }
            const counts = worldSnapshot?.observedFacts?.inventory?.counts || {};
            const planks = Object.entries(counts)
                .filter(([n]) => n.endsWith('_planks'))
                .reduce((acc, [, v]) => acc + v, 0);
            if (planks < 32) {
                const needLogs = Math.ceil((32 - planks) / 4);
                steps.push({ skillId: 'gather_block', args: { target: 'oak_log', count: needLogs }, targetCount: needLogs });
                steps.push({ skillId: 'craft_item', args: { item: 'oak_planks', count: 32 - planks }, targetCount: 32 - planks });
            }
            reservations.oak_planks = 32;
            steps.push({ skillId: 'build_shelter', args: { mode: 'create', name: goalSpec.name || 'Дом художника' } });
            return { ok: true, strategy: 'htn_build_new', steps, tempInfra, reservations, notes };
        }

        if (type === 'gather') {
            const target = goalSpec.target;
            const count = Math.max(1, Number(goalSpec.count) || 1);
            const prep = this.preparation.assess({ target }, worldSnapshot, reservation, goalSpec.taskId || 'gather');
            if (prep.missingBlockers.length > 0) {
                return { ok: false, strategy: 'goap_blocked', reason: prep.missingBlockers.join('; '), steps: [], tempInfra, reservations };
            }
            steps.push(...prep.prepSteps);
            tempInfra.push(...prep.tempInfra);
            steps.push({
                skillId: 'gather_block',
                args: { target, count },
                targetCount: count,
                progress: 0,
                requiredTool: requiredToolForTarget(target),
            });
            if (goalSpec.giveTo) {
                steps.push({
                    skillId: 'give_to_player',
                    args: { player: goalSpec.giveTo, item: goalSpec.outputItem || target, count },
                    targetCount: count,
                    idempotentKey: `give:${goalSpec.taskId || target}:${goalSpec.giveTo}:${goalSpec.outputItem || target}:${count}`,
                });
            }
            return { ok: true, strategy: 'goap_gather', steps, tempInfra, reservations, notes };
        }

        if (type === 'smelt') {
            const prep = this.preparation.assess({ needsFurnace: true }, worldSnapshot, reservation, goalSpec.taskId || 'smelt');
            if (prep.missingBlockers.length > 0) {
                return { ok: false, strategy: 'goap_blocked', reason: prep.missingBlockers.join('; '), steps: [], tempInfra, reservations };
            }
            steps.push(...prep.prepSteps);
            tempInfra.push(...prep.tempInfra);
            steps.push({ skillId: 'smelt_item', args: { item: goalSpec.item, count: goalSpec.count || 1 }, targetCount: goalSpec.count || 1 });
            return { ok: true, strategy: 'goap_smelt', steps, tempInfra, reservations, notes };
        }

        if (type === 'repair_shelter') {
            const dim = worldSnapshot?.observedFacts?.dimension || 'overworld';
            const existing = goalSpec.assetKey
                ? this.assetRegistry?.getAsset?.(goalSpec.assetKey)
                : (this.assetRegistry?.findNearestAsset?.('house', worldSnapshot?.observedFacts?.position, dim)
                    || this.assetRegistry?.findNearestAsset?.('shelter', worldSnapshot?.observedFacts?.position, dim));
            if (existing && Number.isFinite(existing.x)) {
                steps.push({ skillId: 'navigate_to', args: { x: existing.x, y: existing.y, z: existing.z } });
            }
            steps.push({ skillId: 'build_shelter', args: { mode: 'repair', assetKey: existing?.assetKey || goalSpec.assetKey || null } });
            return { ok: true, strategy: 'htn_repair', steps, tempInfra, reservations, notes };
        }

        if (type === 'craft') {
            const item = goalSpec.item;
            const count = Math.max(1, Number(goalSpec.count) || 1);
            steps.push({ skillId: 'craft_item', args: { item, count }, targetCount: count });
            return { ok: true, strategy: 'htn_craft', steps, tempInfra, reservations, notes };
        }

        if (type === 'give' || type === 'give_all') {
            const count = Math.max(1, Number(goalSpec.count) || 1);
            steps.push({
                skillId: 'give_to_player',
                args: type === 'give_all' ? { player: goalSpec.player, all: true } : { player: goalSpec.player, item: goalSpec.item, count },
                targetCount: type === 'give_all' ? 1 : count,
                idempotentKey: `give:${goalSpec.taskId || Date.now()}:${goalSpec.player}:${type === 'give_all' ? 'all' : goalSpec.item}`,
            });
            return { ok: true, strategy: 'htn_give', steps, tempInfra, reservations, notes };
        }

        if (type === 'equip') {
            steps.push({ skillId: 'equip_item', args: { item: goalSpec.item, destination: goalSpec.destination || 'hand' } });
            return { ok: true, strategy: 'htn_equip', steps, tempInfra, reservations, notes };
        }

        if (type === 'eat') {
            steps.push({ skillId: 'eat_food', args: {} });
            return { ok: true, strategy: 'htn_eat', steps, tempInfra, reservations, notes };
        }

        if (type === 'sleep') {
            steps.push({ skillId: 'sleep_in_bed', args: {} });
            return { ok: true, strategy: 'htn_sleep', steps, tempInfra, reservations, notes };
        }

        if (type === 'fish') {
            steps.push({ skillId: 'fish_one', args: {} });
            return { ok: true, strategy: 'htn_fish', steps, tempInfra, reservations, notes };
        }

        if (type === 'plant') {
            steps.push({ skillId: 'plant_sapling', args: {} });
            return { ok: true, strategy: 'htn_plant', steps, tempInfra, reservations, notes };
        }

        if (type === 'approach') {
            steps.push({ skillId: 'approach_player', args: { player: goalSpec.player } });
            return { ok: true, strategy: 'htn_approach', steps, tempInfra, reservations, notes };
        }

        if (type === 'follow') {
            steps.push({ skillId: 'follow_player', args: { player: goalSpec.player } });
            return { ok: true, strategy: 'htn_follow', steps, tempInfra, reservations, notes, maxDurationMs: 1800000 };
        }

        if (type === 'explore') {
            steps.push({ skillId: 'explore_area', args: {} });
            return { ok: true, strategy: 'htn_explore', steps, tempInfra, reservations, notes };
        }

        if (type === 'escape_water') {
            steps.push({ skillId: 'escape_water', args: {} });
            return { ok: true, strategy: 'htn_escape_water', steps, tempInfra, reservations, notes };
        }

        if (type === 'store') {
            steps.push({ skillId: 'store_in_chest', args: { item: goalSpec.item || null, count: goalSpec.count || -1 } });
            return { ok: true, strategy: 'htn_store', steps, tempInfra, reservations, notes };
        }

        if (type === 'compound' && Array.isArray(goalSpec.steps)) {
            steps.push(...goalSpec.steps);
            return { ok: true, strategy: 'htn_compound', steps, tempInfra, reservations, notes };
        }

        return { ok: false, strategy: 'unknown_goal', reason: `Неизвестный тип плана: ${type}`, steps: [], tempInfra, reservations };
    }

    /**
     * Reactive replanner when a subgoal fails mid-execution (tool broke, missing workstation, NoPath).
     */
    replanOnFailure(failedFrame, failureResult, worldSnapshot, reservation = null) {
        const reason = failureResult?.reason || failureResult?.status || 'unknown';
        if (reason === 'missing_required_tool' || reason === 'tool_broken') {
            const target = failedFrame?.args?.target || failedFrame?.requiredTool?.target;
            const req = failedFrame?.requiredTool || requiredToolForTarget(target);
            const counts = worldSnapshot?.observedFacts?.inventory?.counts || {};
            if (req) {
                // First check if a spare tool is already in inventory (cheaper than crafting!)
                const spare = getBestCarriedTool(counts, req.category);
                if (spare) {
                    return {
                        ok: true,
                        reason: `Используем запасной ${spare.name}`,
                        recoverySteps: [{ skillId: 'equip_item', args: { item: spare.name } }],
                        tempInfra: [],
                    };
                }
                const prep = this.preparation.assess({ requiredTool: req }, worldSnapshot, reservation);
                if (prep.missingBlockers.length > 0) {
                    return { ok: false, reason: prep.missingBlockers.join('; '), recoverySteps: [] };
                }
                return {
                    ok: true,
                    reason: `Восстановление инструмента (${req.minTier}_${req.category})`,
                    recoverySteps: prep.prepSteps,
                    tempInfra: prep.tempInfra,
                };
            }
        }

        if (reason === 'no_path' || reason === 'water_trapped') {
            return {
                ok: true,
                reason: 'Выход из воды и повтор маршрута',
                recoverySteps: [{ skillId: 'escape_water', args: {} }],
                tempInfra: [],
            };
        }

        return { ok: false, reason: `Нет локального плана восстановления для "${reason}"`, recoverySteps: [] };
    }
}
