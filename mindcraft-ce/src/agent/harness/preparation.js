const TOOL_REQUIREMENTS = {
    stone: { category: 'pickaxe', minTier: 'wooden' },
    cobblestone: { category: 'pickaxe', minTier: 'wooden' },
    coal_ore: { category: 'pickaxe', minTier: 'wooden' },
    coal: { category: 'pickaxe', minTier: 'wooden' },
    copper_ore: { category: 'pickaxe', minTier: 'stone' },
    raw_copper: { category: 'pickaxe', minTier: 'stone' },
    iron_ore: { category: 'pickaxe', minTier: 'stone' },
    raw_iron: { category: 'pickaxe', minTier: 'stone' },
    gold_ore: { category: 'pickaxe', minTier: 'iron' },
    diamond_ore: { category: 'pickaxe', minTier: 'iron' },
    deepslate: { category: 'pickaxe', minTier: 'wooden' },
};

const TIER_ORDER = ['wooden', 'stone', 'copper', 'iron', 'diamond', 'netherite'];

export function getBestCarriedTool(counts = {}, category = 'pickaxe') {
    for (let i = TIER_ORDER.length - 1; i >= 0; i--) {
        const name = `${TIER_ORDER[i]}_${category}`;
        if ((counts[name] || 0) > 0) {
            return { name, tier: TIER_ORDER[i], rank: i };
        }
    }
    return null;
}

export function requiredToolForTarget(target) {
    const key = String(target || '').toLowerCase();
    if (TOOL_REQUIREMENTS[key]) return TOOL_REQUIREMENTS[key];
    if (key.includes('ore') || key.includes('stone') || key.includes('deepslate')) {
        return { category: 'pickaxe', minTier: key.includes('iron') || key.includes('copper') ? 'stone' : 'wooden' };
    }
    return null;
}

export function countWoodEquivalents(counts = {}) {
    let logs = 0;
    let planks = 0;
    let sticks = counts.stick || 0;
    for (const [name, qty] of Object.entries(counts)) {
        if (!qty) continue;
        if (name.endsWith('_log') || name.endsWith('_stem')) logs += qty;
        else if (name.endsWith('_planks')) planks += qty;
    }
    return { logs, planks, sticks, totalPlanksPossible: planks + logs * 4 };
}

/**
 * Deterministic pre-flight dependency & temporary infrastructure checker.
 * Returns missing tools/workstations and concrete preparation steps without touching LLM.
 */
export class PreparationEngine {
    assess(goalSpec, worldSnapshot, reservation = null, ownerId = 'prep') {
        const inv = worldSnapshot?.observedFacts?.inventory || { counts: {}, freeSlots: 10 };
        const counts = { ...inv.counts };
        if (reservation) {
            for (const item of Object.keys(counts)) {
                counts[item] = reservation.getAvailable(item, counts[item], ownerId);
            }
        }
        const workstations = worldSnapshot?.observedFacts?.workstations || [];
        const hasNearbyTable = workstations.some((w) => w.name === 'crafting_table');
        const hasNearbyFurnace = workstations.some((w) => w.name === 'furnace');

        const prepSteps = [];
        const tempInfra = [];
        const missingBlockers = [];

        const req = goalSpec?.requiredTool || requiredToolForTarget(goalSpec?.target);
        if (req) {
            const carried = getBestCarriedTool(counts, req.category);
            const neededRank = TIER_ORDER.indexOf(req.minTier);
            if (!carried || carried.rank < neededRank) {
                this._appendToolChainSteps(
                    req,
                    counts,
                    hasNearbyTable,
                    prepSteps,
                    tempInfra,
                    missingBlockers
                );
            } else {
                prepSteps.push({
                    skillId: 'equip_item',
                    args: { item: carried.name },
                    reason: `Экипировать ${carried.name}`,
                });
            }
        }

        if (goalSpec?.needsFurnace && !hasNearbyFurnace) {
            if ((counts.furnace || 0) > 0) {
                prepSteps.push({ skillId: 'place_station', args: { block: 'furnace', temporary: true }, reason: 'Поставить временную печь' });
                tempInfra.push('furnace');
            } else if ((counts.cobblestone || 0) >= 8) {
                prepSteps.push({ skillId: 'craft_item', args: { item: 'furnace', count: 1 } });
                prepSteps.push({ skillId: 'place_station', args: { block: 'furnace', temporary: true } });
                tempInfra.push('furnace');
            } else {
                missingBlockers.push('Нужна печь или 8 булыжника');
            }
        }

        if ((inv.freeSlots ?? 10) < 2) {
            missingBlockers.push('Инвентарь почти полон, нужно сложить лишнее в сундук');
        }

        return {
            ready: prepSteps.length === 0 && missingBlockers.length === 0,
            prepSteps,
            tempInfra,
            missingBlockers,
        };
    }

    _appendToolChainSteps(req, counts, hasNearbyTable, prepSteps, tempInfra, missingBlockers) {
        const tierTool = `${req.minTier}_${req.category}`;
        const wood = countWoodEquivalents(counts);
        let needTable = !hasNearbyTable && (counts.crafting_table || 0) === 0;

        if (!hasNearbyTable) {
            if ((counts.crafting_table || 0) > 0) {
                prepSteps.push({ skillId: 'place_station', args: { block: 'crafting_table', temporary: true } });
                tempInfra.push('crafting_table');
            } else {
                if (wood.totalPlanksPossible < 8) {
                    const needLogs = Math.max(1, Math.ceil((8 - wood.totalPlanksPossible) / 4));
                    prepSteps.push({ skillId: 'gather_block', args: { target: 'oak_log', count: needLogs }, targetCount: needLogs });
                }
                if (wood.planks < 4) {
                    prepSteps.push({ skillId: 'craft_item', args: { item: 'oak_planks', count: 8 } });
                }
                prepSteps.push({ skillId: 'craft_item', args: { item: 'crafting_table', count: 1 } });
                prepSteps.push({ skillId: 'place_station', args: { block: 'crafting_table', temporary: true } });
                tempInfra.push('crafting_table');
                needTable = false;
            }
        }

        if (needTable) {
            prepSteps.push({ skillId: 'place_station', args: { block: 'crafting_table', temporary: true } });
            tempInfra.push('crafting_table');
        }

        if (wood.sticks < 2) {
            if (wood.totalPlanksPossible < 2) {
                prepSteps.push({ skillId: 'gather_block', args: { target: 'oak_log', count: 1 }, targetCount: 1 });
            }
            if (wood.planks < 2) {
                prepSteps.push({ skillId: 'craft_item', args: { item: 'oak_planks', count: 4 } });
            }
            prepSteps.push({ skillId: 'craft_item', args: { item: 'stick', count: 4 } });
        }

        if (req.minTier === 'wooden') {
            prepSteps.push({ skillId: 'craft_item', args: { item: tierTool, count: 1 } });
            prepSteps.push({ skillId: 'equip_item', args: { item: tierTool } });
            return;
        }

        if (req.minTier === 'stone') {
            if ((counts.cobblestone || 0) < 3) {
                const hasWoodPick = (counts[`wooden_${req.category}`] || 0) > 0 || (counts.wooden_pickaxe || 0) > 0;
                if (!hasWoodPick) {
                    prepSteps.push({ skillId: 'craft_item', args: { item: 'wooden_pickaxe', count: 1 } });
                    prepSteps.push({ skillId: 'equip_item', args: { item: 'wooden_pickaxe' } });
                }
                prepSteps.push({ skillId: 'gather_block', args: { target: 'stone', count: 3 - (counts.cobblestone || 0) }, targetCount: 3 - (counts.cobblestone || 0) });
            }
            prepSteps.push({ skillId: 'craft_item', args: { item: tierTool, count: 1 } });
            prepSteps.push({ skillId: 'equip_item', args: { item: tierTool } });
            return;
        }

        if (req.minTier === 'iron' && (counts.iron_ingot || 0) < 3) {
            missingBlockers.push(`Для ${tierTool} нужно не меньше 3 железных слитков`);
            return;
        }

        prepSteps.push({ skillId: 'craft_item', args: { item: tierTool, count: 1 } });
        prepSteps.push({ skillId: 'equip_item', args: { item: tierTool } });
    }
}
