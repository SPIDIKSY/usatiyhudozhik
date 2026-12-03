<div align="center">

**🇷🇺 Русский** | **[🇬🇧 English](README.en.md)**

# 🎨 Усатый Художник (`UsatyiHudojnik`)

**Автономный ИИ-напарник для Minecraft 26.3 с живым голосом, защитой построек, долгосрочным планированием и клиентским модом управления**  
Слышит и отвечает в голосовом чате, сам развивает базу, не ломает чужое и управляется кнопкой **`Home`** прямо из игры.

[![Minecraft](https://img.shields.io/badge/Minecraft-26.3%20Fabric-10b981?style=for-the-badge)](https://github.com/SPIDIKSY/usatiyhudozhik)
[![Java](https://img.shields.io/badge/Java-25%20LTS-f97316?style=for-the-badge&logo=openjdk&logoColor=white)](#установка-в-1-команду)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](#установка-в-1-команду)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776ab?style=for-the-badge&logo=python&logoColor=white)](#установка-в-1-команду)
[![LLM](https://img.shields.io/badge/LLM-Qwen3%20%2B%20Cloud-7c3aed?style=for-the-badge)](#двухуровневый-ии)

[![Telegram Chat](https://img.shields.io/badge/Telegram--чат-Вопросы%20и%20обновления-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/spididyanty)
[![Donate](https://img.shields.io/badge/Поддержать%20проект-daLink-8b5cf6?style=for-the-badge&logo=heart&logoColor=white)](https://dalink.to/spidiksy)
[![Antigravity RU](https://img.shields.io/badge/Второй%20проект-Antigravity%20RU-6366f1?style=for-the-badge)](https://github.com/SPIDIKSY/antigravity-ru)

</div>

---

> [!TIP]
> **Есть идеи, нашли баг или хотите пообщаться?**  
> Заходите в Telegram-чат **[t.me/spididyanty](https://t.me/spididyanty)**! Поддержать разработку можно через **[daLink](https://dalink.to/spidiksy)**.

---

## Установка в 1 команду

Установщик работает на **Windows, Linux и macOS**. Сам проверит и при необходимости поставит **Java 25 JDK** (обязательно для клиентского мода Minecraft 26.3), **Node.js 22+**, **Python 3**, зависимости, скачает голосовой пакет, соберёт `.jar` мода и настроит модели в **Ollama**.

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/SPIDIKSY/usatiyhudozhik/main/install.ps1 | iex
```

### Linux / macOS (Bash)

```bash
curl -fsSL https://raw.githubusercontent.com/SPIDIKSY/usatiyhudozhik/main/install.sh | bash
```

<details>
<summary><b>Установка вручную с флагами (если репозиторий уже скачан или нужно сразу закинуть мод в лаунчер)</b></summary>
<br>

```bash
git clone https://github.com/SPIDIKSY/usatiyhudozhik.git
cd usatiyhudozhik
```

**Windows (сразу скопирует `.jar` мода в ваш профиль Modrinth / Prism / Minecraft):**
```powershell
.\install.ps1 -ModsDir "C:\Users\<ИМЯ>\AppData\Roaming\ModrinthApp\profiles\<ПРОФИЛЬ>\mods"
```

**Linux / macOS:**
```bash
bash install.sh --mods-dir ~/.local/share/ModrinthApp/profiles/<ПРОФИЛЬ>/mods
```

Дополнительные флаги `node scripts/install.mjs`:
- `--mods-dir <путь>` — сразу скопировать собранный `hudojnik-control-1.0.0.jar` в папку `mods`;
- `--skip-voice` — пропустить установку Python `.venv` и голосовой модели;
- `--skip-mod` — пропустить сборку Fabric-мода;
- `--skip-ollama` — пропустить скачивание моделей Ollama;
- `--force-npm` — принудительно переустановить `node_modules`.

</details>

---

## Что умеет Усатый Художник

| Возможность | Как работает |
|---|---|
| **Живой голос и слух** | Слышит через Simple Voice Chat, распознаёт речь на GPU (`Faster Whisper Turbo`) и говорит живым офлайн-голосом `Piper TTS` (`ru_RU-denis-medium`, с резервом на Silero). Останавливается на полуслове по команде «Стоп!». |
| **Клиентская панель (`Home`)** | Отдельный Fabric-мод на клиенте `SPIDIDY` без модов на сервере и без выдачи OP боту. Цветной верхний HUD и кнопки управления в один клик. |
| **Двухуровневый ИИ** | Быстрый диалог — через облачный каскад или `hudojnik-instruct` (`qwen3:4b-instruct`), долгое планирование базы — локальная `qwen3-coder:30b` на 2–4 шага вперёд. |
| **Память и учёт построек** | База `SQLite + FTS5 + EmbeddingGemma` помнит события, постройки (`AssetRegistry`) и прогресс добычи даже после поломки кирки. |
| **Защита территории и VeinMiner** | Домашняя зона (`homeZone`) задаёт место для стройки; чужие постройки защищены, а серверный VeinMiner отключается штатным handshake-пакетом `veinminer:join`. |
| **Рефлексы без задержек** | Мгновенно отбегает от шипящего крипера (по зрению и 26.3-звуку даже сквозь стену), выбирается из лавы/воды и не бьёт камень рукой. |

---

## Быстрый запуск

1. **Сервер:** укажи `host` и `port` в [mindcraft-ce/settings.js](mindcraft-ce/settings.js).
2. **Ключи ИИ (по желанию):** установщик создаст [mindcraft-ce/keys.json](mindcraft-ce/keys.example.json) из шаблона — при желании впиши туда ключи (`Tooken` / `OpenRouter` / `Gemini`), либо запускай полностью офлайн (`HUDOJNIK_CLOUD=0`).
3. **Клиентский мод:** скопируй `hudojnik-client-mod/build/libs/hudojnik-control-1.0.0.jar` в папку `mods` клиента Fabric 26.3.
4. **Старт бота:**

```powershell
cd mindcraft-ce
$env:HUDOJNIK_ACTIONBAR='1'
$env:HUDOJNIK_CLOUD='1'          # '0' для полностью локального режима
$env:HUDOJNIK_EMBED_MEMORY='1'
$env:HUDOJNIK_RUNTIME_METRICS='1'
node main.js
```

```bash
cd mindcraft-ce
HUDOJNIK_ACTIONBAR=1 HUDOJNIK_CLOUD=1 HUDOJNIK_EMBED_MEMORY=1 HUDOJNIK_RUNTIME_METRICS=1 node main.js
```

---

## Управление в игре (`Home`)

Нажми **`Home`** в Minecraft (клавишу можно сменить в настройках управления):

| Кнопка / элемент | Действие |
|---|---|
| **Статус, HP, голод, база** | Показывает состояние и цвет (`red` опасность, `yellow` думает/слушает, `green` работает, `aqua` ждёт, `gray` пауза) |
| **Стоп / Ко мне / Иди за мной** | Немедленная остановка, подход к игроку или сопровождение |
| **Телепорт сюда** | Выполняет `/tp UsatyiHudojnik @s` со стороны клиента владельца |
| **Вкл. / Пауза автономки** | Запускает или приостанавливает самостоятельное развитие базы |
| **База здесь (33x33) / Отвязать базу** | Назначает новую домашнюю зону вокруг `SPIDIDY` или снимает старую привязку |
| **Строка приказа** | Свободный текст на русском (автофокус сразу при открытии окна) |

---

## Архитектура и структура

```text
[Клиент SPIDIDY (Fabric 26.3 + Java 25)]
  ├─ hudojnik-client-mod (клавиша Home, цветной HUD)
  │     └─ HTTP GET/POST http://127.0.0.1:8080/api/hudojnik/{status,action}
  │           ▲
  └─ Simple Voice Chat <──► VoiceTest/ ──► mindcraft-ce/src/voice/bridge.js
                                                  │ JSON-RPC (48 kHz PCM)
                                                  ▼
                                            voice/voice_engine.py
                                            (Whisper Turbo + Piper / Silero)

[Ядро mindcraft-ce (Node.js ESM + @wp2508/mineflayer 26.3)]
  ├─ main.js + src/mindcraft/mindserver.js (HTTP API :8080 + агенты)
  └─ src/agent/harness/
       ├─ controller.js + scenarios.js + policy.js (база, крафт, qwen3-coder:30b)
       ├─ runtime-hub.js + veinminer-guard.js + territory.js (сборка + запрет VeinMiner)
       ├─ reflex-engine.js + motion-arbiter.js + navigation.js (безопасность без LLM)
       ├─ cloud-bridge.js + llm-runtime.js + model-router.js (маршрутизация ИИ)
       └─ memory-engine.js + asset-registry.js + status.js (SQLite + actionbar)
```

| Папка / файл | Назначение |
|---|---|
| [`mindcraft-ce/`](mindcraft-ce/) | Ядро бота, контур **Harness 3.0** и HTTP API управления |
| [`hudojnik-client-mod/`](hudojnik-client-mod/) | Клиентский Fabric-мод 26.3 (`Home`-панель и HUD) |
| [`voice/`](voice/) | Голосовой движок Python (`Faster Whisper Turbo` + `Piper TTS` + `Silero TTS`) |
| [`VoiceTest/`](VoiceTest/) | Клиентский мост Simple Voice Chat для Mineflayer |
| [`scripts/install.mjs`](scripts/install.mjs) | Единый установщик для Windows, Linux и macOS |

---

## Проверки и документация

```bash
cd mindcraft-ce
npx eslint src/agent/harness/*.js src/agent/harness/*.mjs src/voice/radio.js src/voice/bridge.js tests/harness_matrix.test.js
node --test src/agent/harness/*.test.mjs tests/harness_matrix.test.js
```

Подробная техническая документация: [mindcraft-ce/AGENTS.md](mindcraft-ce/AGENTS.md) · [Архитектура Harness 3.0](mindcraft-ce/docs/harness/architecture.md)

---

<div align="center">

### ❤️ Поддержать проект

Если Усатый Художник оказался полезен — поставь ⭐ репозиторию или поддержи автора!

[![Telegram Chat](https://img.shields.io/badge/Telegram--чат-t.me%2Fspididyanty-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/spididyanty)
[![Donate](https://img.shields.io/badge/Поддержать%20на-daLink-8b5cf6?style=for-the-badge&logo=heart&logoColor=white)](https://dalink.to/spidiksy)

</div>
