const PLAYER_PROFILES = new Map([
    ['spididy', { username: 'SPIDIDY', role: 'owner', trust: 'full', allowTasks: true, allowControl: true }],
    ['pididi', { username: 'PiDiDi', role: 'dog_companion', trust: 'playful', allowTasks: false, allowControl: false }],
]);

const LEAD_FILLER_RE = /^(?:(?:усатый|сука|блядь|бля|нахуй|эй|слышь|давай|короче|ну|да|завали\s+ебало)[,.!?\s]+)+/iu;
const STOP_WORDS_RE = /^(?:стой|стоп|остановись|остановись-ка|замри|хватит|отбой|погоди|подожди|заткнись)(?:\s*(?:[,.!?:;-]\s*|\s+и\s+|\s+(?=(?:подойди|иди|беги|следуй|вернись|приходи|добудь|наруби|убери|сломай|построй)))\s*(.*))?$/iu;
const NEGATED_STOP_RE = /(?:не\s+останавливай|продолжай|не\s+стой|не\s+прекращай)/iu;

const RU_NUMBERS = {
    один: 1, одно: 1, одну: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5,
    шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, пару: 2, десяток: 10, стак: 64,
};

export function resolvePlayerIdentity(sender) {
    const clean = String(sender || '').trim();
    const profile = PLAYER_PROFILES.get(clean.toLowerCase());
    if (profile) return { ...profile };
    return { username: clean || 'unknown', role: 'guest', trust: 'limited', allowTasks: false, allowControl: false };
}

function extractCount(text, fallback = null) {
    const digit = text.match(/(\d+)/);
    if (digit) return Math.min(256, Math.max(1, Number(digit[1])));
    for (const [word, val] of Object.entries(RU_NUMBERS)) {
        if (new RegExp(`(?:^|\\s)${word}(?:\\s|$)`, 'i').test(text)) return val;
    }
    return fallback;
}

function normalizeText(text) {
    return String(text || '')
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/ког\s+мне/giu, 'ко мне')
        .replace(/к\s+мне/giu, 'ко мне')
        .replace(/щумаешь/giu, 'думаешь');
}

export class AntiRepeatFilter {
    constructor(maxHistory = 10) {
        this.maxHistory = maxHistory;
        this.recentReplies = [];
    }

    isDuplicate(candidate) {
        const norm = normalizeText(candidate).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        if (!norm) return true;
        return this.recentReplies.some((prev) => prev === norm);
    }

    record(reply) {
        const norm = normalizeText(reply).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        if (!norm) return;
        this.recentReplies.push(norm);
        if (this.recentReplies.length > this.maxHistory) {
            this.recentReplies.shift();
        }
    }

    guard(candidate, fallbackBuilder) {
        if (!this.isDuplicate(candidate)) {
            this.record(candidate);
            return candidate;
        }
        const alt = typeof fallbackBuilder === 'function' ? fallbackBuilder() : 'Принял, действую по обстановке.';
        const finalText = this.isDuplicate(alt) ? `${alt} (#${this.recentReplies.length + 1})` : alt;
        this.record(finalText);
        return finalText;
    }
}

export class IntentEngine {
    constructor(options = {}) {
        this.botName = options.botName || 'UsatyiHudojnik';
        this.antiRepeat = options.antiRepeat || new AntiRepeatFilter();
    }

    classify(sender, rawText) {
        const text = normalizeText(rawText);
        const identity = resolvePlayerIdentity(sender);
        if (!text) return { intent: 'ignore', identity, cancelsTask: false };

        const cleanedForStop = text.replace(LEAD_FILLER_RE, '').trim();
        if (!NEGATED_STOP_RE.test(cleanedForStop)) {
            const stopMatch = cleanedForStop.match(STOP_WORDS_RE);
            if (stopMatch) {
                const tail = normalizeText((stopMatch[1] || '').replace(/^(?:и|а|давай)\s+/iu, ''));
                if (!tail) {
                    return {
                        intent: 'stop',
                        identity,
                        cancelsTask: identity.allowControl,
                        authorized: identity.allowControl,
                    };
                }
                const next = this._classifyCommandBody(tail, identity);
                return {
                    intent: 'compound_control',
                    interruptFirst: identity.allowControl,
                    cancelsTask: identity.allowControl,
                    authorized: identity.allowControl,
                    nextIntent: next,
                    tailText: tail,
                    identity,
                };
            }
        }

        const body = this._classifyCommandBody(cleanedForStop || text, identity);
        return { ...body, identity };
    }

    _classifyCommandBody(text, identity) {
        const lower = text.toLowerCase();

        // Direct identity questions (no LLM needed, does not cancel task)
        if (/(?:кто\s+ты|как\s+тебя\s+зовут|твое\s+имя|твоё\s+имя|кто\s+(?:твой\s+)?хозяин|кто\s+такой\s+(?:spididy|pididi|пидиди)|что\s+думаешь\s+о\s+(?:пидиди|pididi))/iu.test(lower)) {
            return { intent: 'identity', cancelsTask: false, readOnly: true, text };
        }

        // Gather/chop/clear commands checked BEFORE read-only inventory queries so "деревья есть, иди руби их" executes!
        if (
            /(?:убер[иеё](?:ш|шь)?|слома(?:й|ешь|еш)?|расчист[иь]|выкопай|снеси).*(?:грави|графин|земл|блок|камен)/iu.test(lower)
            || /(?:грави|графин|земл|блок|камен).*(?:убер[иеё](?:ш|шь)?|слома(?:й|ешь|еш)?|расчист[иь]|выкопай|снеси)/iu.test(lower)
        ) {
            return {
                intent: 'task',
                action: 'gather',
                target: this._detectResource(lower) || 'gravel',
                count: extractCount(lower, 4),
                cancelsTask: identity.allowTasks,
                authorized: identity.allowTasks,
            };
        }

        if (/(?:руби|наруби|выруби|сруби).*(?:дерев|брев|брёв|дуб|их)|(?:добудь|накопай|собери|принеси|набери)/iu.test(lower)) {
            const target = this._detectResource(lower) || (/(?:руби|дерев|их)/iu.test(lower) ? 'oak_log' : null);
            return {
                intent: 'task',
                action: target ? 'gather' : 'llm_plan',
                target: target || text,
                count: extractCount(lower, 6),
                cancelsTask: identity.allowTasks,
                authorized: identity.allowTasks,
                text,
            };
        }

        // Read-only world/inventory/memory/sound queries: never cancel active work or mutate world
        if (/(?:что\s+в\s+инвентар|инвентар[ьяе]|что\s+у\s+тебя\s+есть|что\s+нес[её]шь|где\s+(?:твой\s+)?дом|статус|где\s+ты|что\s+слышишь|какие\s+вещи|сколько\s+(?:у\s+тебя|в\s+инвентаре))/iu.test(lower)) {
            return { intent: 'read_query', queryType: this._detectQueryType(lower), cancelsTask: false, readOnly: true, text };
        }

        // Follow vs Approach
        if (/(?:иди\s+за\s+мной|следуй\s+за\s+мной|за\s+мной)/iu.test(lower)) {
            return { intent: 'task', action: 'follow_player', target: identity.username, cancelsTask: identity.allowControl, authorized: identity.allowControl };
        }
        if (/(?:подойди|ко\s+мне|иди\s+сюда|подходи|подойди\s+ко\s+мне)/iu.test(lower)) {
            return { intent: 'task', action: 'approach_player', target: identity.username, cancelsTask: identity.allowControl, authorized: identity.allowControl };
        }

        // Give items
        if (/(?:отдай|скинь|выброси|дай\s+мне|передай)/iu.test(lower)) {
            return {
                intent: 'task',
                action: 'give_items',
                target: this._detectResource(lower),
                count: extractCount(lower, null),
                player: identity.username,
                cancelsTask: identity.allowTasks,
                authorized: identity.allowTasks,
            };
        }

        // Clear/remove gravel or blocks fallback & Gather resources handled above

        // Build / repair house or shelter
        if (/(?:построй|строй|почини|отремонтируй).*(?:дом|хижин|укрыт|баз|мост)/iu.test(lower)) {
            return {
                intent: 'task',
                action: /почини|отремонтируй/iu.test(lower) ? 'repair_shelter' : 'build_house',
                cancelsTask: identity.allowTasks,
                authorized: identity.allowTasks,
                text,
            };
        }

        // Water exit
        if (/(?:вылезай|выплыв|на\s+сушу|на\s+берег|из\s+воды)/iu.test(lower)) {
            return { intent: 'task', action: 'escape_water', cancelsTask: identity.allowControl, authorized: identity.allowControl };
        }

        // Sleep
        if (/(?:ложись\s+спать|поспи|лечь\s+спать)/iu.test(lower)) {
            return { intent: 'task', action: 'sleep', cancelsTask: identity.allowTasks, authorized: identity.allowTasks };
        }

        // Insults/banter NEVER turn into attackPlayer or action cancellation
        return { intent: 'chat', cancelsTask: false, readOnly: false, text };
    }

    _detectQueryType(lower) {
        if (/инвентар|есть|нес[её]шь|вещи|сколько/i.test(lower)) return 'inventory';
        if (/дом|постройк/i.test(lower)) return 'assets';
        if (/слыш/i.test(lower)) return 'hearing';
        return 'status';
    }

    _detectResource(lower) {
        if (/грави|графин/i.test(lower)) return 'gravel';
        if (/дерев|брев|брёв|дуб/i.test(lower)) return 'oak_log';
        if (/дос[о]?к/i.test(lower)) return 'oak_planks';
        if (/булыж|камен|камн/i.test(lower)) return 'stone';
        if (/угол|угл/i.test(lower)) return 'coal_ore';
        if (/желез/i.test(lower)) return 'iron_ore';
        if (/песо?к/i.test(lower)) return 'sand';
        if (/земл|дерн|дёрн/i.test(lower)) return 'dirt';
        if (/хлеб|ед[аыу]/i.test(lower)) return 'bread';
        return null;
    }

    answerDeterministicQuery(classified, worldSnapshot, assetRegistry = null, hearing = null) {
        const f = worldSnapshot?.observedFacts || {};
        if (classified.intent === 'identity') {
            return 'Я Усатый Художник (UsatyiHudojnik). Владелец — SPIDIDY, а PiDiDi — наш пёс по роли.';
        }
        if (classified.queryType === 'inventory') {
            const entries = Object.entries(f.inventory?.counts || {});
            const held = f.heldItem ? `${f.heldItem.name} x${f.heldItem.count}` : 'пусто';
            if (entries.length === 0) return `В руке ${held}, инвентарь пуст.`;
            const summary = entries.map(([name, cnt]) => `${name}: ${cnt}`).join(', ');
            return `В руке: ${held}. Всего в инвентаре: ${summary}.`;
        }
        if (classified.queryType === 'assets') {
            const assets = assetRegistry?.listAssets?.() || [];
            if (assets.length === 0) return 'Построенных объектов пока не записано.';
            return `Мои объекты: ${assets.map((a) => `${a.name} (${a.x},${a.y},${a.z}, ${a.status})`).join('; ')}.`;
        }
        if (classified.queryType === 'hearing') {
            return hearing?.getSummary?.() || 'Слух активен, звуковых угроз нет.';
        }
        const pos = f.position ? `(${f.position.x}, ${f.position.y}, ${f.position.z})` : 'координаты неизвестны';
        return `Я на ${pos}, HP ${f.health ?? '?'}/20, еда ${f.food ?? '?'}/20${f.taskState ? `, задача: ${f.taskState.goal}` : ', свободен'}.`;
    }
}
