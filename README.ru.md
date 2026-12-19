<img src="worker/public/icons/icon.svg" width="64" height="64" alt="">

# T3 Swipe

[English](README.md) | Русский

Мобильная лента [T3 Code](https://t3.codes) для просмотра результатов, ответов на вопросы и завершения тредов. Листайте карточки вверх и вниз. Кнопки под карточкой слева направо выполняют следующие действия.

| Кнопка | Действие |
| --- | --- |
| Крестик | Пропустить, как при свайпе влево |
| Часы | Отложить до конца ленты в этой вкладке без изменения T3 |
| Карандаш | Написать комментарий или выбрать заготовку, например «Продолжай» |
| Галочка | Отметить готовый тред как завершённый в T3 (Settle), как при свайпе вправо |

Settle не отправляет сообщение, не запускает новый ход и не сливает PR. Для вопроса или ошибки вместо завершения открывается форма ответа. «Стоп» отправляет текстовое сообщение.

Клавиши `↑` и `↓` переключают карточки, `→` завершает тред или открывает ответ, `←` пропускает, `C` открывает комментарий, `R` обновляет ленту.

<a href="docs/feed.png"><img src="docs/feed.png" width="320" alt="Лента T3 Swipe на телефоне"></a>

## Язык интерфейса

Интерфейс поддерживает русский и английский языки. Выберите **Настройки → Язык** (**English** или **Русский**); при первом открытии язык определяется по настройкам браузера, а выбор сохраняется локально на устройстве. Содержимое от агентов (заголовки, сводки и вопросы) остаётся на исходном языке.

## Как это устроено

```text
T3 Code → SQLite v2 (read only) → Node bridge → HTTPS → Worker → D1 + R2
T3 Code ← thread.settle / t3 thread send ← bridge ← D1 ← Worker ← PWA
```

- Один экземпляр рассчитан на одного владельца и один бридж. Все запросы с компьютера с T3 идут наружу; открывать входящий порт не нужно.
- Cloudflare Worker хранит карточки, решения и комментарии в D1, обложки — в закрытом бакете R2. Лента показывает 150 последних событий. Старые записи автоматически не удаляются.
- Бридж по умолчанию опрашивает проекционную базу T3 каждые 15 секунд и берёт последний ход для каждого изменившегося треда. Промежуточные состояния между опросами могут пропускаться. Первый запуск захватывает последние 30 минут и открытые одиночные вопросы. Архивные и удалённые треды и проекты, подагенты, запросы подтверждения команд и неоднозначные или многовопросные группы исключаются.
- Статусы карточек: `turn_completed`, `pending_question`, `error` и `pr_ready` (открытый PR без пометки draft с прошедшими проверками по снимку T3).
- Карточка содержит заголовок, проект, ветку, время, ссылку и до 700 символов последнего ответа или вопроса. Ограждённые блоки кода удаляются, известные форматы секретов маскируются, но это не гарантирует удаления всех чувствительных данных. Выбирайте `PROJECTS` с учётом того, что их текст уходит в Cloudflare.

## Быстрый старт

Требования: Node.js `>=24.14` (с `node:sqlite`), npm, запущенный T3 Code с базой SQLite v2 и CLI, где `t3 thread send --help` поддерживает передачу сообщения из stdin через `-`, а также аккаунт Cloudflare с включёнными Workers, D1 и R2.

### 1. Создайте ресурсы

Выполните команды в корне репозитория. Имена ресурсов можно заменить на свободные в своём аккаунте.

```sh
umask 077
npm ci
cp wrangler.toml.example wrangler.local.toml
cp .env.example .env
chmod 600 wrangler.local.toml .env
npx wrangler login
npx wrangler d1 create t3-swipe
npx wrangler r2 bucket create t3-swipe
```

Впишите выданный `database_id` в `wrangler.local.toml` и проверьте `name`, `database_name` и `bucket_name`. Оставьте привязки `DB`, `MEDIA`, `ASSETS` и `run_worker_first = true`. Безопасные значения по умолчанию в `wrangler.toml.example` оставляют `preview_urls = false` и `AUTH_MODE = "access"`.

### 2. Выберите способ входа

**Cloudflare Access (по умолчанию).** В Zero Trust → Access → Applications создайте три Self-hosted приложения на домене Worker (например, `<worker>.<subdomain>.workers.dev`). Указывайте пути без завершающего слеша.

| Путь | Решение | Условие |
| --- | --- | --- |
| Весь хост | Allow | Emails с единственным адресом владельца |
| `/api/bridge` и дочерние пути | Bypass | Everyone |
| `/health` | Bypass | Everyone |

Оставьте `AUTH_MODE = "access"` в `[vars]`. Заполните `ACCESS_TEAM_DOMAIN` (домен команды без схемы и пути), `ACCESS_AUD` (Application Audience основного приложения) и `OWNER_EMAIL`. Worker проверяет подпись RS256 по JWKS, издателя, аудиторию, срок действия и email. Эндпоинты бриджа всегда требуют свой bearer-токен. Подробнее см. [документацию Cloudflare Access по проверке JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

**Вход по коду (`passcode`).** Без Access задайте `AUTH_MODE = "passcode"`. Оболочка PWA станет публичной; все маршруты `/api/*` и изображения потребуют отдельный `PASSCODE` длиной не менее 16 случайных символов, отличный от `BRIDGE_TOKEN`. Код хранится только в `sessionStorage` вкладки. На публичном домене настройте ограничение частоты запросов в Cloudflare.

### 3. Опубликуйте Worker и задайте секреты

```sh
npm run migrate
npm run deploy
```

Укажите полученный HTTPS-адрес в `WORKER_URL` файла `.env`. Команды ниже генерируют случайный `BRIDGE_TOKEN` (если поле пустое) и передают его через stdin, не сохраняя секрет в Git и истории оболочки:

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
const env = readFileSync('.env', 'utf8')
writeFileSync('.env', env.replace(/^BRIDGE_TOKEN=$/m, 'BRIDGE_TOKEN=' + randomBytes(32).toString('hex')))
JS
sed -n 's/^BRIDGE_TOKEN=//p' .env | npx wrangler secret put BRIDGE_TOKEN -c wrangler.local.toml
```

Только для режима `passcode` выполните `npx wrangler secret put PASSCODE -c wrangler.local.toml` и введите код из менеджера паролей. Проверьте доступность: `curl -i "$WORKER_URL/health"` (ожидается HTTP `200`).

### 4. Настройте и проверьте бридж

Заполните `.env`. Для фоновой службы укажите в `T3_BIN` абсолютный путь из `command -v t3`.

| Переменная | Действие |
| --- | --- |
| `PROJECTS` | Точные названия проектов через запятую. Пустое значение блокирует запуск. `*` включает все проекты |
| `DRY_RUN` | Только `false` включает отправку и Settle. По умолчанию `true` загружает карточки и подтверждает команды в тестовом режиме |
| `T3_HOME` | Каталог с `userdata/statev2.sqlite` и `userdata/environment-id` (по умолчанию `~/.t3`). Если задан, передаётся CLI через `--base-dir` |
| `T3_LINK_PREFIX` | Необязательный HTTPS-префикс до ID треда, включая завершающий слеш. По умолчанию используются ссылки `t3-thread://v2/<environment>/` |
| `T3_BIN` | Имя или абсолютный путь к бинарнику T3 CLI (по умолчанию `t3`) |
| `SKIP_TEXT` | Сообщение при свайпе влево. Пустое значение (по умолчанию) скрывает карточку локально без отправки |
| `POLL_SECONDS` | Интервал опроса в секундах (по умолчанию `15`, минимум `5`) |
| `BACKFILL_MINUTES` | Глубина первого импорта в минутах (по умолчанию `30`, `>= 0`) |
| `STATE_DIR` | Каталог журнала и курсора (по умолчанию `~/.config/t3-swipe`) |

```sh
npm run check
npm run bridge -- --once
npm run bridge
```

`npm run check` работает только на чтение. `--once` выполняет один цикл синхронизации. `npm run bridge` работает до `Ctrl+C`. Перед запуском службы остановите ручной процесс. Для реальной доставки задайте `DRY_RUN=false` и установите конфигурацию службы:

```sh
mkdir -p "$HOME/.config/t3-swipe"
chmod 700 "$HOME/.config/t3-swipe"
install -m 600 .env "$HOME/.config/t3-swipe/bridge.env"
npm run check -- "$HOME/.config/t3-swipe/bridge.env"
```

### 5. Автозапуск и установка PWA

**Linux (пользовательская служба systemd).** Если на машине разрешено, включите linger, чтобы бридж продолжал работать после выхода из сессии.

```sh
mkdir -p "$HOME/.config/systemd/user"
node scripts/render-unit.js > "$HOME/.config/systemd/user/t3-swipe-bridge.service"
systemctl --user daemon-reload
systemctl --user enable --now t3-swipe-bridge.service
systemctl --user status t3-swipe-bridge.service
loginctl enable-linger "$USER"
```

**macOS (LaunchAgent).** Запускается при входе пользователя.

```sh
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/io.t3swipe.bridge.plist"
node scripts/render-unit.js > "$plist"
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
launchctl print "gui/$(id -u)/io.t3swipe.bridge"
```

После правки `bridge.env` перезапустите службу командой `systemctl --user restart t3-swipe-bridge` или `launchctl kickstart -k "gui/$(id -u)/io.t3swipe.bridge"`. При смене пути к Node или репозиторию перегенерируйте шаблон.

Откройте адрес Worker и войдите. На iOS: Safari → «Поделиться» → «На экран Домой». На Android: меню Chrome → «Установить приложение». После установки Access может запросить вход повторно. Service worker кеширует только оболочку приложения; для карточек и действий нужна сеть.

## Сводки и Markdown

Карточки безопасно отображают GFM Markdown (переносы строк, списки, таблицы, ссылки, выделение, строчный код) через локальную сборку `marked`, которую создаёт `npm run prepare` (вызывается автоматически при `npm ci`). **Читать дальше** открывает исходную выжимку до 700 символов. Ограждённые блоки кода вырезаются, известные форматы секретов маскируются. Встроенный HTML и внешние картинки не рендерятся и не загружаются. Кликабельны только ссылки `https:`, `http:` и `t3-thread:` без встроенных учётных данных.

Чтобы включить необязательное сжатие описаний через совместимый с OpenAI API, задайте переменные в локальном файле бриджа:

- `SUMMARY_API_URLS` — список базовых адресов через запятую с `/v1` (например, `https://example.org/v1`). Требуется HTTPS; обычный HTTP разрешён только на `localhost`, `127.0.0.1` и `[::1]`. Не добавляйте в URL учётные данные, query-параметры и фрагменты.
- `SUMMARY_MODEL` — рекомендуемое имя модели.
- `SUMMARY_API_KEY` — ключ для первого адреса. Для следующих адресов задайте `SUMMARY_API_KEY_2`, `SUMMARY_API_KEY_3` и т. д. в том же порядке.

Перезапустите бридж после изменения этих переменных. Он публикует в D1 только список разрешённых адресов и рекомендуемую модель; ключи остаются локально. В **Настройках** приложения включите сжатие с ИИ, выберите адрес, модель и лимит символов (`40`–`700`, по умолчанию `180`). По умолчанию функция выключена, применяется к новым ответам при следующих опросах, отправляет до 6 000 символов очищенного текста в `POST <url>/chat/completions` и не меняет текст `pending_question`. При ошибке или тайм-ауте бридж сокращает текст локально.

Обновление существующей установки: `npm ci`, `npm run migrate`, `npm run deploy`, затем перезапуск бриджа.

## Обложки

Встроенный SVG-генератор строит детерминированные палитры и рельеф по статусу и хешу карточки без внешних ключей. Чтобы включить генерацию через OpenAI Images (`gpt-image-1`), задайте `T3_SWIPE_AI_COVERS=true` и `OPENAI_API_KEY` в конфигурации бриджа. Отправляется только абстрактное описание пейзажа без текста треда. Вызовы тарифицируются. При ошибке или тайм-ауте (`T3_SWIPE_COVER_TIMEOUT_MS`, по умолчанию `12000` мс, диапазон `10`–`30000` мс) используется SVG.

## Контракт API и диагностика

| Эндпоинт | Назначение |
| --- | --- |
| `GET /health` | Публичная проверка доступности Worker (`{"ok": true}`) |
| `POST /api/bridge/events` | Multipart-форма с JSON-полем `event` и файлом `media` до 8 МиБ (`image/svg+xml`, `image/png`, `image/jpeg`, `image/webp`; лимит тела 9 МиБ). Повторный `dedupe_key` возвращает существующий ID |
| `POST /api/bridge/providers` | Публикация разрешённых базовых URL (до 16) и рекомендуемой модели |
| `GET /api/bridge/actions` | До 30 ожидающих решений и текущие настройки сводок |
| `POST /api/bridge/actions/:id/ack` | JSON `{ "delivery": ... }`. Повтор того же результата идемпотентен |
| `GET /api/events`, `GET /api/media/:id` | Лента владельца (150 последних карточек) и защищённые обложки |
| `GET /api/settings`, `POST /api/settings` | Чтение и изменение настроек сводок (на `POST` проверяются same-origin и `application/json`) |
| `POST /api/actions` | JSON с UUID `id`, `event_id`, `kind` (`approve`, `skip`, `comment`) и `text` для комментария. Одно решение на карточку |

Маршруты бриджа требуют `Authorization: Bearer <BRIDGE_TOKEN>` (не короче 16 символов). Все `POST`-запросы требуют ненулевой `Content-Length` (лимит 16 КиБ, кроме `/api/bridge/events`).

Бридж проверяет журнал `bridge.sqlite`, разрешения проекта и текущий ход. Устаревшая карточка получает статус `failed`. Если открытый PR уже влили, Settle доступен для той же пары хода и PR. Для комментариев используется `t3 thread send`. Бридж вызывает `thread.settle` на локальном WebSocket T3 протокола v2. Для этого нужны `userdata/server-runtime.json` и `t3 auth session issue`. Сессия имеет права чтения и операций с тредами, живёт до 60 секунд и отзывается после вызова. При сбое Settle бридж не отправит сообщение вместо команды.

Статус `delivered` означает, что T3 подтвердил завершение или CLI принял сообщение. Между проверкой и вызовом остаётся короткое окно гонки. При `uncertain` проверьте тред вручную. Бридж автоматически не повторяет команды. Сохраните `bridge.sqlite` вместе с конфигурацией.

Диагностика:
- **Пустая лента:** проверьте точные названия в `PROJECTS` и время последних ходов.
- **HTTP 302 на `/api/bridge/actions`:** проверьте более узкое приложение Access с правилом Bypass для `/api/bridge`.
- **HTTP 401:** проверьте `BRIDGE_TOKEN`, `PASSCODE` и `ACCESS_AUD` (длина токенов не менее 16 символов; `PASSCODE` должен отличаться от `BRIDGE_TOKEN`).
- **После обновления T3:** запустите `npm run check`, чтобы проверить запросы к локальной SQLite-проекции (внутренний формат T3).

## Разработка и проверки

```sh
npm test
CHROMIUM_BIN="$(command -v chromium)" npm run test:ui
```

`npm test` запускает Node-тесты для SQLite, изолированной доставки, проверки JWT, обложек, сводок, API Worker и локальных D1/R2 через Miniflare. `npm run test:ui` проверяет жесты в мобильном Chromium с перехватом запросов. Тесты не используют реальные треды или рабочие ключи.

Для локального сервера скопируйте `wrangler.toml.example` в `wrangler.local.toml`, задайте тестовый ID D1 и `AUTH_MODE = "passcode"`, поместите два разных случайных значения (`PASSCODE` и `BRIDGE_TOKEN`) в `.dev.vars` (`chmod 600`), примените локальные миграции `npx wrangler d1 migrations apply DB --local -c wrangler.local.toml` и запустите `npm run dev`. Для локального бриджа укажите `http://127.0.0.1:<порт>` и отдельный `STATE_DIR` (обычный HTTP в бридже разрешён только для `localhost` и `127.0.0.1`).

## Статус и документация

- [Лицензия MIT](LICENSE)
- Руководство для участников (EN): [CONTRIBUTING.md](CONTRIBUTING.md)
- Политика безопасности (EN): [SECURITY.md](SECURITY.md)
