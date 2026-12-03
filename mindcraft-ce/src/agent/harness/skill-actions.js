import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import * as skills from '../library/skills.js';
import * as mc from '../../utils/mcdata.js';
import { count, housePlan, inventory } from './policy.js';
import {
    buildHouseStep,
    findFlat,
    fishOne,
    gather,
    giveAll,
    houseProgress,
    makeItem,
    nearby,
    plannedHouse,
    plantOne,
} from './scenarios.js';
import { canBreakSafely, escapeWater, navigateSafely } from './navigation.js';
import { MOTION_PRIORITY } from './motion-arbiter.js';
import { allowedAt, safeFloor } from './territory.js';
import { getPrimaryOwner } from './player-config.js';
import { getBestCarriedTool, requiredToolForTarget } from './preparation.js';

const OUTPUT_ITEM_MAP = {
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

const CHEST_NAMES = ['chest', 'trapped_chest', 'barrel'];
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken']);

function countMatches(bot, itemName) {
    const outName = OUTPUT_ITEM_MAP[itemName];
    if (outName && outName !== itemName) {
        return Math.max(count(bot, itemName), count(bot, outName));
    }
    return count(bot, itemName);
}

const TIER_RANK = { wooden: 1, golden: 2, stone: 3, copper: 4, iron: 5, diamond: 6, netherite: 7 };

function hasRequiredToolTier(bot, reqTool) {
    if (!reqTool) return true;
    const best = getBestCarriedTool(inventory(bot), reqTool.category);
    if (!best) return false;
    return (TIER_RANK[best.tier] || 0) >= (TIER_RANK[reqTool.minTier] || 1);
}

function resolveToken(ctx, arbiter, owner, priority, reason) {
    if (ctx?.isAborted?.()) {
        return { ok: false, status: 'cancelled', reason: 'interrupted' };
    }
    if (!arbiter) {
        return {
            ok: true,
            token: null,
            owned: false,
            release: () => {},
            isActive: () => !ctx?.isAborted?.(),
        };
    }
    if (ctx?.leaseToken != null) {
        if (!arbiter.isOwner(ctx.leaseToken)) {
            return { ok: false, status: 'preempted', reason: 'stale_motion_token' };
        }
        return {
            ok: true,
            token: ctx.leaseToken,
            owned: false,
            release: () => {},
            isActive: () => Boolean(!ctx?.isAborted?.() && arbiter.isOwner(ctx.leaseToken)),
        };
    }
    const lease = arbiter.acquire(owner, priority, reason, { onPreempt: ctx?.onPreempt });
    if (!lease?.ok) return { ok: false, status: 'blocked', reason: 'arbiter_blocked', blockedBy: lease?.blockedBy };
    return {
        ok: true,
        token: lease.token,
        owned: true,
        release: lease.release,
        isActive: () => Boolean(!ctx?.isAborted?.() && arbiter.isOwner(lease.token)),
    };
}

function leaseError(lease) {
    if (lease.status === 'cancelled') return { ok: false, status: 'cancelled', reason: lease.reason || 'interrupted' };
    if (lease.status === 'preempted') return { ok: false, status: 'preempted', reason: lease.reason || 'stale_motion_token' };
    return { ok: false, status: 'blocked', reason: lease.reason || 'arbiter_blocked', blockedBy: lease.blockedBy };
}

function preemptedOrCancelled(ctx, arbiter, token, extra = {}) {
    if (arbiter && token != null && !arbiter.isOwner(token)) {
        return { ok: false, status: 'preempted', reason: 'motion_preempted', ...extra };
    }
    if (ctx?.isAborted?.()) {
        return { ok: false, status: 'cancelled', reason: 'interrupted', ...extra };
    }
    return null;
}

function registerStructureAsset(assetRegistry, bot, house, status = 'verified') {
    if (!assetRegistry || !house) return;
    const dim = bot?.game?.dimension || 'overworld';
    const expectedBlocks = housePlan(house, house.material).map((p) => ({
        x: p.x,
        y: p.y,
        z: p.z,
        name: p.material,
    }));
    assetRegistry.registerAsset({
        kind: 'house',
        name: 'Дом художника',
        dimension: dim,
        x: house.x,
        y: house.y,
        z: house.z,
        minX: house.x,
        maxX: house.x + 4,
        minY: house.y,
        maxY: house.y + 3,
        minZ: house.z,
        maxZ: house.z + 4,
        status,
        expectedBlocks,
    });
}

export function createDefaultSkillActions(agent, runtime) {
    const arbiter = runtime.motionArbiter;
    const assets = runtime.assetRegistry;
    const getBot = () => agent?.bot;

    return {
        escapeWater: (ctx, args = {}) => escapeWater(getBot(), arbiter, {
            priority: args.priority || MOTION_PRIORITY.TASK,
            leaseToken: ctx?.leaseToken ?? null,
            isAborted: ctx?.isAborted,
        }),

        navigateTo: async (ctx, args = {}) => {
            const bot = getBot();
            if (!bot?.pathfinder) return { ok: false, status: 'no_pathfinder', reason: 'no_pathfinder' };
            if (!Number.isFinite(args.x) || !Number.isFinite(args.y) || !Number.isFinite(args.z)) {
                return { ok: false, status: 'bad_args', reason: 'invalid_coordinates' };
            }
            const range = args.range || 2;
            const goal = new pf.goals.GoalNear(args.x, args.y, args.z, range);
            const nav = await navigateSafely(bot, goal, {
                arbiter,
                leaseToken: ctx?.leaseToken ?? null,
                assetRegistry: assets,
                allowDig: Boolean(args.allowDig),
                isAborted: ctx?.isAborted,
            });
            if (!nav.ok) return nav;
            const pos = bot.entity?.position;
            const dist = pos ? pos.distanceTo(new Vec3(args.x, args.y, args.z)) : Infinity;
            if (dist > range + 2.5) {
                return { ok: false, status: 'not_arrived', reason: 'position_not_reached', distance: dist };
            }
            return nav;
        },

        gatherBlock: async (ctx, args = {}) => {
            const bot = getBot();
            const target = String(args.target || '');
            const requested = Math.max(1, Number(args.count) || 1);
            if (!bot || !target) return { ok: false, status: 'bad_args', reason: 'missing_target' };

            const lease = resolveToken(ctx, arbiter, 'skill:gather', MOTION_PRIORITY.TASK, `Добыча ${target}`);
            if (!lease.ok) return leaseError(lease);

            const reqTool = requiredToolForTarget(target);
            if (reqTool && !hasRequiredToolTier(bot, reqTool)) {
                lease.release();
                return { ok: false, status: 'missing_required_tool', reason: 'missing_required_tool', progressCount: 0 };
            }
            const candidateBlock = nearby(bot, (b) => b.name === target, 24, 1)[0];
            if (candidateBlock) {
                const safety = canBreakSafely(bot, candidateBlock, { assetRegistry: assets });
                if (!safety.ok && safety.reason === 'missing_required_tool') {
                    lease.release();
                    return { ok: false, status: 'missing_required_tool', reason: 'missing_required_tool', progressCount: 0 };
                }
            }
            const before = countMatches(bot, target);
            const stepCtx = { isAborted: () => !lease.isActive() || Boolean(bot.interrupt_code) };
            try {
                const res = await gather(bot, target, Math.min(64, requested), stepCtx);
                const after = countMatches(bot, target);
                const gained = Math.max(0, after - before);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: gained });
                if (stopErr) return stopErr;
                if (reqTool && !hasRequiredToolTier(bot, reqTool) && gained < requested) {
                    return { ok: false, status: 'tool_broken', reason: 'tool_broken', progressCount: gained, message: res.text };
                }
                if (gained >= requested) {
                    return { ok: true, status: 'ok', progressCount: gained, message: res.text };
                }
                if (gained > 0) {
                    return { ok: true, status: 'partial', progressCount: gained, message: res.text };
                }
                return { ok: false, status: 'gather_failed', reason: res.code || 'no_progress', progressCount: 0, message: res.text };
            } catch (err) {
                const after = countMatches(bot, target);
                const gained = Math.max(0, after - before);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: gained });
                if (stopErr) return stopErr;
                return { ok: false, status: err?.code || 'gather_failed', reason: err?.message || 'gather_failed', progressCount: gained };
            } finally {
                lease.release();
            }
        },

        craftItem: async (ctx, args = {}) => {
            const bot = getBot();
            const item = String(args.item || '');
            const requested = Math.max(1, Number(args.count) || 1);
            if (!bot || !item) return { ok: false, status: 'bad_args', reason: 'missing_item' };

            const lease = resolveToken(ctx, arbiter, 'skill:craft', MOTION_PRIORITY.TASK, `Крафт ${item}`);
            if (!lease.ok) return leaseError(lease);
            const before = count(bot, item);
            const stepCtx = { isAborted: () => !lease.isActive() || Boolean(bot.interrupt_code) };
            try {
                const res = await makeItem(bot, item, Math.min(64, requested), stepCtx);
                const gained = Math.max(0, count(bot, item) - before);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: gained });
                if (stopErr) return stopErr;
                if (gained >= requested || count(bot, item) >= before + requested) {
                    return { ok: true, status: 'ok', progressCount: gained || requested, message: res.text };
                }
                return { ok: false, status: gained > 0 ? 'partial' : 'craft_failed', reason: res.code || 'craft_failed', progressCount: gained, message: res.text };
            } catch (err) {
                const gained = Math.max(0, count(bot, item) - before);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: gained });
                if (stopErr) return stopErr;
                return { ok: false, status: err?.code || 'craft_failed', reason: err?.message || 'craft_failed', progressCount: gained };
            } finally {
                lease.release();
            }
        },

        smeltItem: async (ctx, args = {}) => {
            const bot = getBot();
            const item = String(args.item || '');
            const requested = Math.max(1, Number(args.count) || 1);
            if (!bot || !item) return { ok: false, status: 'bad_args', reason: 'missing_item' };
            if (!mc.isSmeltable(item)) return { ok: false, status: 'bad_args', reason: 'not_smeltable' };

            const lease = resolveToken(ctx, arbiter, 'skill:smelt', MOTION_PRIORITY.TASK, `Плавка ${item}`);
            if (!lease.ok) return leaseError(lease);
            const outName = mc.getItemSmeltedName?.(item) || null;
            const beforeOut = outName ? count(bot, outName) : 0;
            const beforeIn = count(bot, item);
            try {
                const ok = await skills.smeltItem(bot, item, requested);
                const gainedOut = outName ? Math.max(0, count(bot, outName) - beforeOut) : Math.max(0, beforeIn - count(bot, item));
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: gainedOut });
                if (stopErr) return stopErr;
                if (gainedOut > 0) {
                    return { ok: true, status: gainedOut >= requested && ok ? 'ok' : 'partial', progressCount: gainedOut };
                }
                return { ok: false, status: 'smelt_failed', reason: 'smelt_failed', progressCount: 0 };
            } finally {
                lease.release();
            }
        },

        equipItem: async (ctx, args = {}) => {
            const bot = getBot();
            const dest = args.destination || 'hand';
            const items = typeof bot?.inventory?.items === 'function' ? bot.inventory.items() : [];
            const item = items.find((i) => i.name === args.item);
            if (!item || typeof bot?.equip !== 'function') {
                return { ok: false, status: 'precondition_failed', reason: 'item_not_in_inventory' };
            }
            const lease = resolveToken(ctx, arbiter, 'skill:equip', MOTION_PRIORITY.TASK, `Экипировка ${args.item}`);
            if (!lease.ok) return leaseError(lease);
            try {
                if (arbiter && lease.token != null) {
                    const equipped = await arbiter.equip(lease.token, item, dest);
                    if (!equipped) return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                } else {
                    await bot.equip(item, dest);
                }
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                if (dest === 'hand' && bot.heldItem && bot.heldItem.name !== args.item) {
                    return { ok: false, status: 'equip_unverified', reason: 'equip_not_confirmed' };
                }
                return { ok: true, status: 'ok' };
            } finally {
                lease.release();
            }
        },

        giveToPlayer: async (ctx, args = {}) => {
            const bot = getBot();
            const player = args.player || getPrimaryOwner();
            if (!bot?.players?.[player]?.entity) {
                return { ok: false, status: 'player_not_found', reason: 'player_not_found' };
            }
            const lease = resolveToken(ctx, arbiter, 'skill:give', MOTION_PRIORITY.TASK, `Передача ${player}`);
            if (!lease.ok) return leaseError(lease);
            const stepCtx = { isAborted: () => !lease.isActive() || Boolean(bot.interrupt_code) };
            try {
                if (args.all) {
                    const res = await giveAll(bot, player, stepCtx);
                    const totalGiven = Object.values(res.data?.received || {}).reduce((s, n) => s + (Number(n) || 0), 0);
                    const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: totalGiven });
                    if (stopErr) return stopErr;
                    return { ok: res.status === 'ok', status: res.status, progressCount: totalGiven, reason: res.code || res.text, message: res.text, data: res.data };
                }
                const itemName = String(args.item || '');
                const requested = Math.max(1, Number(args.count) || 1);
                const before = count(bot, itemName);
                if (before < requested) {
                    return { ok: false, status: 'insufficient_items', reason: 'insufficient_items', available: before, progressCount: 0 };
                }
                const ok = await skills.giveToPlayer(bot, itemName, player, requested);
                const given = Math.max(0, before - count(bot, itemName));
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: given });
                if (stopErr) return stopErr;
                if (!ok || given === 0) {
                    return { ok: false, status: 'give_unconfirmed', reason: 'give_not_confirmed', progressCount: given };
                }
                return {
                    ok: given >= requested,
                    status: given >= requested ? 'ok' : 'partial',
                    progressCount: given,
                    message: `Сбросил и подтвердил списание из инвентаря: ${given} из ${requested} ${itemName} рядом с ${player}.`,
                };
            } finally {
                lease.release();
            }
        },

        placeStation: async (ctx, args = {}) => {
            const bot = getBot();
            const blockName = String(args.block || '');
            if (!bot || !blockName) return { ok: false, status: 'bad_args', reason: 'missing_block' };
            const lease = resolveToken(ctx, arbiter, 'skill:place', MOTION_PRIORITY.TASK, `Установка ${blockName}`);
            if (!lease.ok) return leaseError(lease);
            try {
                if (count(bot, blockName) < 1) {
                    return { ok: false, status: 'missing_item', reason: 'missing_item' };
                }
                if (blockName === 'torch' && nearby(bot, (b) => b.name === 'torch' || b.name === 'wall_torch', 8, 1).length > 0) {
                    return { ok: true, status: 'ok', message: 'Рядом уже светло.' };
                }
                if (!args.temporary && ['crafting_table', 'furnace', 'chest'].includes(blockName)) {
                    const existingStation = nearby(bot, (b) => b.name === blockName, 18, 1)[0];
                    if (existingStation) {
                        assets.registerAsset({ kind: blockName, name: blockName, dimension: bot.game?.dimension || 'overworld', x: existingStation.position.x, y: existingStation.position.y, z: existingStation.position.z });
                        return { ok: true, status: 'ok', position: existingStation.position, message: `${blockName} уже установлен.` };
                    }
                }
                const pos = findFlat(bot, 1, blockName === 'torch' ? 5 : 8);
                if (!pos) return { ok: false, status: 'no_space', reason: 'no_flat_spot' };
                const existing = bot.blockAt?.(pos);
                if (existing && existing.name !== 'air' && existing.name !== 'cave_air') {
                    const safety = canBreakSafely(bot, existing, { assetRegistry: assets });
                    if (!safety.ok) {
                        return { ok: false, status: 'blocked', reason: safety.reason };
                    }
                    if (arbiter && lease.token != null && typeof bot.dig === 'function') {
                        const dug = await arbiter.dig(lease.token, existing);
                        if (!dug) return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                    } else {
                        await bot.dig?.(existing).catch(() => {});
                    }
                }
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                const placed = await skills.placeBlock(bot, blockName, pos.x, pos.y, pos.z, 'bottom', true);
                const actual = bot.blockAt?.(pos);
                if (!placed || (actual?.name !== blockName && !(blockName === 'torch' && actual?.name === 'wall_torch'))) {
                    return { ok: false, status: 'place_failed', reason: 'block_not_confirmed' };
                }
                if (args.temporary) {
                    ctx.tempStationPositions = ctx.tempStationPositions || new Map();
                    ctx.tempStationPositions.set(blockName, { x: pos.x, y: pos.y, z: pos.z });
                } else if (blockName !== 'torch') {
                    const kind = ['crafting_table', 'furnace', 'chest'].includes(blockName) ? blockName : 'landmark';
                    assets.registerAsset({ kind, name: blockName, dimension: bot.game?.dimension || 'overworld', x: pos.x, y: pos.y, z: pos.z });
                }
                return { ok: true, status: 'ok', position: { x: pos.x, y: pos.y, z: pos.z } };
            } finally {
                lease.release();
            }
        },

        pickupStation: async (ctx, args = {}) => {
            const bot = getBot();
            const blockName = String(args.block || '');
            if (!bot || !blockName) return { ok: false, status: 'bad_args', reason: 'missing_block' };
            const lease = resolveToken(ctx, arbiter, 'skill:pickup', MOTION_PRIORITY.TASK, `Сбор ${blockName}`);
            if (!lease.ok) return leaseError(lease);
            try {
                const recorded = ctx?.tempStationPositions?.get?.(blockName);
                let targetBlock = recorded ? bot.blockAt?.(new Vec3(recorded.x, recorded.y, recorded.z)) : null;
                if (!targetBlock || targetBlock.name !== blockName) {
                    targetBlock = nearby(bot, (b) => b.name === blockName, 10, 1)[0] || null;
                }
                if (!targetBlock) {
                    return { ok: false, status: 'not_found', reason: 'station_not_found' };
                }
                const pos = targetBlock.position.clone();
                if (!allowedAt(bot, pos)) {
                    return { ok: false, status: 'blocked', reason: 'outside_territory' };
                }
                const before = count(bot, blockName);
                const res = await skills.collectBlockResult(bot, blockName, 1);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                const afterBlock = bot.blockAt?.(pos);
                const removed = afterBlock && afterBlock.name !== blockName;
                const gained = count(bot, blockName) > before;
                if (!removed && !gained) {
                    return { ok: false, status: 'pickup_failed', reason: res.code || 'station_still_present', message: res.text };
                }
                ctx?.tempStationPositions?.delete?.(blockName);
                return { ok: true, status: 'ok', gained };
            } finally {
                lease.release();
            }
        },

        buildShelter: async (ctx, args = {}) => {
            const bot = getBot();
            const harness = agent?.harness;
            if (!bot) return { ok: false, status: 'no_bot', reason: 'no_bot' };
            if (!bot.hudojnikRegion && args.requireRegion !== false) {
                return { ok: false, status: 'no_territory', reason: 'no_home_zone' };
            }
            const lease = resolveToken(ctx, arbiter, 'skill:build', MOTION_PRIORITY.TASK, 'Строительство укрытия');
            if (!lease.ok) return leaseError(lease);
            const stepCtx = { isAborted: () => !lease.isActive() || Boolean(bot.interrupt_code) };
            try {
                let house = harness?.state?.house || bot.hudojnikHouse;
                if (!house && args.assetKey) {
                    const asset = assets.getAsset(args.assetKey);
                    if (asset && Number.isFinite(asset.x)) {
                        const mat = asset.expectedBlocks?.[0]?.name || 'oak_planks';
                        house = { x: asset.x, y: asset.y, z: asset.z, material: mat };
                    }
                }
                if (!house) {
                    house = plannedHouse(bot);
                    if (!house) return { ok: false, status: 'no_space', reason: 'no_flat_5x5_site' };
                    bot.hudojnikHouse = house;
                    if (harness?.state) {
                        harness.state.house = house;
                        harness.save();
                    }
                }
                let placedTotal = 0;
                const maxRounds = args.maxRounds || 16;
                for (let i = 0; i < maxRounds; i++) {
                    const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { placed: placedTotal });
                    if (stopErr) return stopErr;
                    if (bot.interrupt_code) {
                        return { ok: false, status: 'interrupted', reason: 'interrupted', placed: placedTotal };
                    }
                    const beforeProg = houseProgress(bot, house);
                    if (beforeProg.done === beforeProg.total) {
                        registerStructureAsset(assets, bot, house, 'verified');
                        return { ok: true, status: 'ok', done: beforeProg.done, total: beforeProg.total, placed: placedTotal };
                    }
                    const stepRes = await buildHouseStep(bot, house, stepCtx);
                    const afterProg = houseProgress(bot, house);
                    placedTotal += Math.max(0, afterProg.done - beforeProg.done);
                    const postErr = preemptedOrCancelled(ctx, arbiter, lease.token, { placed: placedTotal });
                    if (postErr) return postErr;
                    if (afterProg.done === afterProg.total) {
                        registerStructureAsset(assets, bot, house, 'verified');
                        return { ok: true, status: 'ok', done: afterProg.done, total: afterProg.total, placed: placedTotal };
                    }
                    if (afterProg.done <= beforeProg.done || stepRes.status === 'blocked') {
                        registerStructureAsset(assets, bot, house, 'needs_repair');
                        return { ok: false, status: 'blocked', reason: stepRes.code || 'build_blocked', message: stepRes.text, done: afterProg.done, total: afterProg.total };
                    }
                }
                const finalProg = houseProgress(bot, house);
                registerStructureAsset(assets, bot, house, finalProg.done === finalProg.total ? 'verified' : 'needs_repair');
                return { ok: finalProg.done === finalProg.total, status: finalProg.done === finalProg.total ? 'ok' : 'partial', done: finalProg.done, total: finalProg.total };
            } finally {
                lease.release();
            }
        },

        storeInChest: async (ctx, args = {}) => {
            const bot = getBot();
            const itemName = args.item ? String(args.item) : null;
            if (!bot) return { ok: false, status: 'no_bot', reason: 'no_bot' };
            const chest = nearby(bot, (b) => CHEST_NAMES.includes(b.name), 24, 1)[0];
            if (!chest) return { ok: false, status: 'no_chest', reason: 'no_chest_nearby' };
            if (!allowedAt(bot, chest.position)) return { ok: false, status: 'blocked', reason: 'outside_territory' };

            const lease = resolveToken(ctx, arbiter, 'skill:store', MOTION_PRIORITY.TASK, 'Складирование');
            if (!lease.ok) return leaseError(lease);
            try {
                const toDeposit = itemName
                    ? [[itemName, args.count || -1]]
                    : Object.entries(inventory(bot)).filter(([name, cnt]) => cnt > 1 && !name.endsWith('_pickaxe') && !name.endsWith('_sword') && !name.endsWith('_axe'));
                let storedKinds = 0;
                let totalStored = 0;
                for (const [name, qty] of toDeposit) {
                    const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token, { progressCount: itemName ? totalStored : storedKinds });
                    if (stopErr) return stopErr;
                    if (bot.interrupt_code) return { ok: false, status: 'interrupted', reason: 'interrupted', progressCount: itemName ? totalStored : storedKinds };
                    const before = count(bot, name);
                    if (before <= 0) continue;
                    const ok = await skills.putInChest(bot, name, qty);
                    const delta = Math.max(0, before - count(bot, name));
                    if (ok && delta > 0) {
                        storedKinds++;
                        totalStored += delta;
                    }
                }
                const progressCount = itemName ? totalStored : storedKinds;
                if (storedKinds === 0) return { ok: false, status: 'store_failed', reason: 'nothing_stored', progressCount: 0 };
                assets.registerAsset({
                    kind: 'chest',
                    name: chest.name,
                    dimension: bot.game?.dimension || 'overworld',
                    x: chest.position.x,
                    y: chest.position.y,
                    z: chest.position.z,
                    contentsSummary: `Сложено видов: ${storedKinds}`,
                });
                return { ok: true, status: 'ok', storedKinds, totalStored, progressCount };
            } finally {
                lease.release();
            }
        },

        inspectAsset: (_ctx, args = {}) => {
            const bot = getBot();
            const asset = args.assetKey ? assets.getAsset(args.assetKey) : null;
            if (!asset) {
                return { ok: false, status: 'not_found', reason: 'asset_not_found' };
            }
            if (!bot || typeof bot.blockAt !== 'function') {
                return { ok: false, status: 'unavailable', reason: 'no_world_access' };
            }
            const anchor = new Vec3(asset.x, asset.y, asset.z);
            if (!bot.blockAt(anchor)) {
                assets.updateAssetStatus(asset.assetKey, 'unverified_unloaded');
                return { ok: false, status: 'unverified_unloaded', reason: 'chunk_unloaded' };
            }
            const verified = assets.verifyInLoadedWorld(bot);
            const match = verified.find((v) => v.assetKey === asset.assetKey);
            if (!match) {
                return { ok: false, status: 'not_found', reason: 'asset_not_verified' };
            }
            return {
                ok: match.status === 'verified',
                status: match.status,
                reason: match.status === 'verified' ? 'ok' : match.status,
            };
        },

        eatFood: async (ctx) => {
            const bot = getBot();
            if (!bot) return { ok: false, status: 'no_bot', reason: 'no_bot' };
            if (bot.food >= 20) return { ok: true, status: 'ok', message: 'Я пока сытый.' };
            const food = bot.inventory.items().find((i) => bot.registry?.foodsByName?.[i.name] && !BAD_FOOD.has(i.name));
            if (!food) return { ok: false, status: 'missing_food', reason: 'no_safe_food' };
            const lease = resolveToken(ctx, arbiter, 'skill:eat', MOTION_PRIORITY.TASK, 'Питание');
            if (!lease.ok) return leaseError(lease);
            const before = bot.food;
            try {
                await skills.consume(bot, food.name);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                return bot.food > before
                    ? { ok: true, status: 'ok', message: 'Поел.' }
                    : { ok: false, status: 'eat_failed', reason: 'food_unchanged' };
            } finally {
                lease.release();
            }
        },

        sleepInBed: async (ctx) => {
            const bot = getBot();
            if (!bot) return { ok: false, status: 'no_bot', reason: 'no_bot' };
            const lease = resolveToken(ctx, arbiter, 'skill:sleep', MOTION_PRIORITY.TASK, 'Сон в кровати');
            if (!lease.ok) return leaseError(lease);
            try {
                const ok = await skills.goToBed(bot);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                return ok ? { ok: true, status: 'ok' } : { ok: false, status: 'sleep_failed', reason: 'no_bed_or_daytime' };
            } finally {
                lease.release();
            }
        },

        fishOne: async (ctx) => {
            const bot = getBot();
            const lease = resolveToken(ctx, arbiter, 'skill:fish', MOTION_PRIORITY.TASK, 'Рыбалка');
            if (!lease.ok) return leaseError(lease);
            const stepCtx = { isAborted: () => !lease.isActive() || Boolean(bot?.interrupt_code) };
            try {
                const res = await fishOne(bot, stepCtx);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                return { ok: res.status === 'ok', status: res.status, reason: res.code || res.text, message: res.text };
            } finally {
                lease.release();
            }
        },

        plantSapling: async (ctx) => {
            const bot = getBot();
            const lease = resolveToken(ctx, arbiter, 'skill:plant', MOTION_PRIORITY.TASK, 'Посадка дерева');
            if (!lease.ok) return leaseError(lease);
            const stepCtx = { isAborted: () => !lease.isActive() || Boolean(bot?.interrupt_code) };
            try {
                const res = await plantOne(bot, stepCtx);
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                return { ok: res.status === 'ok', status: res.status, reason: res.code || res.text, message: res.text };
            } finally {
                lease.release();
            }
        },

        approachPlayer: async (ctx, args = {}) => {
            const bot = getBot();
            const player = args.player || getPrimaryOwner();
            const ent = bot?.players?.[player]?.entity;
            if (!ent) return { ok: false, status: 'player_not_found', reason: 'player_not_visible' };
            const lease = resolveToken(ctx, arbiter, 'skill:approach', MOTION_PRIORITY.MANUAL, `Подход к ${player}`);
            if (!lease.ok) return leaseError(lease);
            if (agent?.harness) agent.harness.allowTemporaryOutside = true;
            try {
                const nav = await navigateSafely(bot, new pf.goals.GoalNear(ent.position.x, ent.position.y, ent.position.z, 2), {
                    arbiter,
                    leaseToken: lease.token,
                    escapeWaterFirst: true,
                    allowDig: false,
                    isAborted: ctx?.isAborted,
                });
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                const nowEnt = bot.players?.[player]?.entity;
                if (nowEnt && bot.entity.position.distanceTo(nowEnt.position) <= 3.5) {
                    return { ok: true, status: 'ok', message: 'Подошёл к тебе.' };
                }
                return { ok: false, status: nav.status || 'failed', reason: nav.reason || 'not_close_enough' };
            } finally {
                if (agent?.harness) agent.harness.allowTemporaryOutside = false;
                lease.release();
            }
        },

        followPlayer: async (ctx, args = {}) => {
            const bot = getBot();
            const player = args.player || getPrimaryOwner();
            if (!bot?.players?.[player]?.entity) {
                return { ok: false, status: 'player_not_found', reason: 'player_not_visible' };
            }
            const lease = resolveToken(ctx, arbiter, 'skill:follow', MOTION_PRIORITY.MANUAL, `Сопровождение ${player}`);
            if (!lease.ok) return leaseError(lease);
            if (agent?.harness) agent.harness.allowTemporaryOutside = true;
            try {
                while (!bot.interrupt_code && !ctx?.isAborted?.() && (!arbiter || arbiter.isOwner(lease.token))) {
                    const target = bot.players?.[player]?.entity;
                    if (!target) return { ok: false, status: 'player_lost', reason: 'player_lost' };
                    if (bot.entity.position.distanceTo(target.position) > 4) {
                        const nav = await navigateSafely(bot, new pf.goals.GoalNear(target.position.x, target.position.y, target.position.z, 2.5), {
                            arbiter,
                            leaseToken: lease.token,
                            escapeWaterFirst: true,
                            allowDig: false,
                            isAborted: ctx?.isAborted,
                        });
                        if (nav.status === 'preempted' || (arbiter && !arbiter.isOwner(lease.token))) {
                            return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                        }
                        if (!nav.ok && nav.status === 'no_path') {
                            await escapeWater(bot, arbiter, { maxMs: 1800, leaseToken: lease.token, isAborted: ctx?.isAborted });
                        }
                    }
                    await new Promise((r) => setTimeout(r, 500));
                }
                if (arbiter && !arbiter.isOwner(lease.token) && !ctx?.isAborted?.() && !bot.interrupt_code) {
                    return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                }
                return { ok: false, status: 'cancelled', reason: 'interrupted' };
            } finally {
                if (agent?.harness) agent.harness.allowTemporaryOutside = false;
                lease.release();
            }
        },

        exploreArea: async (ctx) => {
            const bot = getBot();
            const region = agent?.harness?.state?.region || bot?.hudojnikRegion;
            if (!bot?.entity?.position || !region) {
                return { ok: false, status: 'no_territory', reason: 'no_home_zone' };
            }
            const p = bot.entity.position.floored();
            const sites = [];
            for (let x = region.minX + 1; x < region.maxX; x += 3) {
                for (let z = region.minZ + 1; z < region.maxZ; z += 3) {
                    for (const dy of [0, 1, -1, 2, -2]) {
                        const q = new Vec3(x, p.y + dy, z);
                        if (!allowedAt(bot, q, 1) || !safeFloor(bot.blockAt(q.offset(0, -1, 0))) || bot.blockAt(q)?.name !== 'air' || bot.blockAt(q.offset(0, 1, 0))?.name !== 'air' || q.distanceTo(p) < 4 || q.distanceTo(p) > 16) continue;
                        sites.push(q);
                        break;
                    }
                }
            }
            const target = sites[Math.floor(Math.random() * sites.length)];
            if (!target) return { ok: false, status: 'no_site', reason: 'no_safe_loaded_spot' };
            const nav = await navigateSafely(bot, new pf.goals.GoalNear(target.x, target.y, target.z, 1), {
                arbiter,
                leaseToken: ctx?.leaseToken ?? null,
                assetRegistry: assets,
                allowDig: false,
                isAborted: ctx?.isAborted,
            });
            return nav.ok
                ? { ok: true, status: 'ok', message: 'Осмотрел участок острова' }
                : { ok: false, status: nav.status || 'failed', reason: nav.reason || 'explore_failed' };
        },

        hitPlayer: async (ctx, args = {}) => {
            const bot = getBot();
            const player = args.player || getPrimaryOwner();
            const ent = bot?.players?.[player]?.entity;
            if (!ent || bot.entity.position.distanceTo(ent.position) > 3) {
                return { ok: false, status: 'out_of_range', reason: 'player_too_far' };
            }
            const lease = resolveToken(ctx, arbiter, 'skill:hit', MOTION_PRIORITY.MANUAL, `Удар ${player}`);
            if (!lease.ok) return leaseError(lease);
            try {
                if (arbiter && lease.token != null) {
                    const looked = await arbiter.lookAt(lease.token, ent.position.offset(0, 1, 0));
                    if (!looked) return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                } else {
                    await bot.lookAt?.(ent.position.offset(0, 1, 0));
                }
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                bot.attack?.(ent);
                return { ok: true, status: 'ok', message: 'Удар отправлен.' };
            } finally {
                lease.release();
            }
        },

        jumpOnce: async (ctx) => {
            const bot = getBot();
            if (!bot) return { ok: false, status: 'no_bot', reason: 'no_bot' };
            const lease = resolveToken(ctx, arbiter, 'skill:jump', MOTION_PRIORITY.MANUAL, 'Прыжок');
            if (!lease.ok) return leaseError(lease);
            try {
                if (arbiter && lease.token != null) {
                    if (!arbiter.setControlState(lease.token, 'jump', true)) {
                        return { ok: false, status: 'preempted', reason: 'motion_preempted' };
                    }
                } else {
                    bot.setControlState?.('jump', true);
                }
                await new Promise((r) => setTimeout(r, 350));
                const stopErr = preemptedOrCancelled(ctx, arbiter, lease.token);
                if (stopErr) return stopErr;
                return { ok: true, status: 'ok', message: 'Подпрыгнул.' };
            } finally {
                if (arbiter && lease.token != null) arbiter.setControlState(lease.token, 'jump', false);
                else bot.setControlState?.('jump', false);
                lease.release();
            }
        },
    };
}
