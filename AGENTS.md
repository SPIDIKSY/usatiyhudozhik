# Усатый Художник — Workspace Rules

Основной проект бота расположен в [mindcraft-ce/](mindcraft-ce/).
Перед любой работой в репозитории обязательно прочитай [mindcraft-ce/AGENTS.md](mindcraft-ce/AGENTS.md) и документацию [mindcraft-ce/docs/harness/architecture.md](mindcraft-ce/docs/harness/architecture.md).

## Компоненты проекта и связи
- `mindcraft-ce/` — ядро бота (Node.js + `@wp2508/mineflayer` для MC 26.3), когнитивный контур Harness 3.0 (`src/agent/harness/`), HTTP-API управления (`/api/hudojnik/*`) на `127.0.0.1:8080`.
- `hudojnik-client-mod/` — клиентский Fabric-мод для Minecraft 26.3 (Java 25 + Gradle, хоткей **`Home`**, панель управления и цветной HUD через `http://127.0.0.1:8080/api/hudojnik/*`). Работает только на клиенте `SPIDIDY`.
- `voice/` — голосовой движок Python: STT `Faster Whisper Turbo` (CUDA) + основной офлайн-TTS `PiperVoice` (`ru_RU-denis-medium`, 48 кГц через `torchaudio`) с fallback на `Silero TTS v4_ru` (`eugene`).
- `VoiceTest/` — клиентский мост Simple Voice Chat (`@wp2508`/SVC пакеты, подключается из `mindcraft-ce/src/voice/bridge.js`).
