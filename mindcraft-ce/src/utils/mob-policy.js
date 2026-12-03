const hostile = new Set([
    'blaze', 'bogged', 'breeze', 'cave_spider',
    'creaking', 'creeper', 'drowned',
    'elder_guardian', 'endermite', 'ender_dragon',
    'evoker', 'ghast', 'giant', 'guardian',
    'hoglin', 'husk', 'illusioner', 'magma_cube',
    'parched', 'phantom', 'piglin_brute',
    'pillager', 'ravager', 'shulker',
    'silverfish', 'skeleton', 'slime', 'stray',
    'vex', 'vindicator', 'warden', 'witch',
    'wither', 'wither_skeleton', 'zoglin',
    'zombie', 'zombie_villager'
]);

const conditional = new Set([
    'enderman', 'piglin', 'zombified_piglin',
    'spider', 'iron_golem', 'wolf', 'bee',
    'polar_bear', 'llama', 'trader_llama',
    'dolphin', 'goat', 'panda', 'pufferfish'
]);

const huntable = new Set([
    'chicken', 'cow', 'mooshroom',
    'pig', 'rabbit', 'sheep'
]);

export function classifyMob(mob) {
    const name = mob?.name;

    if (hostile.has(name)) return 'hostile';
    if (conditional.has(name)) return 'conditional';
    if (huntable.has(name)) return 'huntable';

    return 'other';
}

export function isAlwaysHostile(mob) {
    return classifyMob(mob) === 'hostile';
}

export function isConditionalThreat(mob) {
    return classifyMob(mob) === 'conditional';
}

export function isFoodAnimal(mob) {
    return classifyMob(mob) === 'huntable';
}

const threatMemory = new WeakMap();
const installedTrackers = new WeakSet();

export function installThreatTracker(bot) {
    if (installedTrackers.has(bot)) return;

    installedTrackers.add(bot);

    const threats = new Map();
    threatMemory.set(bot, threats);

    if (typeof bot?.on !== 'function') return;

    bot.on('entityHurt', (victim, attacker) => {
        if (!victim || !attacker || !bot.entity) return;
        if (victim.id !== bot.entity.id) return;
        if (attacker.id === victim.id) return;
        if (!isConditionalThreat(attacker)) return;

        threats.set(attacker.id, {
            entity: attacker,
            expires: Date.now() + 60000
        });

        console.log('[Combat] Aggressive:', attacker.name);
    });

    bot.on('entityGone', entity => {
        threats.delete(entity.id);
    });

    bot.on('entityDead', entity => {
        threats.delete(entity.id);
    });

    bot.on('death', () => threats.clear());
    bot.on('spawn', () => threats.clear());
    bot.on('end', () => threats.clear());
}

export function isActiveThreat(bot, mob) {
    if (!mob || !mob.name || mob.isValid === false) return false;

    if (isAlwaysHostile(mob)) return true;
    if (!isConditionalThreat(mob)) return false;

    const threats = threatMemory.get(bot);
    const threat = threats?.get(mob.id);

    if (!threat) return false;

    if (threat.expires < Date.now() || threat.entity !== mob) {
        threats.delete(mob.id);
        return false;
    }

    return true;
}

export function shouldRetreat(bot, mob) {
    if (!isActiveThreat(bot, mob)) return false;

    if (['creeper', 'warden', 'wither', 'ender_dragon'].includes(mob.name)) {
        return true;
    }

    if (bot.health <= 8) return true;

    if (mob.name === 'enderman' && bot.health < 16) {
        return true;
    }

    return false;
}
