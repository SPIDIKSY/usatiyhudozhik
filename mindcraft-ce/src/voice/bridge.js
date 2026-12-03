import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VoiceRadioManager } from './radio.js';
import { getAllowedVoiceSpeakers, isOwnerUsername } from '../agent/harness/player-config.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export function resolveVoicePython(rootDir = ROOT_DIR) {
    if (process.env.VOICE_PYTHON) return process.env.VOICE_PYTHON;
    const candidates = process.platform === 'win32'
        ? [path.join(rootDir, 'voice/.venv/Scripts/python.exe'), path.join(rootDir, 'voice/.venv/bin/python'), 'python']
        : [path.join(rootDir, 'voice/.venv/bin/python'), path.join(rootDir, 'voice/.venv/bin/python3'), 'python3'];
    return candidates.find((p) => !path.isAbsolute(p) || fs.existsSync(p)) || candidates[candidates.length - 1];
}
const require = createRequire(import.meta.url);
const plugin = require(path.join(ROOT_DIR, 'VoiceTest/package/lib/index.js'));

export const voiceContext = new AsyncLocalStorage();
const attachedVoiceBots = new WeakSet();

export function loadVoicePlugin(bot) {
    bot.loadPlugin(plugin.plugin);
}

export function attachVoice(agent) {
    const bot = agent.bot;
    if (!bot?.voicechat || process.env.HUDOJNIK_VOICE === '0') {
        return;
    }
    if (attachedVoiceBots.has(bot)) return;
    attachedVoiceBots.add(bot);
    const allowed = getAllowedVoiceSpeakers();
    const speakers = new Map();
    const pending = new Map();

    let ready = false;
    let connected = false;
    let speaking = false;
    let processing = false;
    let closed = false;
    let nextId = 0;
    let playback = Promise.resolve();
    let playbackEpoch=0, queuedAudio=null;
    const radio = agent?.harness?.runtime?.voiceRadio || new VoiceRadioManager(bot);
    bot.voiceRadio = radio;
    agent.cancelVoicePlayback=()=>{playbackEpoch++;radio.interruptAllSpeech('voice_playback_cancelled');};

    const engine = spawn(
        resolveVoicePython(),
        ['-u', path.join(ROOT_DIR, 'voice/voice_engine.py')],
        {
            env: {
                ...process.env,
                PYTHONIOENCODING: 'utf-8'
            },
            windowsHide: true
        }
    );

    function request(type, payload) {
        return new Promise((resolve, reject) => {
            if (!ready || closed) {
                reject(new Error('Voice engine unavailable'));
                return;
            }

            const id = ++nextId;

            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error('Voice request timeout'));
            }, 30000);

            pending.set(id, { resolve, reject, timer });

            engine.stdin.write(
                JSON.stringify({ id, type, ...payload }) + '\n'
            );
        });
    }

    createInterface({ input: engine.stdout }).on('line', line => {
        let msg;

        try {
            msg = JSON.parse(line);
        } catch {
            console.log('[Voice]', line);
            return;
        }

        if (msg.event === 'ready') {
            ready = true;
            console.log('[Voice] ENGINE READY');
            return;
        }

        const job = pending.get(msg.id);

        if (job) {
            clearTimeout(job.timer);
            pending.delete(msg.id);

            if (msg.event === 'error') {
                job.reject(new Error(msg.message));
            } else {
                job.resolve(msg);
            }
        } else if (msg.event === 'error') {
            console.error('[Voice]', msg.message);
        }
    });

    engine.stderr.on('data', data => {
        console.log('[Voice Python]', data.toString().trim());
    });

    engine.on('error', error => {
        ready = false;
        console.error('[Voice]', error.message);
    });

    engine.stdin.on('error', error => {
        console.error('[Voice stdin]', error.message);
    });

    engine.on('exit', () => {
        ready = false;

        for (const job of pending.values()) {
            clearTimeout(job.timer);
            job.reject(new Error('Voice engine stopped'));
        }

        pending.clear();
    });

    bot.on('voicechat_connect', () => {
        connected = true;
        console.log('[Voice] CONNECTED');
        void radio.ensureRadioChannel();
    });

    bot.on('voicechat_disconnect', () => {
        connected = false;
        queuedAudio = null;
        playbackEpoch++;
    });

    agent.voiceReply = function(text) {
        text = String(text || '').trim();

        if (!text || !ready || !connected || closed) {
            return Promise.resolve(false);
        }

        const epoch=playbackEpoch;
        playback = playback.catch(() => {}).then(async () => {
            if(epoch!==playbackEpoch)return true;
            speaking = true;agent._voiceSpeaking=true;

            try {
                const result = await request('tts', { text });
                let pcm = Buffer.from(result.audio, 'base64');

                const remainder = pcm.length % 1920;

                if (remainder) {
                    pcm = Buffer.concat([
                        pcm,
                        Buffer.alloc(1920 - remainder)
                    ]);
                }

                if(epoch!==playbackEpoch)return true;
                console.log('[Voice] SAY:', text);
                // Short PCM batches allow cancellation without modifying the voice transport.
                for(let offset=0;offset<pcm.length;offset+=1920*8){if(epoch!==playbackEpoch||closed)break;await bot.voicechat.sendPCM(pcm.subarray(offset,offset+1920*8));}
                return true;

            } catch (error) {
                console.error('[Voice TTS]', error.message);
                return false;

            } finally {
                speaking = false;agent._voiceSpeaking=false;
            }
        });

        return playback;
    };

    async function drainAudio(){
        if(processing||closed||!queuedAudio)return;
        const job=queuedAudio;queuedAudio=null;processing=true;agent._voiceProcessing=true;
        try{
            const result=await request('stt',{audio:job.audio.toString('base64')});
            const text=result.text?.trim();
            if(text&&!closed){
                console.log('[Voice] HEARD:',job.sender,text,result.seconds+'s');
                if (isOwnerUsername(job.sender)) {
                    const intent = agent.harness?.runtime?.intentEngine?.classify(job.sender, text);
                    if (intent && (intent.intent === 'stop' || intent.intent === 'compound_control')) {
                        agent.cancelVoicePlayback?.();
                        agent.harness?.runtime?.modelRouter?.cancelScope?.('plan', 'voice_stop');
                        agent.harness?.runtime?.executor?.cancel?.('voice_stop');
                        agent.harness?.runtime?.motionArbiter?.stopAll?.('voice_stop');
                    }
                }
                void voiceContext.run({agent,sender:job.sender},()=>agent.handleMessage(job.sender,text)).catch(e=>console.error('[Voice dispatch]',e.message));
            }
        }catch(e){console.error('[Voice STT]',e.message);}
        finally{processing=false;agent._voiceProcessing=false;if(queuedAudio&&!closed)void drainAudio();}
    }

    const handleVoicePacket = packet => {
        if (!ready || closed) return;
        if (!packet?.sender || packet.sender === bot.username) return;
        if (!allowed.has(packet.sender)) return;
        if (!packet.data?.length) return;
        if (!speakers.has(packet.sender) && speakers.size >= 16) return;

        let state = speakers.get(packet.sender);

        if (!state) {
            state = { frames: [], timer: null };
            speakers.set(packet.sender, state);
        }

        state.frames.push(Buffer.from(packet.data));
        clearTimeout(state.timer);

        const flush = () => {
            clearTimeout(state.timer);speakers.delete(packet.sender);
            const audio=Buffer.concat(state.frames);
            if(audio.length<24000||closed)return;
            // Retain one latest utterance if the recognizer is busy, including during speech playback.
            queuedAudio={audio,sender:packet.sender};void drainAudio();
        };

        if (state.frames.length >= 750) {
            void flush();
        } else {
            state.timer = setTimeout(flush, 650);
        }
    };

    bot.on('voicechat_player_sound', handleVoicePacket);
    bot.on('voicechat_group_sound', handleVoicePacket);

    const cleanupVoice = () => {
        if (closed) return;
        closed = true;
        queuedAudio = null;
        playbackEpoch++;
        connected = false;
        for (const state of speakers.values()) {
            clearTimeout(state.timer);
        }
        speakers.clear();
        for (const job of pending.values()) {
            clearTimeout(job.timer);
            job.reject(new Error('Voice engine closed'));
        }
        pending.clear();
        try {
            engine.kill('SIGTERM');
            const killTimer = setTimeout(() => {
                try { engine.kill('SIGKILL'); } catch { /* already exited */ }
            }, 1500);
            killTimer.unref?.();
        } catch {
            // Ignore already-dead child process
        }
    };

    bot.once('end', cleanupVoice);
    process.once('exit', cleanupVoice);
}
