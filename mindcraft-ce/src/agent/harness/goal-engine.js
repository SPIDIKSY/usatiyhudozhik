import { getBestCarriedTool } from './preparation.js';

export class GoalEngine {
    constructor(options = {}) {
        this.assetRegistry = options.assetRegistry || null;
        this.experienceEngine = options.experienceEngine || null;
        this.lastGoalAt = 0;
        this.cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : 8000;
    }

    selectAutonomousGoal(worldSnapshot, context = {}) {
        const now = Number.isFinite(context.now) ? context.now : Date.now();
        if (context.manualActive || context.activeTask || context.reflexActive) return null;
        if (now - this.lastGoalAt < this.cooldownMs) return null;

        const f = worldSnapshot?.observedFacts;
        if (!f) return null;
        const dim = f.dimension || 'overworld';
        const counts = f.inventory?.counts || {};

        // 1. Escape water if stuck autonomously
        if (f.waterState?.inWater) {
            this.lastGoalAt = now;
            return { type: 'escape_water', goal: 'Выбраться на сушу', priority: 90 };
        }

        // 2. Repair damaged registered shelter
        const damaged = this.assetRegistry?.listAssets?.({ dimension: dim, status: 'needs_repair' }) || [];
        if (damaged.length > 0) {
            this.lastGoalAt = now;
            return {
                type: 'repair_shelter',
                assetKey: damaged[0].assetKey,
                goal: `Починить постройку: ${damaged[0].name}`,
                priority: 80,
            };
        }

        // 3. Ensure basic pickaxe exists for survival utility
        const bestPick = getBestCarriedTool(counts, 'pickaxe');
        if (!bestPick) {
            this.lastGoalAt = now;
            return { type: 'gather', target: 'stone', count: 6, goal: 'Сделать кирку и запасти камень', priority: 70 };
        }

        // 4. Secure shelter before night if none verified/recorded on island
        const hasHouse = this.assetRegistry?.hasAssetKind?.('house', dim) || this.assetRegistry?.hasAssetKind?.('shelter', dim);
        if (!hasHouse && (f.time?.phase === 'закат' || f.time?.phase === 'ночь')) {
            this.lastGoalAt = now;
            return { type: 'build_house', goal: 'Построить базовое укрытие к ночи', priority: 75 };
        }

        // 5. Gather wood stock if completely empty
        const totalLogs = Object.entries(counts)
            .filter(([k]) => k.endsWith('_log'))
            .reduce((s, [, v]) => s + v, 0);
        if (totalLogs < 4) {
            this.lastGoalAt = now;
            return { type: 'gather', target: 'oak_log', count: 6, goal: 'Запасти древесину для хозяйства', priority: 50 };
        }

        return null;
    }
}
