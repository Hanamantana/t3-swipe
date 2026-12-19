<img src="worker/public/icons/icon.svg" width="64" height="64" alt="">

# T3 Swipe

Мобильная лента событий [T3 Code](https://t3.codes). Свайп вверх открывает следующую карточку, вправо отправляет «Продолжай», влево пропускает карточку. Кнопка комментария открывает поле ввода и короткие заготовки. Для ожидающего вопроса свайп вправо открывает форму явного ответа. «Стоп» отправляет сообщение, процесс принудительно не прерывается.

## Как это устроено

```text
T3 Code → SQLite v2 (read only) → Node bridge → HTTPS → Worker → D1 + R2
T3 Code ← t3 thread send <thread> - ← bridge ← очередь ← Worker ← PWA
```

- Один экземпляр рассчитан на одного владельца и один бридж. Исходящие запросы идут с компьютера с T3. Открывать входящий порт не требуется.
- Облачный Worker хранит карточки, решения и комментарии в D1, обложки в закрытом R2. Лента показывает 150 последних событий. Удаление старых записей автоматически не выполняется.
- Бридж опрашивает текущую проекцию T3 каждые 15 секунд. Для каждого изменившегося треда берёт последний ход. Возможны пропуски промежуточных состояний между опросами. Первый запуск захватывает последние 30 минут и открытые одиночные вопросы. Архив, удалённые треды, подагенты, подтверждения команд и неоднозначные группы вопросов исключены.
- Статусы `turn_completed`, `pending_question`, `error` и `pr_ready` соответствуют завершению, вопросу, сбою и открытому PR без пометки draft с прошедшими проверками. Источник статуса PR — снимок T3.
- Событие содержит заголовок, проект, ветку, время, ссылку и до 700 символов последнего ответа или вопроса. Маскирование известных форматов секретов не гарантирует удаления всех чувствительных данных. Выбирайте проекты с учётом того, что их тексты попадут в Cloudflare.

## Быстрый старт за пять минут

Понадобятся Node.js 24.14+ с `node:sqlite`, npm, запущенный T3 Code с базой v2 и CLI, аккаунт Cloudflare с включёнными Workers, D1 и R2. Проверьте `t3 thread send --help`. Установленная версия должна поддерживать чтение сообщения из stdin через `-`.

### 1. Создайте ресурсы

В корне клона выполните следующие команды. Имена можно заменить на свободные в своём аккаунте.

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

В `wrangler.local.toml` внесите выданный `database_id`, проверьте `database_name`, `bucket_name` и имя Worker. Оставьте привязки `DB`, `MEDIA`, `ASSETS` и `run_worker_first = true`.

### 2. Выберите способ входа

**Cloudflare Access.** В Zero Trust → Access → Applications создайте три Self-hosted приложения на одном домене Worker. Для стандартного домена используется форма `<worker>.<subdomain>.workers.dev`. Укажите путь без завершающего слеша.

| Путь | Решение | Условие |
| --- | --- | --- |
| Весь хост | Allow | Emails с одним адресом владельца |
| `/api/bridge` и дочерние пути | Bypass | Everyone |
| `/health` | Bypass | Everyone |

В разделе `[vars]` оставьте `AUTH_MODE = "access"`. Укажите в `ACCESS_TEAM_DOMAIN` домен команды без схемы и пути, в `ACCESS_AUD` значение Application Audience для основного приложения, в `OWNER_EMAIL` разрешённый адрес. Worker проверяет подпись RS256 по JWKS, издателя, аудиторию, срок и email. Бридж всегда требует свой bearer. Подробнее в [документации Cloudflare Access по JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

**Вход по коду.** Без Access задайте `AUTH_MODE = "passcode"`. Оболочка PWA будет публичной, API и изображения потребуют отдельный `PASSCODE`. Используйте случайное значение не короче 16 символов, отличное от ключа бриджа. Код хранится в sessionStorage вкладки. Для публичного домена ограничьте частоту запросов на стороне Cloudflare.

### 3. Опубликуйте Worker и задайте секреты

```sh
npm run migrate
npm run deploy
```

Запишите HTTPS-адрес из вывода в `WORKER_URL` файла `.env`. Команды ниже создают случайный общий ключ при пустом значении и передают его через stdin. Храните локальные файлы вне Git.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
const env = readFileSync('.env', 'utf8')
writeFileSync('.env', env.replace(/^BRIDGE_TOKEN=$/m, 'BRIDGE_TOKEN=' + randomBytes(32).toString('hex')))
JS
sed -n 's/^BRIDGE_TOKEN=//p' .env | npx wrangler secret put BRIDGE_TOKEN -c wrangler.local.toml
```

Только для режима passcode выполните `npx wrangler secret put PASSCODE -c wrangler.local.toml` и введите код из менеджера паролей. Проверьте `curl -i "$WORKER_URL/health"`, подставив адрес Worker или задав переменную в терминале. Ожидается HTTP 200.

### 4. Подключите T3

Заполните `.env` по образцу. Для сервисов укажите абсолютный путь из `command -v t3` в `T3_BIN`.

| Параметр | Действие |
| --- | --- |
| `PROJECTS` | Точные названия через запятую. Пустое значение блокирует запуск. Звёздочка включает все проекты |
| `DRY_RUN` | Только буквальное `false` включает отправку в CLI. В тестовом режиме загрузка карточек остаётся реальной, решения получают окончательный статус `dry_run` |
| `T3_HOME` | Каталог с `userdata/statev2.sqlite` и `userdata/environment-id`, по умолчанию `~/.t3`. Если задан, передаётся CLI через `--base-dir` |
| `T3_LINK_PREFIX` | Необязательный HTTPS-префикс до ID треда, включая последний слеш. По умолчанию используются глубокие ссылки `t3-thread://v2/…`, требующие зарегистрированного обработчика |
| `APPROVE_TEXT`, `SKIP_TEXT` | Сообщения для правого и левого свайпа. Пустой `SKIP_TEXT` просто скрывает карточку после подтверждения |
| `POLL_SECONDS`, `BACKFILL_MINUTES` | Интервал от 5 секунд и глубина первого импорта |
| `STATE_DIR` | Каталог журнала и курсора. По умолчанию `~/.config/t3-swipe` |

```sh
npm run check
npm run bridge -- --once
npm run bridge
```

Первая команда только читает данные. Вторая проводит один цикл синхронизации, третья работает до Ctrl+C. Перед запуском службы остановите ручной экземпляр. Для реальных ответов измените `DRY_RUN` на `false` и установите конфигурацию службы.

```sh
mkdir -p "$HOME/.config/t3-swipe"
chmod 700 "$HOME/.config/t3-swipe"
install -m 600 .env "$HOME/.config/t3-swipe/bridge.env"
npm run check -- "$HOME/.config/t3-swipe/bridge.env"
```

### 5. Автозапуск и установка PWA

**Linux с systemd** использует пользовательскую службу. Для работы после выхода пользователя включите linger, если это разрешено на машине.

```sh
mkdir -p "$HOME/.config/systemd/user"
node scripts/render-unit.js > "$HOME/.config/systemd/user/t3-swipe-bridge.service"
systemctl --user daemon-reload
systemctl --user enable --now t3-swipe-bridge.service
systemctl --user status t3-swipe-bridge.service
loginctl enable-linger "$USER"
```

**macOS** запускает агент при входе пользователя.

```sh
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/io.t3swipe.bridge.plist"
node scripts/render-unit.js > "$plist"
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
launchctl print "gui/$(id -u)/io.t3swipe.bridge"
```

После изменения `bridge.env` перезапустите службу через `systemctl --user restart t3-swipe-bridge` или `launchctl kickstart -k "gui/$(id -u)/io.t3swipe.bridge"`. При смене пути к Node или к клону перегенерируйте шаблон.

Откройте Worker и авторизуйтесь. На iOS выберите Safari → «Поделиться» → «На экран Домой». На Android выберите меню Chrome → «Установить приложение». После установки Access может запросить вход повторно. Service worker кеширует только оболочку. Для просмотра карточек и отправки решений нужна сеть.

## Обложки

Встроенный SVG-генератор выбирает палитру и рельеф по статусу и хешу темы. Внешние ключи не нужны. Для генерации через OpenAI Images задайте в конфигурации бриджа `T3_SWIPE_AI_COVERS=true` и `OPENAI_API_KEY`. Отправляется абстрактное описание пейзажа без текста треда. Вызовы платные. При ошибке или тайм-ауте `T3_SWIPE_COVER_TIMEOUT_MS` используется SVG.

## Контракт и диагностика

| Метод | Назначение |
| --- | --- |
| `GET /health` | Публичная проверка доступности Worker |
| `POST /api/bridge/events` | Multipart с JSON-полем `event` и файлом `media` до 8 МиБ. Повторный `dedupe_key` возвращает тот же ID |
| `GET /api/bridge/actions` | До 30 ожидающих решений |
| `POST /api/bridge/actions/:id/ack` | JSON с `delivery`. Повтор того же результата допустим |
| `GET /api/events`, `GET /api/media/:id` | Лента и защищённые изображения владельца |
| `POST /api/actions` | JSON с UUID `id`, `event_id`, `kind` и `text` для комментария. Одно решение на карточку |

Бридж сверяет карточку с локальным журналом, повторно проверяет проект и текущий ход перед передачей текста через stdin. При смене хода или вопроса решение получает `failed`. Между проверкой и вызовом CLI остаётся короткое окно гонки. CLI не предоставляет атомарной привязки к версии треда. Для критичных решений откройте сам тред.

Статус `delivered` означает успешное завершение CLI. При прерывании вызова сохранится `uncertain`. Сначала проверьте тред вручную. Автоматического повтора команды нет. Храните `bridge.sqlite` вместе с конфигурацией. Без журнала бридж отклонит старые команды. Сбой связи при ACK не вызывает повторной передачи уже записанного решения.

Если лента пуста, сверьте названия проектов и время последнего хода. При HTTP 302 на очереди проверьте более узкое приложение Access для пути бриджа. При HTTP 401 проверьте раздельные ключи и аудиторию. После обновления T3 проверьте схему локальных проекций через `npm run check`. Это внутренний формат T3.

## Разработка и проверки

`npm test` проверяет SQLite, отправку в изолированный процесс, JWT, генерацию обложек, API и локальные D1/R2 через Miniflare. `CHROMIUM_BIN="$(command -v chromium)" npm run test:ui` проверяет жесты в мобильном Chromium с перехватом запросов. Эти тесты не используют реальные треды или рабочие ключи.

Для локального сервера скопируйте пример Wrangler, задайте тестовый идентификатор D1 и режим passcode, положите два отдельных случайных значения `PASSCODE` и `BRIDGE_TOKEN` в `.dev.vars` с правами 600. Выполните `npx wrangler d1 migrations apply DB --local -c wrangler.local.toml`, затем `npm run dev`. Для локального бриджа укажите loopback URL и отдельный `STATE_DIR`.
