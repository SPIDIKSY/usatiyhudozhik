import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = new Set(process.argv.slice(2));
const SKIP_VOICE = ARGS.has('--skip-voice');
const SKIP_MOD = ARGS.has('--skip-mod');
const SKIP_OLLAMA = ARGS.has('--skip-ollama');
const FORCE_NPM = ARGS.has('--force-npm');

const PIPER_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/ru/ru_RU/denis/medium';
const PIPER_FILES = ['ru_RU-denis-medium.onnx', 'ru_RU-denis-medium.onnx.json'];

function getFlagValue(flag) {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 ? process.argv[idx + 1] || null : null;
}

function runCmd(cmd, args, cwd = ROOT) {
    const useShell = process.platform === 'win32' && /\.(bat|cmd)$/i.test(cmd);
    const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: useShell });
    if (res.error) throw res.error;
    if (res.status !== 0) {
        throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
    }
}

function captureCmd(cmd, args) {
    const res = spawnSync(cmd, args, { encoding: 'utf8' });
    return { ok: res.status === 0, stdout: `${res.stdout || ''}\n${res.stderr || ''}`.trim() };
}

function checkJava25() {
    const out = captureCmd('java', ['-version']);
    const match = /version "(\d+)/.exec(out.stdout);
    const major = match ? Number(match[1]) : 0;
    if (!out.ok || major < 25) {
        throw new Error(`Требуется Java 25+ для сборки клиентского мода (найдено: ${major || 'нет'}).`);
    }
    console.log(`[OK] Java ${major}`);
}

function installNodeDeps(dirName) {
    const dir = path.join(ROOT, dirName);
    const nm = path.join(dir, 'node_modules');
    if (fs.existsSync(nm) && !FORCE_NPM) {
        console.log(`[SKIP] ${dirName}/node_modules уже установлен (--force-npm для переустановки)`);
        return;
    }
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const hasLock = fs.existsSync(path.join(dir, 'package-lock.json'));
    console.log(`[STEP] Установка Node-зависимостей в ${dirName}...`);
    runCmd(npmCmd, [hasLock ? 'ci' : 'install'], dir);
}

async function ensurePiperModel() {
    const modelsDir = path.join(ROOT, 'voice', 'models');
    fs.mkdirSync(modelsDir, { recursive: true });
    for (const file of PIPER_FILES) {
        const dest = path.join(modelsDir, file);
        if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) continue;
        console.log(`[STEP] Скачивание голосовой модели ${file}...`);
        const res = await fetch(`${PIPER_BASE}/${file}?download=true`);
        if (!res.ok) {
            console.warn(`[WARN] Не удалось скачать ${file}: HTTP ${res.status} (останется Silero fallback)`);
            continue;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(dest, buf);
    }
}

function findPythonCommand() {
    const candidates = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'];
    for (const cmd of candidates) {
        const args = cmd === 'py' ? ['-3', '--version'] : ['--version'];
        if (captureCmd(cmd, args).ok) return cmd;
    }
    return null;
}

async function setupVoice() {
    if (SKIP_VOICE) return console.log('[SKIP] Голосовой движок (--skip-voice)');
    const pyCmd = findPythonCommand();
    if (!pyCmd) {
        console.warn('[WARN] Python 3.10+ не найден — голосовой движок пропущен.');
        return;
    }
    const voiceDir = path.join(ROOT, 'voice');
    const venvDir = path.join(voiceDir, '.venv');
    if (!fs.existsSync(venvDir)) {
        console.log('[STEP] Создание Python .venv для voice...');
        const venvArgs = pyCmd === 'py' ? ['-3', '-m', 'venv', venvDir] : ['-m', 'venv', venvDir];
        runCmd(pyCmd, venvArgs, voiceDir);
    }
    const venvPy = process.platform === 'win32'
        ? path.join(venvDir, 'Scripts', 'python.exe')
        : path.join(venvDir, 'bin', 'python');
    const check = captureCmd(venvPy, ['-c', 'import faster_whisper, piper, torchaudio']);
    if (!check.ok) {
        console.log('[STEP] Установка Python-зависимостей voice/requirements.txt...');
        runCmd(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pip'], voiceDir);
        runCmd(venvPy, ['-m', 'pip', 'install', '-r', 'requirements.txt'], voiceDir);
    } else {
        console.log('[OK] Python-окружение voice/.venv готово');
    }
    await ensurePiperModel();
}

function buildClientMod() {
    if (SKIP_MOD) return console.log('[SKIP] Сборка Fabric-мода (--skip-mod)');
    checkJava25();
    const modDir = path.join(ROOT, 'hudojnik-client-mod');
    const wrapper = process.platform === 'win32' ? path.join(modDir, 'gradlew.bat') : path.join(modDir, 'gradlew');
    if (process.platform !== 'win32') {
        try { fs.chmodSync(wrapper, 0o755); } catch { /* ignore */ }
    }
    console.log('[STEP] Сборка клиентского мода Fabric 26.3...');
    runCmd(wrapper, ['build', '--no-daemon'], modDir);
    const builtJar = path.join(modDir, 'build', 'libs', 'hudojnik-control-1.0.0.jar');
    const customModsDir = getFlagValue('--mods-dir');
    if (customModsDir && fs.existsSync(builtJar)) {
        fs.mkdirSync(customModsDir, { recursive: true });
        fs.copyFileSync(builtJar, path.join(customModsDir, 'hudojnik-control-1.0.0.jar'));
        console.log(`[OK] Мод скопирован в ${customModsDir}`);
    } else if (fs.existsSync(builtJar)) {
        console.log(`[OK] Готовый мод: ${builtJar}`);
    }
}

function setupKeysTemplate() {
    const keysPath = path.join(ROOT, 'mindcraft-ce', 'keys.json');
    const examplePath = path.join(ROOT, 'mindcraft-ce', 'keys.example.json');
    if (!fs.existsSync(keysPath) && fs.existsSync(examplePath)) {
        fs.copyFileSync(examplePath, keysPath);
        console.log('[OK] Создан шаблон mindcraft-ce/keys.json (впиши туда ключи при необходимости)');
    }
}

function setupOllama() {
    if (SKIP_OLLAMA) return console.log('[SKIP] Настройка Ollama (--skip-ollama)');
    const check = captureCmd('ollama', ['list']);
    if (!check.ok) {
        console.warn('[WARN] Ollama не запущена или не установлена — модели можно подтянуть позже: ollama pull qwen3:4b-instruct && ollama pull qwen3-coder:30b && ollama pull embeddinggemma');
        return;
    }
    const existing = check.stdout;
    const ensurePull = (model) => {
        if (existing.includes(model.split(':')[0]) && existing.includes(model)) {
            console.log(`[OK] Ollama модель ${model} уже есть`);
            return;
        }
        console.log(`[STEP] Скачивание Ollama модели ${model}...`);
        execFileSync('ollama', ['pull', model], { stdio: 'inherit' });
    };
    ensurePull('qwen3:4b-instruct');
    ensurePull('embeddinggemma');
    ensurePull('qwen3-coder:30b');
    if (!existing.includes('hudojnik-instruct')) {
        console.log('[STEP] Создание профиля Ollama hudojnik-instruct...');
        runCmd('ollama', ['create', 'hudojnik-instruct', '-f', 'mindcraft-ce/Modelfile.hudojnik'], ROOT);
    } else {
        console.log('[OK] Модель hudojnik-instruct уже создана');
    }
}

async function main() {
    console.log('=== Установка проекта «Усатый Художник» ===');
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    if (nodeMajor < 22) throw new Error(`Требуется Node.js 22+ (сейчас ${process.versions.node})`);
    console.log(`[OK] Node.js ${process.versions.node}`);

    installNodeDeps('mindcraft-ce');
    installNodeDeps('VoiceTest');
    setupKeysTemplate();
    await setupVoice();
    buildClientMod();
    setupOllama();

    console.log('\nГотово! Запуск бота: cd mindcraft-ce && node main.js');
}

main().catch((err) => {
    console.error('[ERROR]', err?.message || err);
    process.exit(1);
});
