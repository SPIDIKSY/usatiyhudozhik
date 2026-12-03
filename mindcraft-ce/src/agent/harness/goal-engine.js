import { getBestCarriedTool } from './preparation.js';

const SAFE_FOODS = new Set([
    'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken',
    'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato', 'golden_carrot',
    'apple', 'carrot', 'sweet_berries', 'melon_slice', 'cookie',
]);

const RAW_COOKABLE_FOODS = [
    'beef', 'porkchop', 'mutton', 'chicken', 'cod', 'salmon', 'potato',
];

const FOOD_CROPS = ['wheat', 'carrots', 'potatoes', 'sweet_berries'];

function hasToolTier(counts, category, minTiers) {
    return minTiers.some((tier) => (counts[`${tier}_${category}`] || 0) > 0);
}

function hasStationNearby(workstations, name) {
    return workstations.some((w) => w.name === name);
}

export class GoalEngine {
    constructor(options = {}) {
        this.assetRegistry = options.assetRegistry || null;
        this.experienceEngine = options.experienceEngine || null;
        this.lastGoalAt = 0;
        this.lastSelectedGoal = null;
        this.lastFailure = null;
        this.cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : 8000;
        this.goalCooldowns = new Map();
        this.failureCounts = new Map();
    }

    recordFailure(goal, reason, now = Date.now()) {
        const key = String(goal || '');
        this.lastFailure = { goal: key, reason: String(reason || ''), at: now };
        if (!key) return;
        const fails = (this.failureCounts.get(key) || 0) + 1;
        this.failureCounts.set(key, fails);
        const backoff = Math.min(120000, 15000 * (2 ** Math.min(3, fails - 1)));
        this.goalCooldowns.set(key, now + backoff);
    }

    recordOutcome(goalKey, ok, reason = '', now = Date.now()) {
        const key = String(goalKey || '');
        if (!key) return;
        if (ok) {
            this.failureCounts.delete(key);
            const cool = (key === 'explore' || key === 'plant') ? 20000 : 2500;
            this.goalCooldowns.set(key, now + cool);
        } else {
            this.recordFailure(key, reason, now);
        }
    }

    _isCoolingDown(goalKey, now) {
        return (this.goalCooldowns.get(goalKey) || 0) > now;
    }

    _collectCandidates(worldSnapshot, context = {}) {
        const now = Number.isFinite(context.now) ? context.now : Date.now();
        const f = worldSnapshot?.observedFacts;
        if (!f) return [];

        const dim = f.dimension || 'overworld';
        const counts = f.inventory?.counts || {};
        const workstations = f.workstations || [];
        const nearbyRes = f.nearbyResources || [];
        const hasRegion = Boolean(context.hasRegion ?? (this.assetRegistry?.listAssets?.({ kind: 'territory', dimension: dim })?.length > 0));
        const candidates = [];

        const add = (spec) => {
            const key = spec.key || spec.type;
            if (this._isCoolingDown(key, now)) return;
            candidates.push({ ...spec, key });
        };

        // 1. Survival: water escape
        if (f.waterState?.inWater) {
            add({ key: 'escape_water', type: 'escape_water', goal: 'Выбраться на сушу', reason: 'персонаж в воде', priority: 95, urgent: true });
        }

        // 2. Post-hazard recovery & food management (never leave bot starving if safe food source exists)
        const hasSafeFood = Object.entries(counts).some(([k, v]) => v > 0 && SAFE_FOODS.has(k));
        const lowHealth = Number.isFinite(f.health) && f.health <= 14;
        if ((Number.isFinite(f.food) && f.food <= 14 || lowHealth && (f.food ?? 20) < 18) && hasSafeFood) {
            add({
                key: 'eat',
                type: 'eat',
                goal: lowHealth ? 'Поесть для восстановления здоровья' : 'Поесть для восстановления сытости',
                reason: `сытость ${f.food ?? '?'}/20, HP ${f.health ?? '?'}/20`,
                priority: lowHealth ? 90 : 88,
                urgent: true,
            });
        }

        if (Number.isFinite(f.food) && f.food <= 14 && !hasSafeFood) {
            const rawFood = RAW_COOKABLE_FOODS.find((n) => (counts[n] || 0) > 0);
            const hasFuel = (counts.coal || 0) > 0 || (counts.charcoal || 0) > 0 || Object.entries(counts).some(([k, v]) => (k.endsWith('_log') || k.endsWith('_planks')) && v > 0);
            const hasFurnace = (counts.furnace || 0) > 0 || hasStationNearby(workstations, 'furnace') || (counts.cobblestone || 0) >= 8;
            if (rawFood && hasFuel && hasFurnace) {
                add({
                    key: 'smelt_food',
                    type: 'smelt',
                    item: rawFood,
                    count: Math.min(4, counts[rawFood]),
                    goal: `Пожарить ${rawFood} для еды`,
                    reason: 'закончилась готовая еда, но есть сырая',
                    priority: 86,
                    urgent: true,
                });
            }
            if ((counts.wheat || 0) >= 3) {
                add({
                    key: 'craft_bread',
                    type: 'craft',
                    item: 'bread',
                    count: 1,
                    goal: 'Испечь хлеб из пшеницы',
                    reason: 'мало еды, есть пшеница',
                    priority: 85,
                    urgent: true,
                });
            }
            if ((counts.fishing_rod || 0) > 0 || (counts.string || 0) >= 2) {
                add({
                    key: 'fish',
                    type: 'fish',
                    goal: 'Наловить рыбы для еды',
                    reason: 'закончилась безопасная еда',
                    priority: 84,
                    urgent: true,
                });
            }
            const nearbyCrop = nearbyRes.find((r) => FOOD_CROPS.includes(r.name));
            if (nearbyCrop) {
                add({
                    key: `gather_food_${nearbyCrop.name}`,
                    type: 'gather',
                    target: nearbyCrop.name,
                    count: 3,
                    goal: `Собрать еду (${nearbyCrop.name})`,
                    reason: 'низкая сытость, рядом есть съедобные растения',
                    priority: 83,
                    urgent: true,
                });
            }
        }

        // 3. Repair damaged registered shelter
        const damaged = this.assetRegistry?.listAssets?.({ dimension: dim, status: 'needs_repair' }) || [];
        if (damaged.length > 0) {
            add({
                key: 'repair_shelter',
                type: 'repair_shelter',
                assetKey: damaged[0].assetKey,
                goal: `Починить постройку: ${damaged[0].name}`,
                reason: 'обнаружены повреждения постройки',
                priority: 82,
                urgent: true,
            });
        }

        // 4. Night shelter / sleep safety
        const isDuskOrNight = f.time?.phase === 'закат' || f.time?.phase === 'ночь';
        const hasHouse = this.assetRegistry?.hasAssetKind?.('house', dim) || this.assetRegistry?.hasAssetKind?.('shelter', dim);
        const hasBed = this.assetRegistry?.hasAssetKind?.('bed', dim);
        if (f.time?.phase === 'ночь' && hasBed) {
            add({ key: 'sleep', type: 'sleep', goal: 'Поспать до рассвета', reason: 'наступила ночь', priority: 78, urgent: true });
        }
        if (hasRegion && !hasHouse) {
            add({
                key: 'shelter',
                type: 'build_house',
                goal: isDuskOrNight ? 'Построить базовое укрытие к ночи' : 'Построить базовый дом',
                reason: isDuskOrNight ? `сейчас ${f.time.phase}` : 'на базе ещё нет укрытия',
                priority: isDuskOrNight ? 76 : 62,
                urgent: isDuskOrNight,
            });
        }

        // 5. Lighting maintenance
        const torchCount = counts.torch || 0;
        const hasFuelForTorch = (counts.coal || 0) > 0 || (counts.charcoal || 0) > 0;
        const totalLogs = Object.entries(counts).filter(([k]) => k.endsWith('_log')).reduce((s, [, v]) => s + v, 0);
        const totalPlanks = Object.entries(counts).filter(([k]) => k.endsWith('_planks')).reduce((s, [, v]) => s + v, 0);
        if (torchCount > 0 && isDuskOrNight) {
            add({
                key: 'place_torch',
                type: 'compound',
                steps: [{ skillId: 'place_station', args: { block: 'torch' } }],
                goal: 'Осветить базу факелом',
                reason: 'темнеет и есть факелы',
                priority: 74,
                urgent: true,
            });
        } else if (torchCount < 4 && hasFuelForTorch && (totalLogs > 0 || totalPlanks > 0 || (counts.stick || 0) > 0)) {
            add({
                key: 'torch',
                type: 'craft',
                item: 'torch',
                count: 4,
                goal: 'Сделать факелы для освещения',
                reason: 'мало факелов',
                priority: 58,
            });
        }

        // 6. Tool creation & upgrades
        const bestPick = getBestCarriedTool(counts, 'pickaxe');
        const bestAxe = getBestCarriedTool(counts, 'axe');
        const bestSword = getBestCarriedTool(counts, 'sword');
        if (!bestPick) {
            add({ key: 'wooden_pickaxe', type: 'craft', item: 'wooden_pickaxe', count: 1, goal: 'Сделать деревянную кирку', reason: 'нет кирки', priority: 72 });
        } else if (bestPick.tier === 'wooden' && (counts.cobblestone || 0) >= 3) {
            add({ key: 'stone_pickaxe', type: 'craft', item: 'stone_pickaxe', count: 1, goal: 'Улучшить кирку до каменной', reason: 'есть булыжник для улучшения', priority: 68 });
        } else if (bestPick.tier === 'stone' && (counts.iron_ingot || 0) >= 3) {
            add({ key: 'iron_pickaxe', type: 'craft', item: 'iron_pickaxe', count: 1, goal: 'Сделать железную кирку', reason: 'есть железные слитки', priority: 66 });
        }

        if (!bestAxe) {
            add({ key: 'wooden_axe', type: 'craft', item: 'wooden_axe', count: 1, goal: 'Сделать деревянный топор', reason: 'нет топора', priority: 70 });
        } else if (bestAxe.tier === 'wooden' && (counts.cobblestone || 0) >= 3) {
            add({ key: 'stone_axe', type: 'craft', item: 'stone_axe', count: 1, goal: 'Улучшить топор до каменного', reason: 'есть булыжник для топора', priority: 65 });
        }

        if (!bestSword && (counts.cobblestone || 0) >= 2) {
            add({ key: 'stone_sword', type: 'craft', item: 'stone_sword', count: 1, goal: 'Сделать каменный меч для защиты', reason: 'нет меча', priority: 64 });
        }

        // 7. Workstations (crafting_table, furnace, chest)
        if (!hasStationNearby(workstations, 'crafting_table') && !this.assetRegistry?.hasAssetKind?.('crafting_table', dim)) {
            if ((counts.crafting_table || 0) > 0) {
                add({ key: 'place_crafting_table', type: 'compound', steps: [{ skillId: 'place_station', args: { block: 'crafting_table' } }], goal: 'Установить верстак', reason: 'верстак есть в инвентаре', priority: 69 });
            } else if (totalPlanks + totalLogs * 4 >= 4) {
                add({ key: 'crafting_table', type: 'craft', item: 'crafting_table', count: 1, goal: 'Скрафтить верстак', reason: 'нет верстака на базе', priority: 67 });
            }
        }
        if (!hasStationNearby(workstations, 'furnace') && !this.assetRegistry?.hasAssetKind?.('furnace', dim)) {
            if ((counts.furnace || 0) > 0) {
                add({ key: 'place_furnace', type: 'compound', steps: [{ skillId: 'place_station', args: { block: 'furnace' } }], goal: 'Установить печь на базе', reason: 'печь готова к установке', priority: 64 });
            } else if ((counts.cobblestone || 0) >= 8) {
                add({ key: 'furnace', type: 'craft', item: 'furnace', count: 1, goal: 'Скрафтить печь', reason: 'нужна печь на базе', priority: 63 });
            }
        }
        if (!hasStationNearby(workstations, 'chest') && !this.assetRegistry?.hasAssetKind?.('chest', dim)) {
            if ((counts.chest || 0) > 0) {
                add({ key: 'place_chest', type: 'compound', steps: [{ skillId: 'place_station', args: { block: 'chest' } }], goal: 'Установить сундук на базе', reason: 'сундук готов к установке', priority: 61 });
            } else if (totalPlanks + totalLogs * 4 >= 8) {
                add({ key: 'chest', type: 'craft', item: 'chest', count: 1, goal: 'Скрафтить сундук', reason: 'нужен сундук для хранения', priority: 60 });
            }
        }

        // 8. Smelt ore when ready
        if ((counts.raw_iron || 0) > 0 && hasFuelForTorch && ((counts.furnace || 0) > 0 || hasStationNearby(workstations, 'furnace'))) {
            add({ key: 'smelt_iron', type: 'smelt', item: 'raw_iron', count: Math.min(4, counts.raw_iron), goal: 'Переплавить железную руду', reason: 'есть сырое железо и топливо', priority: 62 });
        }

        // 9. Storage management
        if ((f.inventory?.freeSlots ?? 10) <= 3 && (hasStationNearby(workstations, 'chest') || hasStationNearby(workstations, 'barrel'))) {
            add({ key: 'store', type: 'store', goal: 'Сложить лишние ресурсы в сундук', reason: 'рюкзак почти полон', priority: 64 });
        }

        // 10. Resource gathering
        if (totalLogs < 8) {
            add({ key: 'wood', type: 'gather', target: context.preferredWood || 'oak_log', count: 6, goal: 'Запасти древесину для хозяйства', reason: 'мало брёвен', priority: 55 });
        }
        const hasStonePlusPick = hasToolTier(counts, 'pickaxe', ['stone', 'copper', 'iron', 'diamond', 'netherite']);
        if (bestPick && (counts.cobblestone || 0) < 24) {
            add({ key: 'mine_stone', type: 'gather', target: 'cobblestone', count: 8, goal: 'Добыть булыжник', reason: 'нужен камень для базы и инструментов', priority: 52 });
        }
        if (bestPick && (counts.coal || 0) < 8) {
            add({ key: 'mine_coal', type: 'gather', target: 'coal', count: 4, goal: 'Добыть уголь', reason: 'нужно топливо и факелы', priority: 50 });
        }
        if (hasStonePlusPick && ((counts.raw_iron || 0) + (counts.iron_ingot || 0)) < 6) {
            add({ key: 'mine_iron', type: 'gather', target: 'raw_iron', count: 3, goal: 'Добыть железо', reason: 'нужно железо для улучшений', priority: 48 });
        }

        // 11. Planting saplings & area exploration
        if (Object.entries(counts).some(([n, v]) => n.endsWith('_sapling') && v > 0)) {
            add({ key: 'plant', type: 'plant', goal: 'Посадить саженец', reason: 'восполнить лес на базе', priority: 40 });
        }
        if (hasRegion) {
            add({ key: 'explore', type: 'explore', goal: 'Осмотреть территорию базы', reason: 'поддерживать обзор окрестностей', priority: 30 });
        }

        // Apply ExperienceEngine tie-breaking adjustment on non-urgent priorities
        candidates.sort((a, b) => {
            if (b.priority !== a.priority) return b.priority - a.priority;
            if (this.experienceEngine?.rankMethods) {
                const ranked = this.experienceEngine.rankMethods(a.type, [a.key, b.key]);
                if (ranked[0]?.method === b.key) return 1;
                if (ranked[0]?.method === a.key) return -1;
            }
            return 0;
        });

        return candidates;
    }

    selectAutonomousCandidates(worldSnapshot, context = {}) {
        const now = Number.isFinite(context.now) ? context.now : Date.now();
        if (context.manualActive || context.activeTask || context.reflexActive) return [];
        if (!context.ignoreGlobalCooldown && now - this.lastGoalAt < this.cooldownMs) return [];
        return this._collectCandidates(worldSnapshot, context);
    }

    selectAutonomousGoal(worldSnapshot, context = {}) {
        const now = Number.isFinite(context.now) ? context.now : Date.now();
        const candidates = this.selectAutonomousCandidates(worldSnapshot, context);
        if (candidates.length === 0) return null;
        const chosen = candidates[0];
        this.lastGoalAt = now;
        this.lastSelectedGoal = chosen;
        return chosen;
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
