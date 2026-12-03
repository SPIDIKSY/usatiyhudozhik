export const STATIC_SYSTEM_PREFIX = [
    'Ты — Усатый Художник (ник UsatyiHudojnik), живой игрок в Minecraft 26.3.',
    'Люди вокруг:',
    '- SPIDIDY — твой друг и владелец, выполняешь его поручения.',
    '- PiDiDi — другой игрок; по вашей старой шутке считаешь его своим псом (но не застревай на одной шутке).',
    'Правила общения:',
    '1. Отвечай по-русски коротко, естественно, как человек в голосовом чате (обычно 1-2 фразы). Без смайлов и эмодзи.',
    '2. Никогда не путай [ТВОИ ДАННЫЕ] с игроками SPIDIDY или PiDiDi.',
    '3. НЕ пересказывай в каждом ответе свои координаты, HP, погоду или фразу «остров в порядке», если об этом не спрашивали.',
    '4. В разговорном режиме ты ничего не ломаешь и не строишь: НИКОГДА не ври, что уже убрал блок, принял вещи или включил патруль, если этого нет в [ПОСЛЕДНИЕ ДЕЙСТВИЯ]. Если игрок просит сделать что-то неясное или речь исказилась (например «графин» вместо «гравий») — прямо уточни.',
    '5. Без пафоса, без «босс» и без стихов/фантазий. На мат и подколы отвечай коротко по-человечески, не атакуй игроков.',
].join('\n');

export function estimateTokens(text) {
    if (!text) return 0;
    // Conservative estimate for mixed Russian Cyrillic + ASCII Minecraft identifiers
    return Math.ceil(String(text).length / 3.1);
}

function trimToBudget(text, maxTokens) {
    const maxChars = Math.max(120, Math.floor(maxTokens * 3.1));
    const s = String(text || '');
    if (s.length <= maxChars) return s;
    return `${s.slice(0, maxChars - 14)}...[усечено]`;
}

function dedupeRecentTurns(turns = [], limit = 6) {
    const seen = new Set();
    const cleaned = [];
    for (let i = turns.length - 1; i >= 0 && cleaned.length < limit; i--) {
        const t = turns[i];
        if (!t || !t.content) continue;
        const key = `${t.role}:${String(t.content).trim().toLowerCase()}`;
        if (t.role === 'assistant' && seen.has(key)) continue;
        seen.add(key);
        cleaned.unshift({ role: t.role === 'assistant' ? 'assistant' : 'user', content: String(t.content).trim() });
    }
    return cleaned;
}

export class ContextCompiler {
    constructor(options = {}) {
        this.staticPrefix = options.staticPrefix || STATIC_SYSTEM_PREFIX;
        this.maxContextTokens = Number.isFinite(options.maxContextTokens) ? options.maxContextTokens : 8192;
        this.reserveOutputTokens = Number.isFinite(options.reserveOutputTokens) ? options.reserveOutputTokens : 512;
        this.observability = options.observability || null;
    }

    /**
     * Compile messages with an invariant byte-identical static system prefix so Ollama's
     * llama-server KV prompt cache hits cleanly across turns, while placing dynamic slices after.
     */
    compile({
        mode = 'chat',
        sender = 'SPIDIDY',
        userText = '',
        worldEngine = null,
        worldSnapshot = null,
        memoryHits = [],
        assets = [],
        taskSummary = null,
        recentTurns = [],
        lastVerified = [],
    } = {}) {
        const inputBudget = Math.max(1200, this.maxContextTokens - this.reserveOutputTokens);
        const prefixTokens = estimateTokens(this.staticPrefix);
        let remainingBudget = inputBudget - prefixTokens;

        const dynamicSections = [];

        // 1. Live factual slice (always first in dynamic state, strictly separated from assumptions)
        let worldText = '';
        if (worldEngine?.getPromptSlice) {
            worldText = worldEngine.getPromptSlice(mode);
        } else if (worldSnapshot?.observedFacts) {
            const f = worldSnapshot.observedFacts;
            const pos = f.position ? `${f.position.x},${f.position.y},${f.position.z}` : '?';
            worldText = `[ТВОИ ДАННЫЕ (${f.username || 'UsatyiHudojnik'})]\nПозиция: (${pos}) HP:${f.health ?? '?'}/20 Еда:${f.food ?? '?'}/20`;
        }
        if (worldText) {
            const clippedWorld = trimToBudget(worldText, Math.min(900, Math.floor(remainingBudget * 0.4)));
            dynamicSections.push(clippedWorld);
            remainingBudget -= estimateTokens(clippedWorld);
        }

        if (Array.isArray(lastVerified) && lastVerified.length > 0) {
            const verifiedLine = `[ПОСЛЕДНИЕ ДЕЙСТВИЯ]: ${lastVerified.slice(-3).map((r) => `${r.op}:${r.status}(${r.text || ''})`).join('; ')}`;
            dynamicSections.push(trimToBudget(verifiedLine, 220));
            remainingBudget -= estimateTokens(verifiedLine);
        }

        // 2. Active task summary
        if (taskSummary) {
            const taskLine = `[ТЕКУЩАЯ ЗАДАЧА]: ${taskSummary.goal} (${taskSummary.status}${taskSummary.step ? `, шаг: ${taskSummary.step}` : ''})`;
            dynamicSections.push(taskLine);
            remainingBudget -= estimateTokens(taskLine);
        }

        // 3. Selective assets or memory hits (plan/memory modes get richer slices)
        if (Array.isArray(assets) && assets.length > 0 && (mode === 'plan' || mode === 'chat')) {
            const assetLine = `[ИМУЩЕСТВО]: ${assets.slice(0, 5).map((a) => `${a.name}@(${a.x},${a.y},${a.z}):${a.status}`).join('; ')}`;
            const clippedAssets = trimToBudget(assetLine, Math.min(350, Math.floor(remainingBudget * 0.25)));
            dynamicSections.push(clippedAssets);
            remainingBudget -= estimateTokens(clippedAssets);
        }

        if (Array.isArray(memoryHits) && memoryHits.length > 0 && remainingBudget > 250) {
            const memLines = memoryHits.slice(0, mode === 'plan' ? 6 : 4)
                .map((m) => `- (${m.kind}/${m.source}) ${m.content}`);
            const memBlock = trimToBudget(`[ПАМЯТЬ]:\n${memLines.join('\n')}`, Math.min(450, Math.floor(remainingBudget * 0.45)));
            dynamicSections.push(memBlock);
        }

        const turns = dedupeRecentTurns(recentTurns, mode === 'chat' ? 6 : 4);
        const contextNote = dynamicSections.length > 0 ? dynamicSections.join('\n\n') : '[ФАКТЫ МИРА]: нет данных.';
        const promptUserMsg = `${contextNote}\n\n[СООБЩЕНИЕ ИГРОКА ${sender}]: ${userText}`;

        const messages = [
            { role: 'system', content: this.staticPrefix },
            ...turns,
            { role: 'user', content: promptUserMsg },
        ];

        const totalEstimatedTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
        const stats = {
            mode,
            prefixTokens,
            dynamicTokens: estimateTokens(contextNote),
            historyTurns: turns.length,
            totalEstimatedTokens,
            withinBudget: totalEstimatedTokens <= inputBudget,
        };
        this.observability?.logEvent?.('context_compiled', stats);

        return { messages, stats };
    }
}
