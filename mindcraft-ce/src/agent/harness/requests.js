import { writeFileSync, renameSync, mkdirSync, readFileSync } from 'node:fs';
import { inventory, count, normalizeIntent } from './policy.js';
import { houseProgress, woodTypes } from './scenarios.js';
import { itemLabel } from './narration.js';
import * as skills from '../library/skills.js';
import { isActiveThreat } from '../../utils/mob-policy.js';
import { toolResult } from '../tool_result.js';
import { classify, localPlan, validatePlan, planAllowed, stepLabel } from './request-policy.js';
import { getPrimaryOwner, isOwnerUsername } from './player-config.js';
import { MOTION_PRIORITY } from './motion-arbiter.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (yes, text) => toolResult(yes ? 'ok' : 'blocked', text);
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken']);

export const safeFood = (b) => b.inventory.items().find((i) => b.registry.foodsByName?.[i.name] && !BAD_FOOD.has(i.name));

export async function eat(b) {
    if (b.food >= 20) return ok(true, 'Я пока сытый.');
    const f = safeFood(b);
    if (!f) return ok(false, 'Нет безопасной еды.');
    const before = b.food;
    await skills.consume(b, f.name);
    return ok(b.food > before, b.food > before ? 'Поел.' : 'Не удалось поесть.');
}

const stateFile = (a) => `./bots/${a.name}/request-state.json`;

function save(a, g) {
    try {
        mkdirSync(`./bots/${a.name}`, { recursive: true });
        writeFileSync(stateFile(a) + '.tmp', JSON.stringify(g, null, 2));
        renameSync(stateFile(a) + '.tmp', stateFile(a));
    } catch (e) {
        console.warn('[Request save]', e.message);
    }
}

function previous(a) {
    try {
        return JSON.parse(readFileSync(stateFile(a), 'utf8'));
    } catch {
        return null;
    }
}

export const isWork = (k) => ['task', 'build', 'move', 'hit', 'jump'].includes(k);

function snapshot(a) {
    return {
        health: a.bot.health,
        food: a.bot.food,
        inventory: inventory(a.bot),
        lastVerified: previous(a)?.results?.slice(-3) || [],
        action: a.actions.currentActionLabel,
        island: a.harness.state.region
            ? { active: a.harness.state.enabled, house: houseProgress(a.bot, a.harness.state.house) }
            : null,
    };
}

export async function readOnly(a, source, text, k) {
    if (k === 'identity') return 'Я Усатый Художник.';
    if (k === 'friend') return 'Пидиди — мой пёс. Ну, по нашей шутке.';
    if (k === 'status') {
        const execTask = a.harness?.runtime?.getActiveTaskSummary?.();
        if (execTask) return `${execTask.goal}${execTask.step ? ` (${execTask.step})` : ''}.`;
        if (a.activeGoal) return `${a.activeGoal.label}, шаг ${a.activeGoal.index + 1} из ${a.activeGoal.steps.length}.`;
        return a.harness.state.region ? a.harness.status : 'Пока ничего не делаю.';
    }
    if (k === 'last') {
        const p = previous(a);
        return p ? `Последнее поручение: ${p.request}. Состояние: ${p.status}.` : 'Поручений пока нет.';
    }
    if (k === 'inventory') {
        const inv = inventory(a.bot);
        const t = normalizeIntent(text);
        let entries = Object.entries(inv);
        if (/дерев|бревн|бревен|древесин/.test(t)) entries = entries.filter(([n]) => n.endsWith('_log'));
        else if (/доск/.test(t)) entries = entries.filter(([n]) => n.endsWith('_planks'));
        else if (/кирк/.test(t)) entries = entries.filter(([n]) => n.endsWith('_pickaxe'));
        else if (/топор/.test(t)) entries = entries.filter(([n]) => n.endsWith('_axe'));
        if (/берез/.test(t)) entries = entries.filter(([n]) => n.startsWith('birch_'));
        return entries.length
            ? entries.slice(0, 12).map(([n, v]) => `${itemLabel(n)} — ${v}`).join(', ') + (entries.length > 12 ? `. И ещё ${entries.length - 12} видов.` : '.')
            : 'Такого нет в рюкзаке.';
    }
    if (k === 'note' && isOwnerUsername(source)) {
        const note = String(text).replace(/^(?:усатый[, ]+)?запомни[ ,:—-]+/iu, '').trim().slice(0, 200);
        if (!note) return 'Что запомнить?';
        const ownerName = getPrimaryOwner();
        const notes = String(a.history.memory || '').split('\n').filter((x) => x.startsWith(`${ownerName}: `));
        if (!notes.includes(`${ownerName}: ${note}`)) notes.push(`${ownerName}: ${note}`);
        while (notes.join('\n').length > 1800 && notes.length) notes.shift();
        a.history.memory = notes.join('\n');
        await a.history.save();
        a.harness?.runtime?.memoryEngine?.remember({
            kind: 'semantic',
            key: 'note:' + Date.now(),
            content: `${ownerName} попросил запомнить: ${note}`,
            source: 'dialogue',
            confidence: 1.0,
        });
        return 'Запомнил.';
    }
    return null;
}

async function modelCall(a, messages, prompt, scope = 'chat', externalSignal = null) {
    const router = a.harness?.runtime?.modelRouter;
    const scoped = router?.beginScopedRequest?.(scope) || null;
    const localController = scoped ? null : new AbortController();
    const rawSignal = scoped ? scoped.signal : localController.signal;
    const signal = externalSignal ? AbortSignal.any([rawSignal, externalSignal]) : rawSignal;
    try {
        const bridge = a.harness?.runtime?.cloudBridge;
        if (bridge) {
            const res = await bridge.sendWithFallback({
                messages,
                systemPrompt: prompt,
                localModel: a.prompter.chat_model,
                signal,
            });
            return res.text;
        }
        return await a.prompter.chat_model.sendRequest(messages, prompt, null, signal);
    } finally {
        scoped?.done?.();
    }
}

async function modelPlan(a, text) {
    a.hudPhase = 'Планирует поручение';
    const recent = a.history.getHistory()
        .filter((t) => ['user', 'assistant'].includes(t.role))
        .slice(-4)
        .map((t) => `${t.role === 'user' ? 'Игрок' : 'Бот'}: ${String(t.content || '').slice(0, 140)}`)
        .join(' | ');
    const prompt = `Преобразуй русское поручение игрока Minecraft в план JSON, без текста и markdown. Формат {"steps":[{"op":"craft","item":"stone_pickaxe","count":1}]}. Операции: gather, craft, give, giveAll, eat, equip, build, plant, explore, approach, follow. Если игрок ссылается на прошлую фразу (например "скинь половину"), бери предмет и количество из недавнего диалога и инвентаря. Не добавляй непрошенные действия, не атакуй никого, не выдумывай координаты. Максимум 6 шагов. Если непонятно, {"steps":[]}. Недавний диалог: ${recent || 'нет'}. Инвентарь: ${JSON.stringify(inventory(a.bot))}.`;
    try {
        const raw = await modelCall(a, [{ role: 'user', content: String(text).slice(0, 600) }], prompt, 'plan');
        const jsonText = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const match = jsonText.match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(match ? match[0] : jsonText);
        const p = validatePlan(parsed.steps, a.bot.registry.itemsByName);
        return p && planAllowed(p, text) ? p : null;
    } catch (e) {
        console.warn('[Plan] invalid output:', e?.message || e);
        return null;
    }
}

async function chat(a, source, text) {
    a.hudPhase = 'Думает над ответом';
    const ownerName = getPrimaryOwner();
    const who = isOwnerUsername(source)
        ? `${ownerName}, владелец и друг`
        : (source === 'PiDiDi' ? 'PiDiDi, другой игрок и друг' : 'другой игрок');
    const h3 = a.harness?.runtime;
    const rawHist = a.history.getHistory().filter((t) => ['user', 'assistant'].includes(t.role)).slice(-6);
    const lastRes = previous(a)?.results?.slice(-3) || [];
    const searchHits = h3?.memoryEngine?.search(a.name, text, 4) || [];
    const pinnedHits = h3?.memoryEngine?.getImportantMemories?.(a.name, 4) || [];
    const mergedMem = [];
    const seenIds = new Set();
    for (const m of [...searchHits, ...pinnedHits]) {
        if (m && !seenIds.has(m.id)) {
            seenIds.add(m.id);
            mergedMem.push(m);
        }
    }
    const activeExec = h3?.getActiveTaskSummary?.() || (a.activeGoal ? { goal: a.activeGoal.label, status: a.activeGoal.status } : null);
    const compiled = h3?.contextCompiler?.compile({
        mode: 'chat',
        sender: source,
        userText: String(text).slice(0, 800),
        worldEngine: h3.worldEngine,
        memoryHits: mergedMem.slice(0, 6),
        assets: h3.assetRegistry?.listAssets() || [],
        taskSummary: activeExec,
        recentTurns: rawHist,
        lastVerified: lastRes,
    });
    const prompt = compiled
        ? compiled.messages[0].content
        : `Ты Усатый Художник (ник UsatyiHudojnik), обычный игрок Minecraft. Собеседник сейчас: ${who}. Говори естественно по-русски, коротко (1-2 фразы), без пафоса, без "босс", без эмодзи. Не выдумывай выполненные действия. Состояние игры: ${JSON.stringify(snapshot(a))}.`;
    const msgs = compiled ? compiled.messages.slice(1) : [{ role: 'user', content: `${who}: ${String(text).slice(0, 800)}` }];
    try {
        const raw = await modelCall(a, msgs, prompt, 'chat');
        const s = String(raw || '').replace(/\p{Extended_Pictographic}/gu, '').replace(/[\uFE0F\u200D]/g, '').replace(/\*[^*\n]{1,80}\*/g, '').trim();
        const clean = !s || /^[!/]/.test(s) || /!\w+\s*\(/.test(s) ? 'Не понял, что ты имеешь в виду.' : s.slice(0, 280);
        return h3?.intentEngine?.antiRepeat ? h3.intentEngine.antiRepeat.guard(clean, () => 'На связи, слышу тебя.') : clean;
    } catch {
        return 'Чёт не смог ответить.';
    }
}

function toGoalSpec(plan, owner, taskId) {
    if (plan.length === 1 && plan[0].op === 'gather') {
        return { type: 'gather', target: plan[0].item, count: plan[0].count, taskId };
    }
    if (plan.length === 2 && plan[0].op === 'gather' && plan[1].op === 'give' && plan[0].item === plan[1].item) {
        return { type: 'gather', target: plan[0].item, count: plan[0].count, giveTo: owner, outputItem: plan[0].item, taskId };
    }
    if (plan.length === 1 && plan[0].op === 'build') {
        return { type: 'build_house', taskId };
    }
    const steps = plan.map((s) => {
        if (s.op === 'gather') return { skillId: 'gather_block', args: { target: s.item, count: s.count }, targetCount: s.count };
        if (s.op === 'craft') return { skillId: 'craft_item', args: { item: s.item, count: s.count } };
        if (s.op === 'give') return { skillId: 'give_to_player', args: { player: owner, item: s.item, count: s.count }, idempotentKey: `give:${taskId}:${owner}:${s.item}:${s.count}` };
        if (s.op === 'giveAll') return { skillId: 'give_to_player', args: { player: owner, all: true }, idempotentKey: `giveAll:${taskId}:${owner}` };
        if (s.op === 'eat') return { skillId: 'eat_food', args: {} };
        if (s.op === 'equip') return { skillId: 'equip_item', args: { item: s.item } };
        if (s.op === 'build') return { skillId: 'build_shelter', args: { mode: 'create' } };
        if (s.op === 'plant') return { skillId: 'plant_sapling', args: {} };
        if (s.op === 'explore') return { skillId: 'explore_area', args: {} };
        if (s.op === 'approach') return { skillId: 'approach_player', args: { player: owner } };
        if (s.op === 'follow') return { skillId: 'follow_player', args: { player: owner } };
        if (s.op === 'hit') return { skillId: 'hit_player', args: { player: owner } };
        if (s.op === 'jump') return { skillId: 'jump_once', args: {} };
        return null;
    }).filter(Boolean);
    return { type: 'compound', steps, taskId };
}

function resolveRelativeHalfPlan(a, text, owner) {
    const t = normalizeIntent(text);
    if (!/(?:скинь|отдай|передай|дай\s+мне).*половин/iu.test(t)) return null;
    const inv = inventory(a.bot);
    const prev = previous(a);
    const hist = a.history.getHistory().slice(-6).map((m) => String(m.content || '')).join(' ');
    const candidates = [];
    if (prev?.steps) {
        for (const s of prev.steps) {
            if (s.item && inv[s.item] > 0) candidates.push(s.item);
        }
    }
    for (const [name, cnt] of Object.entries(inv)) {
        if (cnt >= 2 && (hist.includes(name) || hist.includes(itemLabel(name)))) candidates.push(name);
    }
    const chosen = candidates[0] || Object.entries(inv).find(([, cnt]) => cnt >= 2)?.[0];
    if (!chosen || !inv[chosen]) return null;
    const half = Math.max(1, Math.floor(inv[chosen] / 2));
    return [{ op: 'give', item: chosen, count: half, player: owner }];
}

const danger = (a) => Object.values(a.bot.entities || {}).some(
    (e) => e.position && isActiveThreat(a.bot, e) && e.position.distanceTo(a.bot.entity.position) < 5
);

export async function executeRequest(a, source, text, k, version, opts = {}) {
    const current = () => opts.parallelChat || (version === (a._foregroundVersion || 0));
    if (k === 'chat') {
        await a.history.add(source, text);
        const response = await chat(a, source, text);
        if (current()) {
            await a.history.add(a.name, response);
            await a.history.save();
            await a.routeResponse(source, response);
        }
        return true;
    }
    if (!isOwnerUsername(source)) return false;

    const ownerName = getPrimaryOwner();
    let p = resolveRelativeHalfPlan(a, text, ownerName) || localPlan(text, inventory(a.bot));
    if (p?.[0]?.op === 'gather' && p[0].item === 'oak_log' && !/дуб/.test(normalizeIntent(text))) {
        const w = woodTypes(a.bot)[0];
        if (w) p[0].item = w;
    }
    p = p ? validatePlan(p, a.bot.registry.itemsByName, true) : await modelPlan(a, text);
    if (!current()) return false;
    if (!p) {
        await a.routeResponse(source, 'Не понял поручение целиком. Скажи, что именно сделать.');
        return true;
    }

    const taskId = `req-${Date.now()}`;
    const g = {
        id: taskId,
        request: String(text).slice(0, 600),
        steps: p,
        index: 0,
        label: stepLabel(p[0]),
        status: 'running',
        results: [],
    };
    a.activeGoal = g;
    save(a, g);

    const runtime = a.harness?.runtime;
    try {
        const until = Date.now() + 15000;
        while (current() && Date.now() < until && (a.actions.currentActionLabel.startsWith('mode:') || danger(a))) {
            a.hudPhase = 'Опасность, жду';
            await wait(500);
        }
        if (!current()) return false;
        if (a.actions.currentActionLabel.startsWith('mode:') || danger(a)) {
            g.status = 'blocked';
            save(a, g);
            await a.routeResponse(source, 'Не получилось: рядом опасность.');
            return true;
        }

        const goalSpec = toGoalSpec(p, ownerName, taskId);
        const timeoutMins = p.some((s) => s.op === 'follow') ? 30 : (p.some((s) => s.op === 'build') ? 8 : 5);
        a.hudPhase = g.label;

        const execRes = await a.actions.runAction('request:' + p[0].op, async () => {
            const lease = runtime?.motionArbiter?.acquire('request:' + taskId, MOTION_PRIORITY.MANUAL, g.label);
            if (runtime?.motionArbiter && !lease?.ok) {
                return toolResult('blocked', 'Движение занято более приоритетным действием.');
            }
            try {
                const res = await runtime.executeGoal(taskId, g.request, goalSpec, {
                    leaseToken: lease?.token ?? null,
                    isAborted: () => Boolean(!current() || a.bot.interrupt_code),
                });
                return toolResult(res.ok ? 'ok' : (res.status === 'cancelled' ? 'cancelled' : 'blocked'), res.summary || res.reason || 'Готово');
            } finally {
                lease?.release?.();
            }
        }, { timeout: timeoutMins });

        if (!current()) return false;
        const cleanMsg = String(execRes.text || execRes.message || '')
            .replace(/No path to the goal!/i, 'Путь перекрыт')
            .replace(/Action cancelled/i, 'Отменено')
            .slice(0, 300);
        g.results.push({ op: p[0].op, status: execRes.status, text: cleanMsg });
        g.status = execRes.status === 'ok' ? 'done' : execRes.status;
        save(a, g);

        if (execRes.status !== 'ok') {
            runtime?.memoryEngine?.remember({
                kind: 'episodic',
                content: `Поручение "${g.request}" не выполнено: ${cleanMsg}`,
                source: 'observed',
                confidence: 1.0,
            });
            await a.routeResponse(source, `Не получилось: ${execRes.status === 'cancelled' ? 'прервано.' : cleanMsg}`.slice(0, 260));
            return true;
        }

        const doneMsg = cleanMsg || (p.length === 1 ? 'Готово.' : `Готово. Выполнил ${p.length} шагов.`);
        runtime?.memoryEngine?.remember({
            kind: 'episodic',
            content: `Выполнил поручение "${g.request}": ${doneMsg}`,
            source: 'observed',
            confidence: 1.0,
        });
        await a.routeResponse(source, doneMsg);
        return true;
    } finally {
        if (!current()) {
            g.status = 'cancelled';
            save(a, g);
            runtime?.executor?.cancel?.('foreground_superseded');
        }
        if (a.activeGoal === g) a.activeGoal = null;
    }
}
