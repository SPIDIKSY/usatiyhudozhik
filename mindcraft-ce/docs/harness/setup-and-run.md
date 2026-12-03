# Запуск и окружение

## Компоненты стека
1. **Ollama**: локально `http://127.0.0.1:11434`:
   - `hudojnik-instruct` (`qwen3:4b-instruct`, 8192 ctx) — быстрый локальный чат;
   - `qwen3-coder:30b` (18 GB, MoE) — долгое планирование базы (40.5 с холодный старт, ~9.2 с тёплый отклик на RTX 5070 + 32 GB RAM);
   - `embeddinggemma` — векторные эмбеддинги SQLite-памяти.
2. **Облачный каскад (`keys.json`)**: при `HUDOJNIK_CLOUD=1` быстрые реплики идут через `CloudModelBridge` (Tooken Club `deepseek-v4.1-flash-1017` -> OpenRouter `:free` -> пул ключей Gemini -> локальная Ollama). Файл `keys.json` в `.gitignore`.
3. **Голосовой движок**: `C:\MinecraftAI\voice\.venv\Scripts\python.exe C:\MinecraftAI\voice\voice_engine.py`:
   - STT: `Faster Whisper Turbo` (CUDA, `int8_float16`, словарь Minecraft-терминов);
   - TTS: офлайн `PiperVoice` (`voice/models/ru_RU-denis-medium.onnx`, ресемплинг в 48 кГц через `torchaudio`) + автоматический fallback на `Silero TTS v4_ru` (`eugene`).
4. **Simple Voice Chat**: `C:\MinecraftAI\VoiceTest\package\lib\index.js` + радиоканал `src/voice/radio.js`.
5. **Клиентский мод (`hudojnik-client-mod`)**: Fabric 26.3 мод (только у `SPIDIDY`), открывается клавишей **`Home`**, общается с `http://127.0.0.1:8080/api/hudojnik/*`.

## Переменные окружения
- `HUDOJNIK_ACTIONBAR=1` — включить публикацию цветного русского HUD в actionbar игрока `SPIDIDY`.
- `HUDOJNIK_CLOUD=1` — включить облачный каскад `CloudModelBridge` для быстрых реплик (`0` — строго локально).
- `HUDOJNIK_PLANNER_MODEL=qwen3-coder:30b` — модель стратега долгого планирования (`HUDOJNIK_LOCAL_PLANNER=0` отключает LLM-выбор задач острова).
- `HUDOJNIK_EMBED_MEMORY=1` — включить векторный поиск `embeddinggemma` (при `0` работает быстрый FTS5 без запросов к Ollama).
- `HUDOJNIK_RUNTIME_METRICS=1` — логировать задержки prefill/eval LLM в JSONL-события.
- `HUDOJNIK_VOICE=0` — отключить запуск голосового движка (для автономных/CI прогонов).
- `HUDOJNIK_ALLOW_VEINMINER=1` — разрешить серверный VeinMiner (по умолчанию отключён через `veinminer:join`).
- `HUDOJNIK_VOICE_GROUP` / `HUDOJNIK_VOICE_GROUP_PASSWORD` — имя и пароль группы Simple Voice Chat для радиоканала.

## Примечание про VeinMiner на сервере (Miraculixx `veinminer-fabric`)
- На серверах с `veinminer-fabric` игроки без клиентского аддона получают авто-активацию VeinMiner.
- При подключении бот штатно отправляет `custom_payload` `veinminer:join` (`"2.14.0"`) через `veinminer-guard.js` (без прав OP) и сбрасывает `sneak` перед `bot.dig()`, поэтому VeinMiner для него выключен.

## Команды сервиса и диагностики
- Собрать диагностический архив (без секретов): `node scripts/collect-diagnostics.mjs`
- Замер KV-кеша Ollama на GPU: `node scripts/benchmark-ollama-cache.mjs`
