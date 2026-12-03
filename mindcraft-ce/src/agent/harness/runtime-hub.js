import fs from 'node:fs';
import path from 'node:path';
import { HearingEngine } from './hearing.js';
import { WorldEngine } from './world-engine.js';
import { MemoryEngine, migrateLegacyMemory } from './memory-engine.js';
import { AssetRegistry } from './asset-registry.js';
import { MotionArbiter, MOTION_PRIORITY } from './motion-arbiter.js';
import { ReflexEngine } from './reflex-engine.js';
import { SkillRegistry, registerDefaultSkills } from './skill-registry.js';
import { createDefaultSkillActions } from './skill-actions.js';
import { TaskMemory } from './task-memory.js';
import { ResourceReservation } from './resource-reservation.js';
import { PreparationEngine } from './preparation.js';
import { HybridPlanner } from './planner.js';
import { AdaptiveExecutor } from './adaptive-executor.js';
import { IntentEngine } from './intent-engine.js';
import { ExperienceEngine } from './experience-engine.js';
import { GoalEngine } from './goal-engine.js';
import { ContextCompiler } from './context-compiler.js';
import { ModelRouter } from './model-router.js';
import { createLlmRuntime } from './llm-runtime.js';
import { Observability } from './observability.js';
import { CloudModelBridge } from './cloud-bridge.js';
import { VoiceRadioManager } from '../../voice/radio.js';
import { disableVeinminerForBot } from './veinminer-guard.js';
import { getPrimaryOwner } from './player-config.js';

export class HarnessRuntimeHub {
    constructor(agent, options = {}) {
        this.agent = agent;
        this.agentName = options.agentName || agent?.name || 'UsatyiHudojnik';
        const botDir = options.botDir || (agent?.name ? path.resolve('bots', agent.name) : null);
        const temporaryMemory = options.temporaryMemory === true || options.useDisk === false;
        let sqlitePath = options.sqlitePath || ':memory:';
        if (!options.sqlitePath && !temporaryMemory && botDir) {
            fs.mkdirSync(botDir, { recursive: true });
            sqlitePath = path.join(botDir, 'cognition.sqlite');
        }
        const hasBotDir = Boolean(botDir && fs.existsSync(botDir));
        const logPath = options.logPath !== undefined
            ? options.logPath
            : (!temporaryMemory && hasBotDir ? path.join(botDir, 'logs', 'harness-events.jsonl') : null);

        this.observability = new Observability({ logPath });
        this.llmRuntime = createLlmRuntime({
            backend: process.env.HUDOJNIK_RUNTIME || 'ollama',
            model: options.model || 'hudojnik-instruct',
            observability: this.observability,
        });
        this.memoryEngine = new MemoryEngine(sqlitePath, {
            namespace: this.agentName,
            embedder: process.env.HUDOJNIK_EMBED_MEMORY === '0' || options.disableEmbedder
                ? null
                : (text) => this.llmRuntime.embed(text),
        });
        this.assetRegistry = new AssetRegistry(this.memoryEngine.db, { namespace: this.agentName });
        this.taskMemory = new TaskMemory(this.memoryEngine.db, { namespace: this.agentName });
        this.experienceEngine = new ExperienceEngine(this.memoryEngine.db, { namespace: this.agentName });

        if (botDir && fs.existsSync(botDir) && options.migrate !== false) {
            migrateLegacyMemory(botDir, this.memoryEngine);
            const islandFile = path.join(botDir, 'island-state.json');
            if (fs.existsSync(islandFile)) {
                try {
                    const island = JSON.parse(fs.readFileSync(islandFile, 'utf8'));
                    this.assetRegistry.seedFromIslandState(island);
                } catch {
                    // Non-fatal startup fallback
                }
            }
        }

        this.hearing = new HearingEngine(agent?.bot || null);
        this.motionArbiter = new MotionArbiter(agent?.bot || null);
        this.worldEngine = new WorldEngine(agent || null, {
            hearing: this.hearing,
            assetRegistry: this.assetRegistry,
            motionArbiter: this.motionArbiter,
        });

        this.reservation = new ResourceReservation();
        this.preparation = new PreparationEngine();
        this.skillRegistry = registerDefaultSkills(
            new SkillRegistry(),
            options.skillActions || createDefaultSkillActions(agent || {}, this)
        );
        this.planner = new HybridPlanner({
            preparation: this.preparation,
            assetRegistry: this.assetRegistry,
            experienceEngine: this.experienceEngine,
        });
        this.executor = new AdaptiveExecutor({
            skillRegistry: this.skillRegistry,
            planner: this.planner,
            worldEngine: this.worldEngine,
            taskMemory: this.taskMemory,
            memoryEngine: this.memoryEngine,
            reservation: this.reservation,
            observability: this.observability,
        });
        this.reflexEngine = new ReflexEngine(agent || null, {
            arbiter: this.motionArbiter,
            hearing: this.hearing,
            worldEngine: this.worldEngine,
            observability: this.observability,
            onSuspend: (hazard) => this.executor.suspend(hazard.kind),
            onResume: () => this.executor.resume(),
        });

        this.intentEngine = new IntentEngine({ botName: this.agentName });
        this.goalEngine = new GoalEngine({
            assetRegistry: this.assetRegistry,
            experienceEngine: this.experienceEngine,
        });
        this.contextCompiler = new ContextCompiler({ observability: this.observability });
        this.cloudBridge = new CloudModelBridge({ observability: this.observability });
        this.modelRouter = new ModelRouter({
            localRuntime: this.llmRuntime,
            cloudEnabled: process.env.HUDOJNIK_CLOUD === '1',
            cloudHandler: options.cloudHandler || null,
            observability: this.observability,
        });
        this.voiceRadio = null;
        this._deathBot = null;
        this._deathHandler = null;
    }

    attachBot(bot) {
        if (!bot) return;
        if (this._deathBot && this._deathBot !== bot && this._deathHandler) {
            this._deathBot.off?.('death', this._deathHandler);
            this._deathBot.removeListener?.('death', this._deathHandler);
            this._deathBot = null;
            this._deathHandler = null;
            this.hearing.detach();
            this.reflexEngine.detach();
            this.motionArbiter.detachBot();
        }
        this.hearing.bot = bot;
        this.worldEngine.bot = bot;
        this.motionArbiter.attachBot(bot);
        this.reflexEngine.bot = bot;
        this.hearing.attach();
        this.reflexEngine.attach();
        disableVeinminerForBot(bot);
        if (typeof bot.on === 'function' && this._deathBot !== bot) {
            this._deathBot = bot;
            this._deathHandler = () => {
                const pos = bot.entity?.position;
                if (pos) {
                    const dim = bot.game?.dimension || 'overworld';
                    this.memoryEngine.rememberPlace(
                        `death:${dim}:${Math.round(pos.x)},${Math.round(pos.z)}`,
                        `Место смерти в ${dim}: (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})`,
                        { dimension: dim, x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }
                    );
                }
            };
            bot.on('death', this._deathHandler);
        }
        if (bot.voicechat && !this.voiceRadio) {
            this.voiceRadio = new VoiceRadioManager(bot);
            void this.voiceRadio.ensureRadioChannel();
        } else if (this.voiceRadio) {
            this.voiceRadio.bot = bot;
        }
        bot.harness3 = this;
    }

    async handleInboundText(sender, rawText, legacyHandler = null) {
        const classified = this.intentEngine.classify(sender, rawText);
        this.observability.logEvent('intent_classified', {
            sender,
            intent: classified.intent,
            action: classified.action || null,
            authorized: classified.authorized ?? null,
        });

        if (classified.intent === 'ignore') return { handled: true, reply: null };

        if (classified.intent === 'stop' && classified.authorized) {
            this.voiceRadio?.interruptAllSpeech('stop_command');
            this.modelRouter.cancelScope('plan', 'stop_command');
            this.executor.cancel('stop_command');
            this.motionArbiter.stopAll('stop_command');
            if (legacyHandler) await legacyHandler(sender, rawText, classified);
            const reply = this.intentEngine.antiRepeat.guard('Стою, всё остановил.', null, { allowRepeat: true });
            return { handled: true, interrupted: true, reply, classified };
        }

        if (classified.intent === 'compound_control' && classified.authorized) {
            this.voiceRadio?.interruptAllSpeech('compound_control');
            this.modelRouter.cancelScope('plan', 'compound_control');
            this.executor.cancel('compound_control');
            this.motionArbiter.stopAll('compound_control');
            if (legacyHandler) {
                await legacyHandler(sender, classified.tailText || rawText, classified.nextIntent);
            }
            const reply = this.intentEngine.antiRepeat.guard(`Остановился, выполняю: ${classified.tailText}`);
            return { handled: true, interrupted: true, forwardedTail: classified.tailText, reply, classified };
        }

        if (classified.intent === 'identity' || classified.intent === 'read_query') {
            const snap = this.worldEngine.capture();
            const rawReply = this.intentEngine.answerDeterministicQuery(
                classified,
                snap,
                this.assetRegistry,
                this.hearing
            );
            const reply = this.intentEngine.antiRepeat.guard(rawReply, null, { allowRepeat: true });
            return { handled: true, readOnly: true, skippedLLM: true, reply, classified };
        }

        if (classified.intent === 'task' && !classified.authorized) {
            const reply = this.intentEngine.antiRepeat.guard(
                classified.identity?.role === 'dog_companion'
                    ? 'PiDiDi, команды мне только SPIDIDY даёт, не борзей.'
                    : 'Слушаю только поручения владельца SPIDIDY.'
            );
            return { handled: true, denied: true, reply, classified };
        }

        return { handled: false, classified };
    }

    _buildTaskMeta(overrides = {}) {
        const bot = this.agent?.bot;
        return {
            worldIdentity: overrides.worldIdentity ?? bot?.worldIdentity ?? this.agent?.harness?.state?.worldIdentity ?? null,
            dimension: overrides.dimension ?? bot?.game?.dimension ?? null,
            owner: overrides.owner ?? getPrimaryOwner(),
            region: overrides.region !== undefined ? overrides.region : (this.agent?.harness?.state?.region || bot?.hudojnikRegion || null),
        };
    }

    isWorldReadyForRestore() {
        const bot = this.agent?.bot;
        if (!bot?.entity?.position) return false;
        if (bot.isAlive === false) return false;
        if (typeof bot.blockAt === 'function' && !bot.blockAt(bot.entity.position.floored())) {
            return false;
        }
        return true;
    }

    async restorePersistedTask(ctx = {}) {
        if (ctx.requireWorldReady !== false && this.agent?.bot && !this.isWorldReadyForRestore()) {
            return null;
        }
        if (this.reflexEngine?.activeReflex || this.executor?.activeTask || ctx.manualActive) {
            return null;
        }
        const expectedMeta = this._buildTaskMeta(ctx.expectedMeta || {});
        return await this.executor.resumePersistedTask({
            ...ctx,
            expectedMeta,
        });
    }

    async executeGoal(taskId, goalText, goalSpec, ctx = {}) {
        const startedAt = Date.now();
        const world = this.worldEngine.capture();
        const plan = this.planner.plan(goalSpec, world, this.reservation);
        if (!plan?.ok) {
            this.experienceEngine.recordOutcome(goalSpec?.type || 'generic', plan?.strategy || 'plan_invalid', {
                ok: false,
                durationMs: Date.now() - startedAt,
                reason: plan?.reason || 'plan_invalid',
            });
            return {
                ok: false,
                status: plan?.strategy || 'plan_invalid',
                summary: plan?.reason || 'Не удалось построить план.',
                taskId,
            };
        }
        const meta = this._buildTaskMeta(ctx.meta || {});
        const priority = ctx.priority || (String(taskId || '').startsWith('island-') ? 'autonomous' : 'manual');
        const res = await this.executor.executePlan(taskId, goalText, plan, { ...ctx, priority, meta });
        this.experienceEngine.recordOutcome(goalSpec?.type || 'generic', plan.strategy || 'default', {
            ok: res.ok,
            durationMs: Date.now() - startedAt,
            reason: res.status || '',
        });
        return res;
    }

    getActiveTaskSummary() {
        const active = this.executor?.activeTask;
        if (!active) return null;
        const top = active.stack?.[active.stack.length - 1] || null;
        return {
            taskId: active.taskId,
            goal: active.goal,
            status: active.status,
            step: top ? `${top.skillId}(${top.progress || 0}/${top.targetCount || 1})` : null,
            remainingSteps: active.stack?.length || 0,
        };
    }

    runSafeReflexTick(now = Date.now()) {
        return this.reflexEngine.tick(now);
    }

    acquireTaskMotion(owner, reason) {
        return this.motionArbiter.acquire(owner, MOTION_PRIORITY.TASK, reason);
    }

    dispose() {
        this.modelRouter.cancelScope('plan', 'runtime_disposed');
        this.modelRouter.cancelScope('chat', 'runtime_disposed');
        this.executor.cancel('runtime_disposed');
        this.motionArbiter.stopAll('runtime_disposed');
        this.motionArbiter.detachBot();
        if (this._deathBot && this._deathHandler) {
            this._deathBot.off?.('death', this._deathHandler);
            this._deathBot.removeListener?.('death', this._deathHandler);
            this._deathBot = null;
            this._deathHandler = null;
        }
        this.hearing.detach();
        this.reflexEngine.detach();
        void this.voiceRadio?.leaveRadioChannel?.();
        this.memoryEngine.close();
    }
}
