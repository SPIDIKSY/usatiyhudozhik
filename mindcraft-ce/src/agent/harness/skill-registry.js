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

    list(domain = null) {
        const all = Array.from(this.skills.values());
        return domain ? all.filter((s) => s.domain === domain) : all;
    }

    async invoke(id, ctx, args = {}) {
        const skill = this.get(id);
        if (!skill) {
            return { ok: false, status: 'unknown_skill', reason: `Навык "${id}" не зарегистрирован.` };
        }
        const check = skill.canExecute(ctx, args);
        if (check && check.ok === false) {
            return { ok: false, status: 'precondition_failed', reason: check.reason || 'Не выполнены предусловия.', missing: check.missing || null };
        }
        try {
            const res = await skill.run(ctx, args);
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
            return { ok: false, status: 'error', reason: err?.message || String(err) };
        }
    }
}

export function registerDefaultSkills(registry, actions = {}) {
    const defaults = [
        {
            id: 'gather_block',
            nameRu: 'Добыча блока',
            domain: 'gather',
            sideEffects: ['world_modify', 'inventory_gain'],
            canExecute: (ctx, args) => {
                const target = String(args?.target || '');
                const needsPickaxe = /stone|ore|cobble|coal|iron|gold|diamond|deepslate/i.test(target);
                if (!needsPickaxe) return { ok: true };
                const counts = ctx?.world?.observedFacts?.inventory?.counts || {};
                const hasPick = Object.keys(counts).some((k) => k.endsWith('_pickaxe') && counts[k] > 0);
                return hasPick ? { ok: true } : { ok: false, reason: 'missing_required_tool', missing: 'pickaxe' };
            },
            run: (ctx, args) => (actions.gatherBlock ? actions.gatherBlock(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'craft_item',
            nameRu: 'Крафт предмета',
            domain: 'craft',
            sideEffects: ['inventory_consume', 'inventory_gain'],
            run: (ctx, args) => (actions.craftItem ? actions.craftItem(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'smelt_item',
            nameRu: 'Плавка в печи',
            domain: 'craft',
            sideEffects: ['inventory_consume', 'inventory_gain'],
            run: (ctx, args) => (actions.smeltItem ? actions.smeltItem(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'equip_item',
            nameRu: 'Экипировка предмета',
            domain: 'inventory',
            run: (ctx, args) => (actions.equipItem ? actions.equipItem(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'navigate_to',
            nameRu: 'Безопасный переход',
            domain: 'navigation',
            run: (ctx, args) => (actions.navigateTo ? actions.navigateTo(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'escape_water',
            nameRu: 'Выход из воды на берег',
            domain: 'survival',
            run: (ctx, args) => (actions.escapeWater ? actions.escapeWater(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'give_to_player',
            nameRu: 'Передача предметов игроку',
            domain: 'social',
            sideEffects: ['inventory_give'],
            run: (ctx, args) => (actions.giveToPlayer ? actions.giveToPlayer(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'place_station',
            nameRu: 'Установка временной станции',
            domain: 'build',
            sideEffects: ['world_place', 'temp_infra'],
            run: (ctx, args) => (actions.placeStation ? actions.placeStation(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'pickup_station',
            nameRu: 'Сбор временной станции',
            domain: 'build',
            sideEffects: ['world_remove', 'inventory_gain'],
            run: (ctx, args) => (actions.pickupStation ? actions.pickupStation(ctx, args) : { ok: true }),
        },
        {
            id: 'build_shelter',
            nameRu: 'Строительство или ремонт укрытия',
            domain: 'build',
            sideEffects: ['world_place', 'asset_register'],
            run: (ctx, args) => (actions.buildShelter ? actions.buildShelter(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'store_in_chest',
            nameRu: 'Складирование в сундук',
            domain: 'storage',
            sideEffects: ['inventory_store'],
            run: (ctx, args) => (actions.storeInChest ? actions.storeInChest(ctx, args) : { ok: false, reason: 'not_bound' }),
        },
        {
            id: 'inspect_asset',
            nameRu: 'Осмотр постройки на острове',
            domain: 'world',
            run: (ctx, args) => (actions.inspectAsset ? actions.inspectAsset(ctx, args) : { ok: true, status: 'verified' }),
        },
    ];

    for (const def of defaults) {
        registry.register(def);
    }
    return registry;
}
