import { writeFileSync, appendFileSync, renameSync, mkdirSync } from 'node:fs';
import { inHomeZone } from './territory.js';
import { getPrimaryOwner } from './player-config.js';

const PHASE_META = {
    wooden_pickaxe: { text: 'Делает кирку', color: 'green' },
    wooden_axe: { text: 'Делает топор', color: 'green' },
    stone_pickaxe: { text: 'Делает каменную кирку', color: 'green' },
    stone_axe: { text: 'Делает каменный топор', color: 'green' },
    stone_sword: { text: 'Делает меч', color: 'green' },
    shelter: { text: 'Строит дом', color: 'green' },
    plant: { text: 'Сажает дерево', color: 'green' },
    furnace: { text: 'Делает печь', color: 'green' },
    place_furnace: { text: 'Ставит печь на базе', color: 'green' },
    chest: { text: 'Делает сундук', color: 'green' },
    place_chest: { text: 'Ставит сундук на базе', color: 'green' },
    torch: { text: 'Делает факелы', color: 'green' },
    place_torch: { text: 'Ставит факел на базе', color: 'green' },
    mine_stone: { text: 'Добывает камень', color: 'green' },
    mine_coal: { text: 'Добывает уголь', color: 'green' },
    mine_iron: { text: 'Добывает железо', color: 'green' },
    explore: { text: 'Обходит базу', color: 'green' },
    wood: { text: 'Рубит дерево', color: 'green' },
    fish: { text: 'Рыбачит', color: 'green' },
    eat: { text: 'Ест', color: 'green' },
    return: { text: 'Возвращается на базу', color: 'green' },
    follow: { text: 'Идёт за тобой', color: 'green' },
    approach: { text: 'Идёт к тебе', color: 'green' },
    craft: { text: 'Крафтит', color: 'green' },
    gather: { text: 'Добывает ресурсы', color: 'green' },
    build: { text: 'Строит дом', color: 'green' },
    give: { text: 'Передаёт вещи', color: 'green' },
    giveAll: { text: 'Отдаёт рюкзак', color: 'green' },
    equip: { text: 'Берёт инструмент', color: 'green' },
    hit: { text: 'Удар', color: 'yellow' },
    jump: { text: 'Прыгает', color: 'green' },
    self_defense: { text: 'Дерётся с мобом', color: 'red' },
    creeper_escape: { text: 'Убегает от крипера', color: 'red' },
    creeper_evade: { text: 'Убегает от крипера', color: 'red' },
    hostile_defense: { text: 'Отбивается от моба', color: 'red' },
    self_preservation: { text: 'Спасается', color: 'red' },
    unstuck: { text: 'Выбирается', color: 'yellow' },
    item_collecting: { text: 'Подбирает лут', color: 'green' },
    torch_placing: { text: 'Ставит факел', color: 'green' },
    elbow_room: { text: 'Отходит чуть в сторону', color: 'aqua' },
    idle_staring: { text: 'Осматривается', color: 'aqua' },
};

function sanitizeActionbarText(raw, limit = 110) {
    let out = '';
    for (const ch of String(raw || '')) {
        const code = ch.codePointAt(0) ?? 0;
        out += (code < 32 || code === 127) ? ' ' : ch;
    }
    return out.replace(/\s+/g, ' ').trim().slice(0, limit);
}

export const actionbar = (t, color = 'gold') =>
    `/title ${getPrimaryOwner()} actionbar ` + JSON.stringify({ text: 'Усатый: ' + sanitizeActionbarText(t, 110), color });

function resolveColor(phase, health, ended, activeReflex) {
    if (ended) return 'red';
    if (activeReflex || (Number.isFinite(health) && health <= 7)) return 'red';
    if (/крипер|моб|спасается|дерётся|опасн/i.test(phase)) return 'red';
    if (/слушает|думает|отвечает|планирует|выбирается|останавливается|переключается/i.test(phase)) return 'yellow';
    if (/пауз/i.test(phase)) return 'gray';
    if (/свободен|осматривается|ждёт/i.test(phase)) return 'aqua';
    return 'green';
}

function cleanDetail(detail, phase) {
    const d = sanitizeActionbarText(detail, 70)
        .replace(/No path to the goal!/gi, 'путь перекрыт')
        .replace(/Action cancelled/gi, 'отменено')
        .replace(/^Пауза:\s*/i, '')
        .replace(/^Paused:\s*/i, '')
        .trim();
    if (!d) return '';
    if (d.toLowerCase() === phase.toLowerCase()) return '';
    if (/оказался за пределами|вышел за границу|outside assigned/i.test(d)) return '';
    return d;
}

export function installStatus(a, send) {
    const b = a.bot;
    let progress = '';
    let active = null;
    let ended = false;
    let last = '';
    let lastLoggedPhase = '';
    let lastHeartbeatAt = 0;

    function logEnvSnapshot(event, phase, detail, color) {
        try {
            const h = a.harness;
            const pos = b.entity?.position;
            const r = h?.state?.region;
            let distToBase = null;
            if (pos && r) {
                const cx = (r.minX + r.maxX) / 2;
                const cz = (r.minZ + r.maxZ) / 2;
                distToBase = Math.round(Math.hypot(pos.x - cx, pos.z - cz));
            }
            const hostiles = [];
            if (pos && b.entities) {
                for (const ent of Object.values(b.entities)) {
                    if (!ent || ent === b.entity || !ent.position) continue;
                    if (ent.type !== 'hostile' && ent.kind !== 'Hostile mobs') continue;
                    const dist = pos.distanceTo(ent.position);
                    if (dist <= 24) hostiles.push({ name: ent.name || ent.displayName || 'mob', dist: Math.round(dist) });
                }
                hostiles.sort((x, y) => x.dist - y.dist);
            }
            const inv = {};
            if (typeof b.inventory?.items === 'function') {
                for (const it of b.inventory.items()) {
                    if (it?.name) inv[it.name] = (inv[it.name] || 0) + (it.count || 1);
                }
            }
            const tod = b.time?.timeOfDay ?? null;
            const entry = {
                at: new Date().toISOString(),
                event,
                phase,
                detail,
                color,
                pos: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null,
                inHomeZone: pos ? inHomeZone(b, pos) : null,
                distToBase,
                health: Number.isFinite(b.health) ? Math.round(b.health * 10) / 10 : null,
                food: Number.isFinite(b.food) ? Math.round(b.food) : null,
                dayPart: tod == null ? null : (tod < 12500 ? 'day' : tod < 13500 ? 'dusk' : tod < 23000 ? 'night' : 'dawn'),
                timeOfDay: tod,
                inWater: Boolean(b.entity?.isInWater),
                hostiles: hostiles.slice(0, 6),
                invCount: Object.keys(inv).length,
                inv,
                islandEnabled: Boolean(h?.state?.enabled),
                lastTask: h?.state?.last || '',
            };
            const logFile = `./bots/${a.name}/survival-test.jsonl`;
            mkdirSync(`./bots/${a.name}`, { recursive: true });
            appendFileSync(logFile, JSON.stringify(entry) + '\n');
        } catch {
            // Never interrupt HUD publishing if telemetry append fails
        }
    }

    const onStart = (e) => { active = e.id; progress = ''; };
    const onProgress = (e) => { progress = String(e.message || '').slice(0, 80); };
    const onComplete = (e) => {
        if (active !== e.id) return;
        active = null;
        progress = '';
        if (e.result.status === 'ok' && e.result.message) {
            last = String(e.result.message).slice(0, 70);
        } else if (e.result.interrupted) {
            last = 'прервано';
        } else {
            last = '';
        }
    };

    b.on('action_start', onStart);
    b.on('action_progress', onProgress);
    b.on('action_complete', onComplete);
    const onDeath = () => logEnvSnapshot('death', 'Умер', '', 'red');
    b.on?.('death', onDeath);

    function publish() {
        const h = a.harness;
        const activeReflex = h?.runtime?.reflexEngine?.activeReflex;
        let phase;
        let detail = '';
        let color;

        const activeExec = h?.runtime?.getActiveTaskSummary?.() || null;
        if (ended) {
            phase = 'Отключён';
            color = 'red';
        } else if (activeReflex) {
            phase = activeReflex.reason || 'Опасность';
            color = 'red';
        } else if (a._voiceProcessing) {
            phase = 'Слушает тебя';
            color = 'yellow';
        } else if (a._voiceSpeaking && !a.actions.executing) {
            phase = 'Отвечает';
            color = 'yellow';
        } else if (activeExec) {
            phase = activeExec.goal || 'Выполняет задачу';
            detail = activeExec.step || progress || '';
            color = activeExec.status === 'suspended' ? 'yellow' : 'green';
        } else if (a.actions.executing) {
            const key = a.actions.currentActionLabel.split(':').at(-1);
            const meta = PHASE_META[key];
            phase = meta ? meta.text : 'Занят делом';
            color = meta ? meta.color : 'green';
            detail = progress || '';
        } else if (a.activeGoal) {
            phase = a.activeGoal.label;
            detail = `шаг ${a.activeGoal.index + 1}/${a.activeGoal.steps.length}`;
            color = 'green';
        } else if (a._foregroundPending || h.busy) {
            phase = a.hudPhase || 'Думает';
            color = 'yellow';
        } else if (h.state.enabled) {
            phase = 'На базе · свободен';
            color = 'aqua';
        } else if (h.state.region) {
            phase = 'На паузе';
            color = 'gray';
        } else {
            phase = 'Свободен';
            color = 'aqua';
            detail = last;
        }

        const niceDetail = cleanDetail(detail, phase);
        color = resolveColor(phase, b.health, ended, activeReflex) || color;
        const lowHpTag = (!ended && Number.isFinite(b.health) && b.health <= 7) ? ` · HP ${Math.round(b.health)}/20` : '';

        const data = {
            at: new Date().toISOString(),
            phase,
            detail: niceDetail,
            color,
            health: b.health,
            food: b.food,
            goal: activeExec || a.activeGoal || null,
            island: h.state.enabled,
            cloud: h.runtime?.cloudBridge?.getStatus?.()?.lastProvider || (process.env.HUDOJNIK_CLOUD === '1' ? 'cloud' : 'off'),
        };

        try {
            const f = `./bots/${a.name}/harness-status.json`;
            const payload = JSON.stringify(data, null, 2);
            mkdirSync(`./bots/${a.name}`, { recursive: true });
            try {
                writeFileSync(f + '.tmp', payload);
                renameSync(f + '.tmp', f);
            } catch (renameErr) {
                if (renameErr?.code === 'EPERM' || renameErr?.code === 'EBUSY') {
                    writeFileSync(f, payload);
                } else {
                    throw renameErr;
                }
            }
        } catch (e) {
            if (!a.hudWarn) {
                console.warn('[HUD]', e.message);
                a.hudWarn = true;
            }
        }

        const nowMs = Date.now();
        const phaseKey = `${phase}|${niceDetail}`;
        if (ended) {
            logEnvSnapshot('end', phase, niceDetail, color);
        } else if (phaseKey !== lastLoggedPhase) {
            lastLoggedPhase = phaseKey;
            lastHeartbeatAt = nowMs;
            logEnvSnapshot('phase_change', phase, niceDetail, color);
        } else if (nowMs - lastHeartbeatAt >= 30000) {
            lastHeartbeatAt = nowMs;
            logEnvSnapshot('heartbeat', phase, niceDetail, color);
        }

        if (!ended && process.env.HUDOJNIK_ACTIONBAR === '1' && b.players?.[getPrimaryOwner()]) {
            try {
                const text = phase + (niceDetail ? ' · ' + niceDetail : '') + lowHpTag;
                send(actionbar(text, color));
            } catch (e) {
                if (!a.hudSendWarn) {
                    console.warn('[HUD actionbar]', e.message);
                    a.hudSendWarn = true;
                }
            }
        }
    }

    const timer = setInterval(publish, 2000);
    timer.unref?.();
    b.once('end', () => {
        clearInterval(timer);
        ended = true;
        b.off?.('action_start', onStart);
        b.off?.('action_progress', onProgress);
        b.off?.('action_complete', onComplete);
        b.off?.('death', onDeath);
        publish();
    });
    publish();
}
