export class SkillRegistry {
    constructor() {
        this.skills = new Map();
    }

    register(def) {
        if (!def || !def.id || typeof def.run !== 'function') {
            throw new Error('Skill definition requires id and run()');
        }
        this.skills.set(def.id, {
            id: def.id,
            nameRu: def.nameRu || def.id,
            domain: def.domain || 'general',
            requiredTools: Array.isArray(def.requiredTools) ? def.requiredTools : [],
            sideEffects: Array.isArray(def.sideEffects) ? def.sideEffects : [],
            counted: typeof def.counted === 'function' ? def.counted : Boolean(def.counted),
            longRunning: Boolean(def.longRunning),
            timeoutMs: Number.isFinite(def.timeoutMs) ? def.timeoutMs : 120000,
            canExecute: typeof def.canExecute === 'function' ? def.canExecute : () => ({ ok: true }),
            rollback: typeof def.rollback === 'function' ? def.rollback : null,
            run: def.run,
        });
        return this.skills.get(def.id);
    }

    get(id) {
        return this.skills.get(id) || null;
    }

    has(id) {
        return this.skills.has(id);
    }

    isCounted(id, args = {}) {
        const skill = this.get(id);
        if (!skill) return false;
        return typeof skill.counted === 'function' ? Boolean(skill.counted(args)) : Boolean(skill.counted);
    }

    list(domain = null) {
        const all = Array.from(this.skills.values());
        return domain ? all.filter((s) => s.domain === domain) : all;
    }

    async invoke(id, ctx = {}, args = {}) {
        const skill = this.get(id);
        if (!skill) {
            return { ok: false, status: 'unknown_skill', reason: `Навык "${id}" не зарегистрирован.` };
        }
        if (ctx?.isAborted?.()) {
            return { ok: false, status: 'interrupted', reason: 'interrupted' };
        }
        const check = skill.canExecute(ctx, args);
        if (check && check.ok === false) {
            return { ok: false, status: 'precondition_failed', reason: check.reason || 'Не выполнены предусловия.', missing: check.missing || null };
        }
        const timeoutMs = Number.isFinite(args?.timeoutMs) ? args.timeoutMs : skill.timeoutMs;
        let timer = null;
        try {
            const runPromise = Promise.resolve().then(() => skill.run(ctx, args));
            const res = timeoutMs > 0
                ? await Promise.race([
                    runPromise,
                    new Promise((_, reject) => {
                        timer = setTimeout(() => {
                            const err = new Error(`Навык "${id}" превысил лимит времени (${timeoutMs} мс).`);
                            err.code = 'timeout';
                            reject(err);
                        }, timeoutMs);
                    }),
                ])
                : await runPromise;
            if (ctx?.isAborted?.()) {
                return { ok: false, status: 'interrupted', reason: 'interrupted' };
            }
            if (res && typeof res === 'object') {
                return { ok: res.ok !== false, status: res.status || (res.ok === false ? 'failed' : 'ok'), ...res };
            }
            return { ok: Boolean(res), status: res ? 'ok' : 'failed' };
        } catch (err) {
            if (skill.rollback) {
                try {
                    await skill.rollback(ctx, args, err);
                } catch {
                    // Best-effort rollback
                }
            }
            return { ok: false, status: err?.code === 'timeout' ? 'timeout' : 'error', reason: err?.message || String(err) };
        } finally {
            clearTimeout(timer);
        }
    }
}

export function registerDefaultSkills(registry, actions = {}) {
    const defaults = [
        {
            id: 'gather_block',
            nameRu: 'Добыча блока',
            domain: 'gather',
            counted: true,
            timeoutMs: 180000,
            sideEffects: ['world_modify', 'inventory_gain'],
            canExecute: (ctx, args) => {
                const target = String(args?.target || '');
                if (!target) return { ok: false, reason: 'missing_target' };
                const needsPickaxe = /stone|ore|cobble|coal|iron|gold|diamond|deepslate|copper/i.test(target);
                if (!needsPickaxe) return { ok: true };
                const counts = ctx?.world?.observedFacts?.inventory?.counts || {};
                const hasPick = Object.keys(counts).some((k) => k.endsWith('_pickaxe') && counts[k] > 0);
                return hasPick ? { ok: true } : { ok: false, reason: 'missing_required_tool', missing: 'pickaxe' };
            },
            run: (ctx, args) => (actions.gatherBlock ? actions.gatherBlock(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'craft_item',
            nameRu: 'Крафт предмета',
            domain: 'craft',
            counted: true,
            timeoutMs: 90000,
            sideEffects: ['inventory_consume', 'inventory_gain'],
            canExecute: (_ctx, args) => (args?.item ? { ok: true } : { ok: false, reason: 'missing_item' }),
            run: (ctx, args) => (actions.craftItem ? actions.craftItem(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'smelt_item',
            nameRu: 'Плавка в печи',
            domain: 'craft',
            counted: true,
            timeoutMs: 180000,
            sideEffects: ['inventory_consume', 'inventory_gain'],
            canExecute: (_ctx, args) => (args?.item ? { ok: true } : { ok: false, reason: 'missing_item' }),
            run: (ctx, args) => (actions.smeltItem ? actions.smeltItem(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'equip_item',
            nameRu: 'Экипировка предмета',
            domain: 'inventory',
            timeoutMs: 15000,
            canExecute: (_ctx, args) => (args?.item ? { ok: true } : { ok: false, reason: 'missing_item' }),
            run: (ctx, args) => (actions.equipItem ? actions.equipItem(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'navigate_to',
            nameRu: 'Безопасный переход',
            domain: 'navigation',
            timeoutMs: 90000,
            canExecute: (_ctx, args) => ((Number.isFinite(args?.x) && Number.isFinite(args?.z)) || args?.player ? { ok: true } : { ok: false, reason: 'missing_destination' }),
            run: (ctx, args) => (actions.navigateTo ? actions.navigateTo(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'escape_water',
            nameRu: 'Выход из воды на берег',
            domain: 'survival',
            timeoutMs: 25000,
            run: (ctx, args) => (actions.escapeWater ? actions.escapeWater(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'give_to_player',
            nameRu: 'Передача предметов игроку',
            domain: 'social',
            counted: (args) => !args?.all,
            timeoutMs: 60000,
            sideEffects: ['inventory_give'],
            canExecute: (_ctx, args) => ((args?.all || args?.item) ? { ok: true } : { ok: false, reason: 'missing_item' }),
            run: (ctx, args) => (actions.giveToPlayer ? actions.giveToPlayer(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'place_station',
            nameRu: 'Установка временной станции',
            domain: 'build',
            timeoutMs: 45000,
            sideEffects: ['world_place', 'temp_infra'],
            canExecute: (_ctx, args) => (args?.block ? { ok: true } : { ok: false, reason: 'missing_block' }),
            run: (ctx, args) => (actions.placeStation ? actions.placeStation(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'pickup_station',
            nameRu: 'Сбор временной станции',
            domain: 'build',
            timeoutMs: 45000,
            sideEffects: ['world_remove', 'inventory_gain'],
            canExecute: (_ctx, args) => (args?.block ? { ok: true } : { ok: false, reason: 'missing_block' }),
            run: (ctx, args) => (actions.pickupStation ? actions.pickupStation(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'build_shelter',
            nameRu: 'Строительство или ремонт укрытия',
            domain: 'build',
            timeoutMs: 360000,
            sideEffects: ['world_place', 'asset_register'],
            run: (ctx, args) => (actions.buildShelter ? actions.buildShelter(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'store_in_chest',
            nameRu: 'Складирование в сундук',
            domain: 'storage',
            counted: (args) => Boolean(args?.item && Number.isFinite(args?.count) && args.count > 0),
            timeoutMs: 60000,
            sideEffects: ['inventory_store'],
            run: (ctx, args) => (actions.storeInChest ? actions.storeInChest(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'inspect_asset',
            nameRu: 'Осмотр постройки на острове',
            domain: 'world',
            timeoutMs: 20000,
            canExecute: (_ctx, args) => (args?.assetKey ? { ok: true } : { ok: false, reason: 'missing_asset_key' }),
            run: (ctx, args) => (actions.inspectAsset ? actions.inspectAsset(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'eat_food',
            nameRu: 'Питание',
            domain: 'survival',
            timeoutMs: 20000,
            run: (ctx, args) => (actions.eatFood ? actions.eatFood(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'sleep_in_bed',
            nameRu: 'Сон в кровати',
            domain: 'survival',
            timeoutMs: 60000,
            run: (ctx, args) => (actions.sleepInBed ? actions.sleepInBed(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'fish_one',
            nameRu: 'Рыбалка',
            domain: 'gather',
            timeoutMs: 75000,
            run: (ctx, args) => (actions.fishOne ? actions.fishOne(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'plant_sapling',
            nameRu: 'Посадка саженца',
            domain: 'build',
            timeoutMs: 45000,
            run: (ctx, args) => (actions.plantSapling ? actions.plantSapling(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'approach_player',
            nameRu: 'Подход к игроку',
            domain: 'social',
            timeoutMs: 90000,
            run: (ctx, args) => (actions.approachPlayer ? actions.approachPlayer(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'follow_player',
            nameRu: 'Сопровождение игрока',
            domain: 'social',
            longRunning: true,
            timeoutMs: 1800000,
            run: (ctx, args) => (actions.followPlayer ? actions.followPlayer(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'explore_area',
            nameRu: 'Осмотр территории',
            domain: 'navigation',
            timeoutMs: 60000,
            run: (ctx, args) => (actions.exploreArea ? actions.exploreArea(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'hit_player',
            nameRu: 'Один удар игроку',
            domain: 'social',
            timeoutMs: 10000,
            run: (ctx, args) => (actions.hitPlayer ? actions.hitPlayer(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
        {
            id: 'jump_once',
            nameRu: 'Прыжок',
            domain: 'navigation',
            timeoutMs: 10000,
            run: (ctx, args) => (actions.jumpOnce ? actions.jumpOnce(ctx, args) : { ok: false, status: 'not_bound', reason: 'not_bound' }),
        },
    ];

    for (const def of defaults) {
        registry.register(def);
    }
    return registry;
}
