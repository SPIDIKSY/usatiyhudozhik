import Vec3 from 'vec3';
import * as mc from '../../utils/mcdata.js';
import { isActiveThreat } from '../../utils/mob-policy.js';

const TOOL_TIERS = ['netherite', 'diamond', 'iron', 'copper', 'stone', 'golden', 'wooden'];
const TOOL_TYPES = ['pickaxe', 'axe', 'shovel', 'hoe', 'sword'];
const WORKSTATION_NAMES = [
    'crafting_table', 'furnace', 'blast_furnace', 'smoker',
    'chest', 'trapped_chest', 'barrel', 'anvil', 'chipped_anvil', 'damaged_anvil', 'smithing_table',
];
const VALUABLE_RESOURCE_NAMES = [
    'oak_log', 'birch_log', 'spruce_log', 'dark_oak_log', 'acacia_log', 'jungle_log', 'cherry_log', 'mangrove_log',
    'coal_ore', 'deepslate_coal_ore', 'iron_ore', 'deepslate_iron_ore',
    'copper_ore', 'deepslate_copper_ore', 'gold_ore', 'deepslate_gold_ore',
    'diamond_ore', 'deepslate_diamond_ore', 'cobblestone', 'stone',
    'wheat', 'carrots', 'potatoes', 'sugar_cane', 'water',
];

function safeBlockAt(bot, pos) {
    if (typeof bot?.blockAt !== 'function' || !pos) return null;
    try {
        return bot.blockAt(pos) || null;
    } catch {
        return null;
    }
}

function getArmorSlot(bot, slotIndex) {
    const slot = bot?.inventory?.slots?.[slotIndex];
    if (!slot) return null;
    return formatItemDurability(bot, slot);
}

function formatItemDurability(bot, item) {
    if (!item) return null;
    const registryItem = bot?.registry?.itemsByName?.[item.name] || bot?.registry?.items?.[item.type];
    const maxDurability = registryItem?.maxDurability || item.maxDurability || null;
    const used = Number.isFinite(item.durabilityUsed) ? item.durabilityUsed : 0;
    const remaining = maxDurability ? Math.max(0, maxDurability - used) : null;
    const pct = maxDurability && remaining != null ? Math.round((remaining / maxDurability) * 100) : null;
    return {
        name: item.name,
        count: item.count ?? 1,
        maxDurability,
        remainingDurability: remaining,
        durabilityPct: pct,
        lowDurability: pct != null && pct <= 15,
    };
}

function detectToolMeta(name) {
    if (!name || typeof name !== 'string') return null;
    const category = TOOL_TYPES.find((type) => name === type || name.endsWith(`_${type}`));
    if (!category) return null;
    const tier = TOOL_TIERS.find((t) => name.startsWith(`${t}_`)) || 'other';
    return { category, tier };
}

function describeDayPhase(timeOfDay) {
    if (!Number.isFinite(timeOfDay)) return 'неизвестно';
    const t = ((timeOfDay % 24000) + 24000) % 24000;
    if (t < 1000) return 'рассвет';
    if (t < 12000) return 'день';
    if (t < 13500) return 'закат';
    if (t < 23000) return 'ночь';
    return 'рассвет';
}

function detectWaterAndShore(bot, pos) {
    const feetBlock = pos ? safeBlockAt(bot, pos.floored()) : null;
    const headBlock = pos ? safeBlockAt(bot, pos.floored().offset(0, 1, 0)) : null;
    const belowBlock = pos ? safeBlockAt(bot, pos.floored().offset(0, -1, 0)) : null;

    const inWater = Boolean(bot?.entity?.isInWater || feetBlock?.name === 'water' || headBlock?.name === 'water');
    const inLava = Boolean(bot?.entity?.isInLava || feetBlock?.name === 'lava' || headBlock?.name === 'lava');
    const underwater = headBlock?.name === 'water';

    let nearestDryLand = null;
    if ((inWater || inLava) && pos && typeof bot?.blockAt === 'function') {
        const base = pos.floored();
        let bestDist = Infinity;
        for (let r = 1; r <= 12; r++) {
            for (let dx = -r; dx <= r; dx++) {
                for (let dz = -r; dz <= r; dz++) {
                    if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
                    for (const dy of [0, 1, -1, 2]) {
                        const floorPos = new Vec3(base.x + dx, base.y + dy - 1, base.z + dz);
                        const feetPos = floorPos.offset(0, 1, 0);
                        const headPos = floorPos.offset(0, 2, 0);
                        const floor = safeBlockAt(bot, floorPos);
                        const feet = safeBlockAt(bot, feetPos);
                        const head = safeBlockAt(bot, headPos);
                        if (!floor || !feet || !head) continue;
                        if (floor.boundingBox !== 'block' || floor.name === 'water' || floor.name === 'lava') continue;
                        if (feet.name !== 'air' || head.name !== 'air') continue;
                        const dist = pos.distanceTo(feetPos);
                        if (dist < bestDist) {
                            bestDist = dist;
                            nearestDryLand = { x: feetPos.x, y: feetPos.y, z: feetPos.z, distance: Number(dist.toFixed(1)) };
                        }
                    }
                }
            }
            if (nearestDryLand) break;
        }
    }

    return {
        inWater,
        inLava,
        underwater,
        feetBlock: feetBlock ? feetBlock.name : 'unknown',
        headBlock: headBlock ? headBlock.name : 'unknown',
        belowBlock: belowBlock ? belowBlock.name : 'unknown',
        nearestDryLand,
    };
}

function summarizeEntities(bot, pos) {
    const players = [];
    const hostiles = [];
    const passives = [];
    const drops = [];
    const entities = Object.values(bot?.entities || {});
    for (const entity of entities) {
        if (!entity || entity === bot?.entity || !entity.position || !pos) continue;
        const dist = Number(pos.distanceTo(entity.position).toFixed(1));
        if (dist > 36) continue;
        if (entity.type === 'player' && entity.username) {
            players.push({ name: entity.username, distance: dist, position: entity.position.floored() });
        } else if (entity.name === 'item' || entity.type === 'object') {
            drops.push({ name: entity.name || 'item', distance: dist, position: entity.position.floored() });
        } else if (entity.type === 'hostile' || entity.type === 'mob') {
            const threat = isActiveThreat(bot, entity);
            if (threat) {
                hostiles.push({ name: entity.name, distance: dist, position: entity.position.floored(), activeThreat: true });
            } else {
                passives.push({ name: entity.name, distance: dist, activeThreat: false });
            }
        } else {
            const isBaby = typeof entity.metadata?.[16] === 'boolean' ? entity.metadata[16] : false;
            passives.push({ name: entity.name || entity.type, distance: dist, isBaby });
        }
    }
    const byDist = (a, b) => a.distance - b.distance;
    players.sort(byDist);
    hostiles.sort(byDist);
    passives.sort(byDist);
    drops.sort(byDist);
    return { players, hostiles, passives, drops };
}

function scanLoadedBlocks(bot, blockNames, maxDistance = 24, maxPerKind = 3) {
    if (typeof bot?.findBlocks !== 'function') return [];
    const results = [];
    const pos = bot.entity?.position;
    if (!pos) return results;
    for (const name of blockNames) {
        const id = mc.getBlockId(name);
        if (id == null) continue;
        let coords;
        try {
            coords = bot.findBlocks({ matching: id, maxDistance, count: maxPerKind }) || [];
        } catch {
            coords = [];
        }
        for (const p of coords) {
            results.push({
                name,
                x: p.x,
                y: p.y,
                z: p.z,
                distance: Number(Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z).toFixed(1)),
            });
        }
    }
    results.sort((a, b) => a.distance - b.distance);
    return results;
}

function collectInventorySnapshot(bot) {
    const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
    const counts = {};
    const tools = [];
    for (const item of items) {
        if (!item?.name) continue;
        counts[item.name] = (counts[item.name] || 0) + (item.count ?? 1);
        const meta = detectToolMeta(item.name);
        if (meta) {
            tools.push({ ...meta, ...formatItemDurability(bot, item) });
        }
    }
    const emptySlotCount = typeof bot?.inventory?.emptySlotCount === 'function'
        ? bot.inventory.emptySlotCount()
        : Math.max(0, 36 - items.length);

    return {
        counts,
        uniqueItems: Object.keys(counts).length,
        usedSlots: items.length,
        freeSlots: emptySlotCount,
        heldItem: formatItemDurability(bot, bot?.heldItem || null),
        offHand: getArmorSlot(bot, 45),
        equipment: {
            helmet: getArmorSlot(bot, 5),
            chestplate: getArmorSlot(bot, 6),
            leggings: getArmorSlot(bot, 7),
            boots: getArmorSlot(bot, 8),
        },
        tools,
    };
}

function detectCraftableNow(bot, counts, nearbyWorkstations) {
    if (typeof bot?.recipesFor !== 'function') return [];
    const hasTable = nearbyWorkstations.some((ws) => ws.name === 'crafting_table' && ws.distance <= 5);
    const probes = [
        'oak_planks', 'stick', 'crafting_table', 'chest', 'furnace', 'torch',
        'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'wooden_axe', 'stone_axe',
        'stone_sword', 'iron_sword', 'bread',
    ];
    const tableBlock = hasTable ? { name: 'crafting_table' } : null;
    const ready = [];
    for (const itemName of probes) {
        const id = mc.getItemId(itemName);
        if (id == null) continue;
        try {
            const withoutTable = bot.recipesFor(id, null, 1, null);
            if (withoutTable?.length) {
                ready.push(itemName);
                continue;
            }
            if (tableBlock) {
                const withTable = bot.recipesFor(id, null, 1, tableBlock);
                if (withTable?.length) ready.push(`${itemName}(верстак)`);
            }
        } catch {
            // Skip incomplete mock registry items
        }
    }
    if ((counts.oak_log || 0) > 0 && !ready.includes('oak_planks')) ready.push('oak_planks');
    return ready.slice(0, 12);
}

export class WorldEngine {
    constructor(agentOrBot, options = {}) {
        this.agent = agentOrBot?.bot ? agentOrBot : null;
        this.bot = agentOrBot?.bot || agentOrBot;
        this.hearing = options.hearing || this.agent?.hearing || null;
        this.assetRegistry = options.assetRegistry || this.agent?.assetRegistry || null;
        this.motionArbiter = options.motionArbiter || this.agent?.motionArbiter || null;
        this.lastSnapshot = null;
    }

    capture(now = Date.now()) {
        const bot = this.bot;
        const rawPos = bot?.entity?.position || null;
        const pos = rawPos ? new Vec3(rawPos.x, rawPos.y, rawPos.z) : null;
        const dimension = bot?.game?.dimension || 'unknown';
        const timeOfDay = bot?.time?.timeOfDay ?? null;
        const weather = bot?.thunderState > 0 ? 'гроза' : (bot?.isRaining ? 'дождь' : 'ясно');

        const inv = collectInventorySnapshot(bot);
        const waterState = detectWaterAndShore(bot, pos);
        const entities = summarizeEntities(bot, pos);
        const workstations = scanLoadedBlocks(bot, WORKSTATION_NAMES, 24, 3);
        const nearbyResources = scanLoadedBlocks(bot, VALUABLE_RESOURCE_NAMES, 20, 2);
        const recentSounds = this.hearing ? this.hearing.getRecentSounds({ now, limit: 8 }) : [];
        const soundThreats = recentSounds.filter((s) => s.dangerous);
        const craftable = detectCraftableNow(bot, inv.counts, workstations);

        const effects = Array.isArray(bot?.effects)
            ? bot.effects
            : Object.values(bot?.entity?.effects || {}).map((e) => ({
                id: e.id,
                name: bot?.registry?.effects?.[e.id]?.name || `effect_${e.id}`,
                amplifier: e.amplifier ?? 0,
                duration: e.duration ?? 0,
            }));

        const maxSeverity = soundThreats.some((s) => s.severity === 'critical')
            ? 'critical'
            : (entities.hostiles.some((h) => h.distance <= 6) || waterState.inLava || (bot?.entity?.onFire)
                ? 'high'
                : (entities.hostiles.length > 0 || soundThreats.length > 0 ? 'medium' : 'none'));

        const observedFacts = {
            username: bot?.username || this.agent?.name || 'UsatyiHudojnik',
            health: bot?.health ?? null,
            maxHealth: 20,
            food: bot?.food ?? null,
            saturation: bot?.foodSaturation ?? null,
            oxygen: bot?.oxygenLevel ?? 20,
            effects,
            position: pos ? { x: Number(pos.x.toFixed(1)), y: Number(pos.y.toFixed(1)), z: Number(pos.z.toFixed(1)) } : null,
            dimension,
            time: { timeOfDay, phase: describeDayPhase(timeOfDay), weather },
            waterState,
            inventory: inv,
            craftable,
            nearbyResources: nearbyResources.slice(0, 12),
            workstations: workstations.slice(0, 12),
            visibleEntities: entities,
            sounds: recentSounds,
            threats: {
                maxSeverity,
                creeperVisual: entities.hostiles.some((h) => h.name === 'creeper' && h.distance <= 8),
                creeperSound: soundThreats.some((s) => s.kind === 'creeper_prime' && (s.distance == null || s.distance <= 12)),
                lowHealth: Number.isFinite(bot?.health) && bot.health <= 7,
                lowFood: Number.isFinite(bot?.food) && bot.food <= 6,
                lowOxygen: Number.isFinite(bot?.oxygenLevel) && bot.oxygenLevel <= 6,
                inLavaOrFire: Boolean(waterState.inLava || bot?.entity?.onFire),
            },
            routeState: this.motionArbiter?.getStatus?.() || {
                owner: null,
                moving: Boolean(bot?.pathfinder?.isMoving?.()),
            },
            taskState: this.agent?.harness?.state?.activeTask || this.agent?.taskMemory?.getActiveSummary?.() || null,
        };

        const staleObservations = [];
        const assumptions = [];

        if (this.assetRegistry?.listAssets) {
            const assets = this.assetRegistry.listAssets({ dimension });
            for (const asset of assets) {
                const posVec = asset.x != null ? new Vec3(asset.x, asset.y, asset.z) : null;
                const loaded = posVec ? safeBlockAt(bot, posVec) !== null : false;
                if (!loaded) {
                    staleObservations.push({
                        kind: 'asset',
                        name: asset.name || asset.kind,
                        coords: posVec ? { x: asset.x, y: asset.y, z: asset.z } : null,
                        status: 'unverified_unloaded',
                        observedAt: asset.updatedAt || asset.createdAt || null,
                    });
                }
            }
        }

        if (waterState.feetBlock === 'unknown' || waterState.belowBlock === 'unknown') {
            assumptions.push({
                kind: 'unloaded_chunk',
                hypothesis: 'Чанк под ногами или рядом ещё не прогружен',
                basis: 'blockAt вернул null',
                confidence: 0.9,
            });
        }
        if (waterState.inWater && !waterState.nearestDryLand) {
            assumptions.push({
                kind: 'water_exit_search',
                hypothesis: 'Ближайший берег дальше радиуса сканирования 12 блоков или чанк не прогружен',
                basis: 'бот в воде, суша не найдена в пределах 12 блоков',
                confidence: 0.75,
            });
        }
        if (soundThreats.some((s) => s.occluded === true)) {
            assumptions.push({
                kind: 'occluded_sound',
                hypothesis: 'Источники опасных звуков могут находиться в пещере или за стеной',
                basis: 'между ботом и источником звука есть плотные блоки',
                confidence: 0.7,
            });
        }

        const snapshot = {
            timestamp: now,
            observedFacts,
            staleObservations,
            assumptions,
        };
        this.lastSnapshot = snapshot;
        return snapshot;
    }

    getPromptSlice(mode = 'chat') {
        const snap = this.capture();
        const f = snap.observedFacts;
        const pos = f.position ? `${Math.round(f.position.x)}, ${Math.round(f.position.y)}, ${Math.round(f.position.z)}` : 'неизвестно';
        const held = f.heldItem ? `${f.heldItem.name}${f.heldItem.remainingDurability != null ? `(${f.heldItem.remainingDurability}/${f.heldItem.maxDurability})` : ''}` : 'пусто';
        const invList = Object.entries(f.inventory.counts).slice(0, 14).map(([k, v]) => `${k}:${v}`).join(', ') || 'пусто';
        const visiblePlayers = f.visibleEntities.players.length > 0
            ? f.visibleEntities.players.slice(0, 6).map((p) => `${p.name} (${p.distance}м, у ${p.position.x},${p.position.y},${p.position.z})`).join('; ')
            : 'рядом никого не видно';
        const lines = [
            `[ТВОИ ДАННЫЕ (${f.username}, это ТЫ сам, не путай с SPIDIDY и PiDiDi)]`,
            `Твоя позиция: (${pos}) ${f.dimension} | HP ${f.health ?? '?'}/20 | еда ${f.food ?? '?'}/20${f.waterState.inWater ? ' | В ВОДЕ' : ''}${f.waterState.inLava ? ' | В ЛАВЕ' : ''}`,
            `Твоя рука: ${held} | Рюкзак: ${invList}`,
            `[ДРУГИЕ ИГРОКИ РЯДОМ]: ${visiblePlayers}`,
        ];
        if (mode === 'plan' || mode === 'combat') {
            lines.push(`Время: ${f.time.phase}, погода: ${f.time.weather} | Свободных слотов: ${f.inventory.freeSlots}`);
            const tools = f.inventory.tools.map((t) => `${t.name}(${t.durabilityPct ?? '?'}%)`).join(', ');
            if (tools) lines.push(`Инструменты: ${tools}`);
            const hosts = f.visibleEntities.hostiles.slice(0, 5).map((h) => `${h.name}(${h.distance}м)`).join(', ');
            if (hosts) lines.push(`Враги: ${hosts}`);
            if (f.sounds.length > 0) lines.push(this.hearing.getSummary(snap.timestamp));
            if (f.workstations.length > 0) {
                lines.push(`Станции: ${f.workstations.slice(0, 5).map((w) => `${w.name}(${w.distance}м)`).join(', ')}`);
            }
        }
        if (snap.staleObservations.length > 0 && mode === 'plan') {
            lines.push(`[УСТАРЕВШИЕ НАБЛЮДЕНИЯ]: ${snap.staleObservations.slice(0, 4).map((s) => `${s.name}(не прогружен)`).join(', ')}`);
        }
        if (snap.assumptions.length > 0 && mode === 'plan') {
            lines.push(`[ПРЕДПОЛОЖЕНИЯ]: ${snap.assumptions.map((a) => a.hypothesis).join('; ')}`);
        }
        return lines.join('\n');
    }
}
