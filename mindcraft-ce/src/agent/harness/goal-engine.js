import { getBestCarriedTool } from './preparation.js';

const SAFE_FOODS = new Set([
    'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken',
    'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato', 'golden_carrot',
    'apple', 'carrot', 'sweet_berries', 'melon_slice', 'cookie',
]);

export class GoalEngine {
    constructor(options = {}) {
        this.assetRegistry = options.assetRegistry || null;
        this.experienceEngine = options.experienceEngine || null;
        this.lastGoalAt = 0;
        this.lastSelectedGoal = null;
        this.lastFailure = null;
        this.cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : 8000;
    }

    recordFailure(goal, reason) {
        this.lastFailure = { goal: String(goal || ''), reason: String(reason || ''), at: Date.now() };
    }

    selectAutonomousGoal(worldSnapshot, context = {}) {
        const now = Number.isFinite(context.now) ? context.now : Date.now();
        if (context.manualActive || context.activeTask || context.reflexActive) return null;
        if (now - this.lastGoalAt < this.cooldownMs) return null;

        const f = worldSnapshot?.observedFacts;
        if (!f) return null;
        const dim = f.dimension || 'overworld';
        const counts = f.inventory?.counts || {};
        const workstations = f.workstations || [];
        const pick = (spec) => {
            this.lastGoalAt = now;
            this.lastSelectedGoal = spec;
            return spec;
        };

        // 1. Survival: escape water
        if (f.waterState?.inWater) {
            return pick({ type: 'escape_water', goal: 'Выбраться на сушу', reason: 'персонаж в воде', priority: 95 });
        }

        // 2. Food management
        const hasSafeFood = Object.entries(counts).some(([k, v]) => v > 0 && SAFE_FOODS.has(k));
        if (Number.isFinite(f.food) && f.food <= 14 && hasSafeFood) {
            return pick({ type: 'eat', goal: 'Поесть для восстановления сытости', reason: `сытость ${f.food}/20`, priority: 88 });
        }
        if (Number.isFinite(f.food) && f.food <= 12 && !hasSafeFood && (counts.fishing_rod > 0 || (counts.string || 0) >= 2)) {
            return pick({ type: 'fish', goal: 'Наловить рыбы для еды', reason: 'закончилась безопасная еда', priority: 84 });
        }

        // 3. Repair damaged registered shelter
        const damaged = this.assetRegistry?.listAssets?.({ dimension: dim, status: 'needs_repair' }) || [];
        if (damaged.length > 0) {
            return pick({
                type: 'repair_shelter',
                assetKey: damaged[0].assetKey,
                goal: `Починить постройку: ${damaged[0].name}`,
                reason: 'обнаружены повреждения постройки',
                priority: 82,
            });
        }

        // 4. Night shelter / sleep safety
        const isDuskOrNight = f.time?.phase === 'закат' || f.time?.phase === 'ночь';
        const hasHouse = this.assetRegistry?.hasAssetKind?.('house', dim) || this.assetRegistry?.hasAssetKind?.('shelter', dim);
        const hasBed = this.assetRegistry?.hasAssetKind?.('bed', dim);
        if (f.time?.phase === 'ночь' && hasBed) {
            return pick({ type: 'sleep', goal: 'Поспать до рассвета', reason: 'наступила ночь', priority: 78 });
        }
        if (!hasHouse && isDuskOrNight) {
            return pick({ type: 'build_house', goal: 'Построить базовое укрытие к ночи', reason: `сейчас ${f.time.phase}`, priority: 76 });
        }

        // 5. Tool progression
        const bestPick = getBestCarriedTool(counts, 'pickaxe');
        if (!bestPick) {
            return pick({ type: 'gather', target: 'stone', count: 6, goal: 'Сделать кирку и запасти камень', reason: 'нет кирки', priority: 72 });
        }
        if (bestPick.tier === 'wooden' && (counts.cobblestone || 0) >= 3) {
            return pick({ type: 'craft', item: 'stone_pickaxe', count: 1, goal: 'Улучшить кирку до каменной', reason: 'есть булыжник для улучшения', priority: 68 });
        }
        if (bestPick.tier === 'stone' && (counts.iron_ingot || 0) >= 3) {
            return pick({ type: 'craft', item: 'iron_pickaxe', count: 1, goal: 'Сделать железную кирку', reason: 'есть железные слитки', priority: 66 });
        }

        // 6. Base infrastructure progression: chest / furnace / inventory management
        if ((f.inventory?.freeSlots ?? 10) <= 3 && workstations.some((w) => w.name === 'chest' || w.name === 'barrel')) {
            return pick({ type: 'store', goal: 'Сложить лишние ресурсы в сундук', reason: 'рюкзак почти полон', priority: 64 });
        }

        const totalLogs = Object.entries(counts)
            .filter(([k]) => k.endsWith('_log'))
            .reduce((s, [, v]) => s + v, 0);
        if (totalLogs < 4) {
            return pick({ type: 'gather', target: 'oak_log', count: 6, goal: 'Запасти древесину для хозяйства', reason: 'мало брёвен', priority: 50 });
        }

        return null;
    }

    explainState({ activeTask = null, worldSnapshot = null, lastResult = null } = {}) {
        const f = worldSnapshot?.observedFacts;
        if (activeTask) {
            const stepText = activeTask.step ? `, текущий шаг: ${activeTask.step}` : '';
            const statusText = activeTask.status === 'suspended' ? 'приостановлено из-за опасности' : 'выполняется';
            return `Сейчас ${statusText}: ${activeTask.goal}${stepText}.`;
        }
        if (this.lastFailure && Date.now() - this.lastFailure.at < 120000) {
            return `Последняя попытка (${this.lastFailure.goal}) не удалась: ${this.lastFailure.reason}.`;
        }
        if (this.lastSelectedGoal) {
            return `Последняя цель: ${this.lastSelectedGoal.goal} (причина: ${this.lastSelectedGoal.reason || 'развитие базы'}).`;
        }
        if (lastResult) {
            return `Свободен. Последнее действие: ${lastResult}.`;
        }
        const hp = f?.health != null ? `HP ${f.health}/20` : '';
        return `Свободен${hp ? `, ${hp}` : ''}, слежу за обстановкой.`;
    }
}
