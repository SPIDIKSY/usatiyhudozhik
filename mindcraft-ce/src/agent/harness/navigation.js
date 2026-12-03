import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import * as mc from '../../utils/mcdata.js';
import { allowedAt, safeFloor } from './territory.js';
import { MOTION_PRIORITY } from './motion-arbiter.js';

const TIER_RANK = {
    wooden: 1,
    golden: 2,
    stone: 3,
    copper: 4,
    iron: 5,
    diamond: 6,
    netherite: 7,
};

const NEVER_AUTO_BREAK = new Set([
    'chest', 'trapped_chest', 'barrel', 'ender_chest', 'furnace', 'blast_furnace',
    'smoker', 'crafting_table', 'bed', 'glass', 'glass_pane', 'tinted_glass',
    'bedrock', 'spawner', 'obsidian', 'crying_obsidian', 'enchanting_table',
    'anvil', 'chipped_anvil', 'damaged_anvil', 'beacon', 'hopper',
]);

function getBlockId(bot, name) {
    const id = bot?.registry?.blocksByName?.[name]?.id;
    if (id != null) return id;
    try {
        return mc.getBlockId(name);
    } catch {
        return null;
    }
}

function getToolTierScore(itemName) {
    for (const [tier, score] of Object.entries(TIER_RANK)) {
        if (itemName.startsWith(`${tier}_`)) return score;
    }
    return 0;
}

export function selectBestTool(bot, block) {
    if (!bot || !block) return null;
    const items = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    if (items.length === 0) return null;

    if (typeof bot.pathfinder?.bestHarvestTool === 'function') {
        try {
            const best = bot.pathfinder.bestHarvestTool(block);
            if (best && (!block.harvestTools || block.canHarvest?.(best.type))) {
                return best;
            }
        } catch {
            // Fall through to deterministic ranking
        }
    }

    const candidates = items.filter((item) => {
        if (!block.harvestTools) return true;
        return typeof block.canHarvest === 'function'
            ? Boolean(block.canHarvest(item.type))
            : Boolean(block.harvestTools[item.type]);
    });
    if (candidates.length === 0) return null;

    candidates.sort((a, b) => {
        const tierDiff = getToolTierScore(b.name) - getToolTierScore(a.name);
        if (tierDiff !== 0) return tierDiff;
        const aMax = bot.registry?.itemsByName?.[a.name]?.maxDurability || a.maxDurability || 100;
        const bMax = bot.registry?.itemsByName?.[b.name]?.maxDurability || b.maxDurability || 100;
        const aRem = aMax - (a.durabilityUsed || 0);
        const bRem = bMax - (b.durabilityUsed || 0);
        return bRem - aRem;
    });

    return candidates[0];
}

/**
 * Check whether breaking `block` is allowed by territory, AssetRegistry, block safety, and tool tier.
 */
export function canBreakSafely(bot, block, options = {}) {
    if (!block || block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') {
        return { ok: true, reason: 'air' };
    }
    if (block.name === 'water' || block.name === 'lava') {
        return { ok: false, reason: 'liquid' };
    }
    if (block.position && !allowedAt(bot, block.position)) {
        return { ok: false, reason: 'outside_territory' };
    }
    const dimension = bot?.game?.dimension || 'overworld';
    const assetRegistry = options.assetRegistry || bot?.harness?.assetRegistry;
    if (block.position && assetRegistry?.isProtectedBlock?.(block.position, dimension)) {
        return { ok: false, reason: 'protected_asset' };
    }
    if (!options.allowProtectedBreak && (NEVER_AUTO_BREAK.has(block.name) || block.name.endsWith('_bed') || block.name.endsWith('_shulker_box'))) {
        return { ok: false, reason: 'protected_block_type' };
    }

    const requiresTool = Boolean(block.harvestTools && Object.keys(block.harvestTools).length > 0);
    if (requiresTool) {
        const tool = selectBestTool(bot, block);
        const canHarvestWithTool = tool
            ? (typeof block.canHarvest === 'function' ? Boolean(block.canHarvest(tool.type)) : Boolean(block.harvestTools[tool.type]))
            : false;
        if (!canHarvestWithTool) {
            return { ok: false, reason: 'missing_required_tool', neededFor: block.name };
        }
        const maxDigMs = Number.isFinite(options.maxDigTimeMs) ? options.maxDigTimeMs : 6000;
        if (typeof block.digTime === 'function') {
            const ms = block.digTime(tool.type, false, false, false);
            if (Number.isFinite(ms) && ms > maxDigMs) {
                return { ok: false, reason: 'dig_too_slow', digMs: ms, tool: tool.name };
            }
        }
        return { ok: true, reason: 'harvestable', tool };
    }

    return { ok: true, reason: 'hand_breakable' };
}

export function createSafeMovements(bot, options = {}) {
    const movements = new pf.Movements(bot);
    movements.canDig = options.allowDig === true;
    movements.allow1by1towers = options.allowTowering === true;
    movements.allowParkour = options.allowParkour === true;
    movements.canOpenDoors = options.canOpenDoors !== false;
    movements.digCost = options.allowDig ? (options.digCost ?? 8) : 1000;
    movements.placeCost = options.placeCost ?? 4;
    movements.liquidCost = options.liquidCost ?? 6;
    if (!options.allowScaffolding) {
        movements.scafoldingBlocks = [];
    }

    for (const blockName of NEVER_AUTO_BREAK) {
        const id = getBlockId(bot, blockName);
        if (id != null) movements.blocksCantBreak.add(id);
    }
    if (Array.isArray(bot?.registry?.blocksArray)) {
        for (const def of bot.registry.blocksArray) {
            if (def?.name?.endsWith('_bed') || def?.name?.endsWith('_shulker_box')) {
                movements.blocksCantBreak.add(def.id);
            }
        }
    }

    const origSafeToBreak = typeof movements.safeToBreak === 'function'
        ? movements.safeToBreak.bind(movements)
        : () => true;

    movements.safeToBreak = (block) => {
        if (!movements.canDig) return false;
        if (!origSafeToBreak(block)) return false;
        return canBreakSafely(bot, block, options).ok;
    };

    return movements;
}

export function findNearestDryShore(bot, maxRadius = 16) {
    const pos = bot?.entity?.position;
    if (!pos || typeof bot?.blockAt !== 'function') return null;
    const base = pos.floored();
    let best = null;
    let bestScore = -Infinity;

    for (let r = 1; r <= maxRadius; r++) {
        for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
                if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
                for (const dy of [0, 1, -1, 2]) {
                    const floorPos = new Vec3(base.x + dx, base.y + dy - 1, base.z + dz);
                    const feetPos = floorPos.offset(0, 1, 0);
                    const headPos = floorPos.offset(0, 2, 0);
                    if (!allowedAt(bot, feetPos)) continue;
                    const floor = bot.blockAt(floorPos);
                    const feet = bot.blockAt(feetPos);
                    const head = bot.blockAt(headPos);
                    if (!floor || !feet || !head) continue;
                    if (!safeFloor(floor)) continue;
                    if (feet.name !== 'air' || head.name !== 'air') continue;

                    const dist = pos.distanceTo(feetPos);
                    const climbPenalty = Math.max(0, feetPos.y - base.y) * 1.5;
                    const score = -dist - climbPenalty;
                    if (score > bestScore) {
                        bestScore = score;
                        best = feetPos;
                    }
                }
            }
        }
        if (best) return best;
    }
    return null;
}

function isInWaterNow(bot) {
    const pos = bot?.entity?.position;
    if (!pos) return false;
    if (bot.entity.isInWater) return true;
    if (typeof bot.blockAt !== 'function') return false;
    const feet = bot.blockAt(pos.floored());
    const head = bot.blockAt(pos.floored().offset(0, 1, 0));
    return feet?.name === 'water' || head?.name === 'water';
}

export async function escapeWater(bot, arbiter = null, options = {}) {
    if (!bot?.entity?.position) return { ok: false, reason: 'no_bot_entity' };
    if (!isInWaterNow(bot)) return { ok: true, reason: 'already_dry' };

    const providedToken = options.leaseToken ?? null;
    const ownsProvided = Boolean(arbiter && providedToken != null && arbiter.isOwner(providedToken));
    if (arbiter && providedToken != null && !ownsProvided) {
        return { ok: false, status: 'preempted', reason: 'stale_motion_token' };
    }
    const lease = ownsProvided
        ? null
        : arbiter?.acquire('water_escape', options.priority || MOTION_PRIORITY.REFLEX, 'Выход из воды');
    if (arbiter && !ownsProvided && !lease?.ok) {
        return { ok: false, reason: 'arbiter_blocked', blockedBy: lease?.blockedBy };
    }
    const token = ownsProvided ? providedToken : (lease?.token ?? 'water_escape');

    const maxMs = Number.isFinite(options.maxMs) ? options.maxMs : 6000;
    const deadline = Date.now() + maxMs;
    const stepMs = Number.isFinite(options.stepMs) ? options.stepMs : 200;

    try {
        while (!bot.interrupt_code && !options.isAborted?.() && Date.now() < deadline) {
            if (arbiter && !arbiter.isOwner(token)) {
                return { ok: false, status: 'preempted', reason: 'motion_preempted' };
            }
            if (!isInWaterNow(bot)) {
                return { ok: true, reason: 'reached_dry_land', position: bot.entity.position.floored() };
            }

            const pos = bot.entity.position;
            const head = typeof bot.blockAt === 'function' ? bot.blockAt(pos.floored().offset(0, 1, 0)) : null;
            const needSurface = head?.name === 'water';
            arbiter?.setControlState(token, 'jump', needSurface) ?? bot.setControlState?.('jump', needSurface);

            const shore = findNearestDryShore(bot, options.maxRadius || 16);
            if (shore && bot.pathfinder) {
                const waterMoves = createSafeMovements(bot, { allowDig: false, liquidCost: 1, allowParkour: true });
                arbiter?.setMovements(token, waterMoves) ?? bot.pathfinder.setMovements?.(waterMoves);
                arbiter?.setGoal(token, new pf.goals.GoalNear(shore.x, shore.y, shore.z, 1), true)
                    ?? bot.pathfinder.setGoal?.(new pf.goals.GoalNear(shore.x, shore.y, shore.z, 1), true);
                if (typeof bot.lookAt === 'function') {
                    const looked = arbiter
                        ? await arbiter.lookAt(token, shore.offset(0.5, 1, 0.5))
                        : (await bot.lookAt(shore.offset(0.5, 1, 0.5)), true);
                    if (arbiter && !looked) {
                        return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                    }
                }
                if (pos.distanceTo(shore) <= 2.4 && shore.y >= pos.y - 0.1) {
                    arbiter?.setControlState(token, 'jump', true) ?? bot.setControlState?.('jump', true);
                    arbiter?.setControlState(token, 'forward', true) ?? bot.setControlState?.('forward', true);
                }
            } else {
                // Unknown or wide water: swim upward + forward safely without diving deeper
                arbiter?.setControlState(token, 'jump', true) ?? bot.setControlState?.('jump', true);
                arbiter?.setControlState(token, 'forward', true) ?? bot.setControlState?.('forward', true);
            }
            await new Promise((r) => setTimeout(r, stepMs));
        }

        const escaped = !isInWaterNow(bot);
        return escaped
            ? { ok: true, reason: 'reached_dry_land', position: bot.entity.position.floored() }
            : { ok: false, reason: bot.interrupt_code ? 'interrupted' : 'shore_not_reached' };
    } finally {
        if (!arbiter || arbiter.isOwner(token)) {
            arbiter?.clearControls(token) ?? bot.clearControlStates?.();
            try {
                bot.pathfinder?.stop?.();
            } catch {
                // Ignore mock stop gaps
            }
        }
        lease?.release?.();
    }
}

export async function searchPathSlices(bot, movements, goal, timeoutMs = 1000, shouldStop = null) {
    if (!bot?.pathfinder?.getPathFromTo || !bot.entity?.position) {
        return bot?.pathfinder?.getPathTo?.(movements, goal, timeoutMs) ?? { status: 'noPath', path: [] };
    }
    movements.updateLavaAvoidance?.();
    let last = { status: 'partial', path: [] };
    const deadline = Date.now() + Math.max(200, timeoutMs + 500);
    let slices = 0;
    const iter = bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout: timeoutMs });
    for (const step of iter) {
        last = step.result || last;
        slices++;
        if (last.status !== 'partial' || bot.interrupt_code || shouldStop?.() || Date.now() > deadline || slices >= 200) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return last;
}

export async function navigateSafely(bot, goal, options = {}) {
    if (!bot?.pathfinder || !bot.entity?.position) {
        return { ok: false, status: 'unavailable', reason: 'no_pathfinder', stepsTried: [] };
    }
    if (bot.interrupt_code || options.isAborted?.()) {
        return { ok: false, status: 'interrupted', reason: 'interrupt_code', stepsTried: [] };
    }

    const arbiter = options.arbiter || bot.harness?.motionArbiter || bot.harness3?.motionArbiter || null;
    const owner = options.owner || 'navigation';
    const providedToken = options.leaseToken ?? null;
    const ownsProvided = Boolean(arbiter && providedToken != null && arbiter.isOwner(providedToken));
    if (arbiter && providedToken != null && !ownsProvided) {
        return { ok: false, status: 'preempted', reason: 'stale_motion_token', stepsTried: [] };
    }
    const lease = ownsProvided
        ? null
        : arbiter?.acquire(owner, options.priority || MOTION_PRIORITY.TASK, options.reason || 'Безопасная навигация');
    if (arbiter && !ownsProvided && !lease?.ok) {
        return { ok: false, status: 'blocked', reason: 'arbiter_blocked', blockedBy: lease?.blockedBy, stepsTried: [] };
    }
    const token = ownsProvided ? providedToken : (lease?.token ?? owner);
    const shouldStop = () => Boolean(bot.interrupt_code || options.isAborted?.() || (arbiter && !arbiter.isOwner(token)));
    const stepsTried = [];

    try {
        if (isInWaterNow(bot) && options.escapeWaterFirst !== false) {
            stepsTried.push('escape_water');
            const shoreRes = await escapeWater(bot, arbiter, {
                maxMs: 3500,
                leaseToken: arbiter ? token : null,
                isAborted: options.isAborted,
            });
            if (bot.interrupt_code || options.isAborted?.()) {
                return { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
            if (arbiter && !arbiter.isOwner(token)) {
                return { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried };
            }
            if (!shoreRes.ok && options.requireDryStart) {
                return { ok: false, status: 'water_trapped', reason: shoreRes.reason, stepsTried };
            }
        }

        const strategies = [
            { name: 'strict_non_destructive', allowDig: false, allowParkour: false },
            { name: 'parkour_non_destructive', allowDig: false, allowParkour: true },
        ];
        if (options.allowDig === true) {
            strategies.push({ name: 'guarded_dig', allowDig: true, allowParkour: true, assetRegistry: options.assetRegistry });
        }

        let chosenMovements = null;
        let lastSearch = null;
        for (const strat of strategies) {
            if (shouldStop()) {
                return (arbiter && !arbiter.isOwner(token))
                    ? { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried }
                    : { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
            stepsTried.push(strat.name);
            const moves = createSafeMovements(bot, strat);
            const res = await searchPathSlices(bot, moves, goal, options.searchTimeoutMs || 900, shouldStop);
            if (bot.interrupt_code || options.isAborted?.()) {
                return { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
            if (arbiter && !arbiter.isOwner(token)) {
                return { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried };
            }
            lastSearch = res;
            if (res?.status === 'success') {
                chosenMovements = moves;
                break;
            }
        }

        if (!chosenMovements) {
            if (shouldStop()) {
                return (arbiter && !arbiter.isOwner(token))
                    ? { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried }
                    : { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
            // Try bounded unstick step before declaring NoPath so Planner can adapt (bridge/stairs/alternative).
            stepsTried.push('unstick_retry');
            const fallbackMoves = createSafeMovements(bot, { allowDig: false, allowParkour: true });
            const retryRes = await searchPathSlices(bot, fallbackMoves, goal, 700, shouldStop);
            if (bot.interrupt_code || options.isAborted?.()) {
                return { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
            if (arbiter && !arbiter.isOwner(token)) {
                return { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried };
            }
            if (retryRes?.status === 'success') {
                chosenMovements = fallbackMoves;
            } else {
                return {
                    ok: false,
                    status: 'no_path',
                    reason: retryRes?.status || lastSearch?.status || 'noPath',
                    stepsTried,
                };
            }
        }

        if (arbiter) {
            if (!arbiter.setMovements(token, chosenMovements)) {
                return { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried };
            }
            const arrived = await arbiter.goto(token, goal);
            if (!arrived || options.isAborted?.() || bot.interrupt_code) {
                return (!arrived || !arbiter.isOwner(token))
                    ? { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried }
                    : { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
        } else {
            bot.pathfinder.setMovements?.(chosenMovements);
            await bot.pathfinder.goto(goal);
            if (bot.interrupt_code || options.isAborted?.()) {
                return { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
            }
        }
        return { ok: true, status: 'arrived', reason: 'ok', stepsTried };
    } catch (err) {
        if (arbiter && !arbiter.isOwner(token)) {
            return { ok: false, status: 'preempted', reason: 'motion_preempted', stepsTried };
        }
        if (bot.interrupt_code || options.isAborted?.()) {
            return { ok: false, status: 'interrupted', reason: 'interrupted', stepsTried };
        }
        return { ok: false, status: 'error', reason: err?.message || String(err), stepsTried };
    } finally {
        lease?.release?.();
    }
}
