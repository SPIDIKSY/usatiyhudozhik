<div align="center">

# 🎨 Усатый Художник (`UsatyiHudojnik`)

**Автономный ИИ-напарник для Minecraft 26.3 с живым голосом, защитой построек, долгосрочным планированием и клиентской панелью управления в игре.**

[![Minecraft](https://img.shields.io/badge/Minecraft-26.3%20Fabric-4caf50?style=flat-square)](#)
[![Java](https://img.shields.io/badge/Java-25%20LTS-orange?style=flat-square)](#установка-одной-командой)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square)](#установка-одной-командой)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776ab?style=flat-square)](#установка-одной-командой)
[![Ollama](https://img.shields.io/badge/LLM-Qwen3%20%2B%20Cloud-7c3aed?style=flat-square)](#двухуровневый-ии)

</div>

---

## Что это такое

**Усатый Художник** — это бот-напарник для сервера Minecraft **26.3**, который играет как живой друг:

- **Слышит и говорит голосом** через Simple Voice Chat: распознаёт речь на видеокарте (**Faster Whisper Turbo**) и отвечает живым офлайн-голосом (**Piper TTS**, модель `ru_RU-denis-medium`, с резервом на Silero).
- **Управляется прямо из игры** через клиентский Fabric-мод на клавишу **`Home`** — серверный мод не нужен, права OP боту выдавать не требуется.
- **Сам выживает и развивает базу**: рубит дерево, добывает камень/уголь/железо, рыбачит, ставит верстак, печь, сундук и факелы, строит укрытие, сажает саженцы и защищается от мобов.
- **Не ломает чужое и не читерит**: строит и обустраивается в домашней зоне (`homeZone`), оберегает постройки через SQLite-реестр и штатно отключает серверный VeinMiner (`veinminer:join`), чтобы копать по одному блоку.

---

## Установка одной командой

Скрипт сам проверит и при необходимости установит **Java 25 JDK** (для сборки клиентского мода Minecraft 26.3), **Node.js 22+**, **Python 3**, зависимости, скачает голосовой пакет, соберёт `.jar` мода и подготовит модели в **Ollama**.

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/SPIDIKSY/usatiyhudozhik/main/install.ps1 | iex
```

### Linux / macOS (Bash)

```bash
curl -fsSL https://raw.githubusercontent.com/SPIDIKSY/usatiyhudozhik/main/install.sh | bash
```

<details>
<summary>Если репозиторий уже скачан или нужны флаги установки (нажми, чтобы раскрыть)</summary>

```powershell
# Клонировать вручную и установить
git clone https://github.com/SPIDIKSY/usatiyhudozhik.git
cd usatiyhudozhik

# Windows (сразу скопирует собранный мод в папку mods лаунчера)
.\install.ps1 -ModsDir "C:\Users\<ИМЯ>\AppData\Roaming\ModrinthApp\profiles\<ПРОФИЛЬ>\mods"

# Linux / macOS (можно выборочно пропускать этапы)
bash install.sh --mods-dir ~/.local/share/ModrinthApp/profiles/<ПРОФИЛЬ>/mods
node scripts/install.mjs --skip-voice --skip-ollama
```

Доступные флаги для `scripts/install.mjs`:
- `--mods-dir <путь>` — сразу скопировать `hudojnik-control-1.0.0.jar` в папку `mods` клиента Fabric 26.3;
- `--skip-voice` — пропустить Python `.venv` и загрузку голосовой модели Piper;
- `--skip-mod` — пропустить Gradle-сборку клиентского мода;
- `--skip-ollama` — пропустить загрузку моделей Ollama;
- `--force-npm` — принудительно переустановить `node_modules`.

</details>

---

## Быстрый старт

1. **Сервер в настройках бота:** проверь `host` и `port` в [mindcraft-ce/settings.js](mindcraft-ce/settings.js).
2. **Ключи ИИ (необязательно):** если хочешь быстрые ответы через облако (`Tooken` / `OpenRouter` / `Gemini`), заполни [mindcraft-ce/keys.json](mindcraft-ce/keys.example.json) (установщик создаёт `keys.json` из шаблона; файл в `.gitignore`). Без ключей бот работает полностью локально через Ollama.
3. **Клиентский мод:** положи собранный `hudojnik-client-mod/build/libs/hudojnik-control-1.0.0.jar` в папку `mods` твоего клиента Fabric 26.3 (`SPIDIDY`).
4. **Запуск бота:**

```powershell
cd mindcraft-ce
$env:HUDOJNIK_ACTIONBAR='1'
$env:HUDOJNIK_CLOUD='1'          # поставь '0' для полностью офлайн-режима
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

После запуска клиента Minecraft с модом в верхнем левом углу появится цветная плашка статуса Усатого. Нажми **`Home`**, чтобы открыть панель:

| Элемент | Что делает |
|---|---|
| **Статус, HP, голод, база** | Живые данные с бота (`red` опасность, `yellow` думает/слушает, `green` работает, `aqua` ждёт, `gray` пауза) |
| **Стоп / Ко мне / Иди за мной** | Мгновенно останавливает бота, подзывает или включает сопровождение |
| **Телепорт сюда** | Отправляет `/tp UsatyiHudojnik @s` прямо от клиента владельца |
| **Вкл. / Пауза автономки** | Запускает или ставит на паузу самостоятельное развитие базы |
| **База здесь (33x33) / Отвязать базу** | Переносит домашнюю зону под ноги `SPIDIDY` или снимает старую привязку |
| **Строка приказа + Отправить** | Любая команда обычным русским текстом (автофокус сразу при открытии) |

Голосом и в чате команды работают без `!`: `стой`, `подойди ко мне`, `иди за мной`, `выживай самостоятельно`, `отвяжи остров`, `перенеси базу сюда`, `что в инвентаре?`, `сделай каменную кирку`.

---

## Двухуровневый ИИ

| Контур | Модель | Зачем |
|---|---|---|
| **Мгновенный код (0 мс)** | `IntentEngine`, `ReflexEngine`, `MotionArbiter` | Стоп, составные команды (`"Стой, подойди"`), криперы по звуку/зрению, выход из лавы и воды, защита от добычи рукой и срабатывания VeinMiner |
| **Быстрый диалог и команды** | `CloudModelBridge` (`Tooken` / `OpenRouter` / `Gemini`) -> `ollama/hudojnik-instruct` | Короткие живые ответы в голосовой чат и разбор поручений без задержек |
| **Долгое планирование базы** | `ollama/qwen3-coder:30b` (`OllamaRuntime.plan()`) | Раз в ~1.5 минуты строит цепочку из 2–4 шагов развития вперёд с учётом времени суток, инвентаря и прогресса дома |
| **Память (SQLite + FTS5)** | `ollama/embeddinggemma` | Гибридный поиск воспоминаний и реестр построек в `cognition.sqlite` |

---

## Структура проекта и связи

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

| Папка | Назначение |
|---|---|
| [`mindcraft-ce/`](mindcraft-ce/) | Ядро бота, когнитивный контур **Harness 3.0**, локальный HTTP API управления |
| [`hudojnik-client-mod/`](hudojnik-client-mod/) | Клиентский Fabric-мод 26.3 (`Home`-панель и верхний HUD) |
| [`voice/`](voice/) | Голосовой движок Python (`Faster Whisper Turbo` + `Piper TTS` + `Silero TTS`) |
| [`VoiceTest/`](VoiceTest/) | Клиентский мост Simple Voice Chat для Mineflayer |
| [`scripts/install.mjs`](scripts/install.mjs) | Кроссплатформенный установщик (Windows / Linux / macOS) |

---

## Проверки и тесты

```powershell
cd mindcraft-ce
npx eslint src/agent/harness/*.js src/agent/harness/*.mjs src/voice/radio.js src/voice/bridge.js tests/harness_matrix.test.js
node --test src/agent/harness/*.test.mjs tests/harness_matrix.test.js
```

Подробная техническая документация: [mindcraft-ce/AGENTS.md](mindcraft-ce/AGENTS.md) и [mindcraft-ce/docs/harness/architecture.md](mindcraft-ce/docs/harness/architecture.md).
