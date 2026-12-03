import { writeFileSync, readFileSync, mkdirSync, existsSync, renameSync } from 'fs';
import { NPCData } from './npc/data.js';
import settings from './settings.js';


export class History {
    constructor(agent) {
        this.agent = agent;
        this.name = agent.name;
        this.memory_fp = `./bots/${this.name}/memory.json`;
        this.full_history_fp = undefined;

        mkdirSync(`./bots/${this.name}/histories`, { recursive: true });

        this.turns = [];

        // Natural language memory as a summary of recent messages + previous memory
        this.memory = '';

        // Maximum number of messages to keep in context before saving chunk to memory
        this.max_messages = settings.max_messages;

        // Number of messages to remove from current history and save into memory
        this.summary_chunk_size = 5; 
        // chunking reduces expensive calls to promptMemSaving and appendFullHistory
        // and improves the quality of the memory summary
    }

    getHistory() { // expects an Examples object
        return JSON.parse(JSON.stringify(this.turns));
    }

    async summarizeMemories(turns) {
        // Keep explicit owner notes, never promote model chatter to facts.
        const notes = String(this.memory || '').split('\n').filter(x=>x.startsWith('SPIDIDY: '));
        for (const turn of turns) {
            if (turn.role !== 'user') continue;
            const match = /^SPIDIDY:\s*запомни\s*[:,—-]?\s+(.+)$/iu.exec(String(turn.content || '').trim());
            if (!match) continue;
            const note = 'SPIDIDY: ' + match[1].slice(0,200);
            if (!notes.includes(note)) notes.push(note);
        }
        while (notes.join('\n').length > 1800 && notes.length) notes.shift();
        this.memory = notes.join('\n');
        console.log('Memory updated to:', this.memory);
    }

    async appendFullHistory(to_store) {
        if (this.full_history_fp === undefined) {
            const string_timestamp = new Date().toLocaleString().replace(/[/:]/g, '-').replace(/ /g, '').replace(/,/g, '_');
            this.full_history_fp = `./bots/${this.name}/histories/${string_timestamp}.json`;
            writeFileSync(this.full_history_fp, '[]', 'utf8');
        }
        try {
            const data = readFileSync(this.full_history_fp, 'utf8');
            let full_history = JSON.parse(data);
            full_history.push(...to_store);
            writeFileSync(this.full_history_fp, JSON.stringify(full_history, null, 4), 'utf8');
        } catch (err) {
            console.error(`Error reading ${this.name}'s full history file: ${err.message}`);
        }
    }

    async add(name, content) {
        let role = 'assistant';
        const rawText = String(content || '').trim();
        if (name === 'system') {
            role = 'system';
        }
        else if (name !== this.name) {
            role = 'user';
            content = `${name}: ${rawText}`;
        }
        this.turns.push({role, content});

        // Record real dialogue & facts into Cognition SQLite memory
        const memEngine = this.agent?.harness?.runtime?.memoryEngine;
        if (memEngine && rawText && role !== 'system') {
            const isExplicitNote = role === 'user' && /\bзапомни\b/iu.test(rawText);
            const isGiftOrEvent = role === 'user' && /(?:дарю|держи|отдал|принес|принёс|живёт|наш дом|сундук|наш п[её]с)/iu.test(rawText);
            memEngine.remember({
                kind: isExplicitNote ? 'semantic' : (name === 'SPIDIDY' || name === 'PiDiDi') ? 'episodic' : 'social',
                key: isExplicitNote ? `note:${Date.now()}` : undefined,
                content: `${name}: ${rawText.slice(0, 300)}`,
                source: role === 'user' ? 'dialogue' : 'observed',
                confidence: isExplicitNote || isGiftOrEvent ? 0.95 : 0.75,
                ttlMs: (isExplicitNote || isGiftOrEvent) ? null : 48 * 3600 * 1000,
            });
        }

        if (this.turns.length >= this.max_messages) {
            let chunk = this.turns.splice(0, this.summary_chunk_size);
            while (this.turns.length > 0 && this.turns[0].role === 'assistant')
                chunk.push(this.turns.shift()); // remove until turns starts with system/user message

            await this.summarizeMemories(chunk);
            await this.appendFullHistory(chunk);
        }
    }

    async save() {
        try {
            const data = {
                memory: this.memory,
                turns: this.turns,
                self_prompting_state: this.agent.self_prompter.state,
                self_prompt: this.agent.self_prompter.isStopped() ? null : this.agent.self_prompter.prompt,
                taskStart: this.agent.task.taskStartTime,
                last_sender: this.agent.last_sender,
                agent_system: this.agent.agentSystem?.snapshot()
            };
            const temporary = `${this.memory_fp}.${process.pid}.tmp`;
            writeFileSync(temporary, JSON.stringify(data, null, 2));
            renameSync(temporary, this.memory_fp);
            console.log('Saved memory to:', this.memory_fp);
        } catch (error) {
            console.error('Failed to save history:', error);
            throw error;
        }
    }

    load() {
        try {
            if (!existsSync(this.memory_fp)) {
                console.log('No memory file found.');
                return null;
            }
            const data = JSON.parse(readFileSync(this.memory_fp, 'utf8'));
            if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Memory file must contain an object');
            this.memory = typeof data.memory === 'string' ? data.memory : '';
            this.turns = Array.isArray(data.turns) ? data.turns.filter(t => t && ['system','user','assistant'].includes(t.role) && typeof t.content === 'string') : [];
            this.agent.agentSystem?.restore(data.agent_system, this.getHistory());
            console.log('Loaded memory:', this.memory);
            return data;
        } catch (error) {
            console.error('Failed to load history:', error);
            const backup = `${this.memory_fp}.corrupt-${Date.now()}`;
            try { renameSync(this.memory_fp, backup); console.warn('Preserved unreadable memory at:', backup); }
            catch (backupError) { console.warn('Could not preserve unreadable memory:', backupError.message); }
            this.clear();
            return null;
        }
    }

    clear() {
        this.turns = [];
        this.memory = '';
    }
}
