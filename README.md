<img src="worker/public/icons/icon.svg" width="64" height="64" alt="">

# T3 Swipe

English | [Русский](README.ru.md)

T3 Swipe is an independent mobile companion for [T3 Code](https://t3.codes). It is not affiliated with the T3 Code team.

Review results, answer questions and settle finished threads. Swipe vertically to browse cards. The four buttons below a card work from left to right.

| Button | Action |
| --- | --- |
| Cross | Skip this card, also available by swiping left |
| Clock | Move the card to the end of the current feed without changing T3 |
| Pencil | Write a comment or pick a preset such as “Continue” |
| Check | Settle a completed thread in T3, also available by swiping right |

Settling sends no message, starts no turn and leaves PRs untouched. Swiping right on errors opens a comment form. “Stop” sends a text message.

Use `↑` and `↓` to browse, `→` to settle or reply, `←` to skip, `C` to comment and `R` to refresh.

<a href="docs/feed.png"><img src="docs/feed.png" width="320" alt="T3 Swipe mobile feed"></a>

## Decisions and Swipe MCP

**Needs a decision** appears when there are open questions. By default **All events** shows unanswered questions first, then errors, followed by completed turns, PRs and updates. Each group is newest first. Queued and reviewed cards come last. The clock postpones a card until reload.

- For binary questions, swipe toward the labeled option or tap it to submit immediately. Use the pencil to see the full question and write a custom answer when supported.
- Lists, multi-select and grouped questions use a form. Swipe left to defer these cards. Plain text in an assistant message is never interpreted as a structured request.
- Native T3 answers use `runtime-request.respond`. The bridge checks that the same request, questions and option values are still pending. It cannot grant command permissions. Questions answered elsewhere disappear after synchronization.
- New PR cards include available check status, file and line counts, review decisions and unresolved comment counts when T3 supplies them.
- The [Swipe MCP server](docs/MCP.md) provides `swipe_ask`, `swipe_compare`, `swipe_review`, `swipe_notify` and `swipe_status`. Agents can attach screenshots for side-by-side comparison, zoom and review. The calling agent retrieves results via `swipe_status`. This does not start a new T3 turn.

Use the same dedicated `STATE_DIR` for the MCP process and bridge. Set a separate `MCP_MEDIA_ROOT` for screenshots. Configure your stdio client to run `node mcp/server.js` without Worker credentials. `DRY_RUN` blocks native T3 operations. It still uploads cards and allows local MCP answers. Only supply content suitable for storage in your Cloudflare account.

For upgrades, run `npm ci`, `npm run migrate`, `npm run deploy` and restart the bridge.

## Reading a card

The next step is on the left. The right side shows the linked PR state from the latest T3 snapshot. A completed turn alone does not imply a merged PR. Open **Details** for the branch, priority, checks, diff statistics and the original excerpt.

With Smart Priority enabled, the model also classifies whether you should reply, review, act or wait. Low-confidence suggestions fall back to checking the result. PR and CI facts come from T3. Suggestions never trigger a command.

Dismiss a failed delivery to remove it without sending anything. Retry is available only for confirmed failures on current cards. It resends the original action after the bridge checks the target again. For unconfirmed attempts, check the thread first. Automatic retries are disabled.

## Language

The interface supports English and Russian. Choose **Settings → Language** (**English** or **Русский**); on first visit it follows the browser language, and the preference is stored locally on the device. Agent content (titles, summaries, and questions) stays in its original language.

## How it works

```text
T3 Code → SQLite v2 (read only) → Node bridge → HTTPS → Worker → D1 + R2
T3 Code ← thread.settle / t3 thread send ← bridge ← D1 ← Worker ← PWA
```

- One deployment serves one owner and one bridge. All traffic from the machine running T3 is outbound; no inbound port is required.
- The Cloudflare Worker stores cards, decisions, and comments in D1 and covers in a private R2 bucket. The feed shows up to 150 events in priority order. Old records are not pruned automatically.
- The bridge polls local T3 projections every 15 seconds. Ordinary cards reflect the latest turn of each changed thread. Intermediate changes between polls can be missed. The first run imports the last 30 minutes and open questions. Archived or deleted projects, threads and subagents are excluded.
- Card statuses are `turn_completed`, `pending_question`, `error`, and `pr_ready` (an open, non-draft PR with passing checks from the T3 snapshot).
- Each card carries title, project, branch, timestamp, link, and up to 700 characters of the last reply or question. Fenced code blocks are stripped and common secret patterns are redacted, though redaction cannot guarantee removal of all sensitive data. Choose `PROJECTS` knowing their text is sent to Cloudflare.

## Quick start

Requirements: Node.js `>=24.14` (with `node:sqlite`), npm, a running T3 Code instance with SQLite v2 and a CLI whose `t3 thread send --help` supports reading messages from stdin via `-`, and a Cloudflare account with Workers, D1, and R2 enabled.

Tested with T3 Code CLI `v0.1.18-nightly.20261219.6465`. Older builds may have different SQLite projections or local protocol support. Check `t3 auth session issue --help` for the `orchestration:read` and `orchestration:operate` scopes used for answers and Settle. Run `npm run check` before starting sync on a new T3 build.

### 1. Create resources

Run these commands from the repository root. You can substitute your own resource names.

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

Paste the returned `database_id` into `wrangler.local.toml` and verify `name`, `database_name`, and `bucket_name`. Keep the `DB`, `MEDIA`, and `ASSETS` bindings and `run_worker_first = true`. Safe defaults in `wrangler.toml.example` keep `preview_urls = false` and `AUTH_MODE = "access"`.

### 2. Choose authentication

**Cloudflare Access (default).** Under Zero Trust → Access → Applications, create three Self-hosted applications on the Worker domain (for example `<worker>.<subdomain>.workers.dev`). Omit trailing slashes from paths.

| Path | Decision | Rule |
| --- | --- | --- |
| Whole host | Allow | Emails matching the single owner address |
| `/api/bridge` and subpaths | Bypass | Everyone |
| `/health` | Bypass | Everyone |

Keep `AUTH_MODE = "access"` in `[vars]`. Set `ACCESS_TEAM_DOMAIN` (team domain without scheme or path), `ACCESS_AUD` (Application Audience tag of the main app), and `OWNER_EMAIL`. The Worker verifies the RS256 signature via JWKS, issuer, audience, expiry, and email. Bridge endpoints always require their own bearer token. See [Cloudflare Access JWT validation docs](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

**Passcode mode.** Without Access, set `AUTH_MODE = "passcode"`. The PWA shell is served publicly; the owner API and images require a separate `PASSCODE` of at least 16 random characters that differs from `BRIDGE_TOKEN`. The code is stored only in the tab's `sessionStorage`. Configure rate limiting in Cloudflare if exposing the Worker on a public domain.

If your rate limit applies only to a custom domain, set `workers_dev = false` at the top level of the Wrangler config. Use the custom domain as `WORKER_URL` so all clients go through the same policy.

### 3. Deploy Worker and set secrets

```sh
npm run migrate
npm run deploy
```

Put the deployed HTTPS URL into `WORKER_URL` in `.env`. Generate a random `BRIDGE_TOKEN` when empty and upload it via stdin so secrets stay out of Git and shell history:

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
const env = readFileSync('.env', 'utf8')
writeFileSync('.env', env.replace(/^BRIDGE_TOKEN=$/m, 'BRIDGE_TOKEN=' + randomBytes(32).toString('hex')))
JS
sed -n 's/^BRIDGE_TOKEN=//p' .env | npx wrangler secret put BRIDGE_TOKEN -c wrangler.local.toml
```

For passcode mode only, run `npx wrangler secret put PASSCODE -c wrangler.local.toml` and enter the code from your password manager. Verify health with `curl -i "$(node --env-file=.env -p 'process.env.WORKER_URL')/health"` (expects HTTP `200`).

### 4. Configure and test the bridge

Fill in `.env`. For background services, set `T3_BIN` to the absolute path returned by `command -v t3`.

| Variable | Behavior |
| --- | --- |
| `PROJECTS` | Comma-separated exact project titles. Empty blocks startup. Use `*` only to opt into all projects |
| `STATE_DIR` | Dedicated local directory owned by your user, default `~/.config/t3-swipe`. Use the same path for MCP. Avoid symlinks and shared directories. Keep screenshots in a separate directory |
| `DRY_RUN` | Only `false` enables sending and settling. The default `true` uploads cards and acknowledges commands as dry runs |
| `T3_HOME` | Directory containing `userdata/statev2.sqlite` and `userdata/environment-id` (default `~/.t3`). Passed via `--base-dir` when set |
| `T3_LINK_PREFIX` | Optional HTTPS prefix before the thread ID, including trailing slash. Leave empty for `https://app.t3.codes/threads/<environment>/<thread>` (Universal Links) |
| `T3_BIN` | T3 CLI binary name or absolute path (default `t3`) |
| `SKIP_TEXT` | Message sent on left swipe for ordinary cards. Empty (default) skips locally without sending |
| `POLL_SECONDS` | Poll interval in seconds (default `15`, minimum `5`) |
| `BACKFILL_MINUTES` | First-run backfill window in minutes (default `30`, must be `>= 0`) |
| `STATE_DIR` | Local journal and cursor directory (default `~/.config/t3-swipe`) |

```sh
npm run check
npm run bridge -- --once
npm run bridge
```

`npm run check` is read-only. `--once` runs a single sync cycle. `npm run bridge` runs until `Ctrl+C`. Stop any manual bridge before starting a service. When ready for live replies, set `DRY_RUN=false` and install the service config:

```sh
mkdir -p "$HOME/.config/t3-swipe"
chmod 700 "$HOME/.config/t3-swipe"
install -m 600 .env "$HOME/.config/t3-swipe/bridge.env"
npm run check -- "$HOME/.config/t3-swipe/bridge.env"
```

### 5. Autostart and PWA install

**Linux (systemd user unit).** Enable linger if permitted on the host so the bridge continues running after logout.

```sh
mkdir -p "$HOME/.config/systemd/user"
node scripts/render-unit.js > "$HOME/.config/systemd/user/t3-swipe-bridge.service"
systemctl --user daemon-reload
systemctl --user enable --now t3-swipe-bridge.service
systemctl --user status t3-swipe-bridge.service
loginctl enable-linger "$USER"
```

**macOS (LaunchAgent).** Runs at user login.

```sh
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/io.t3swipe.bridge.plist"
node scripts/render-unit.js > "$plist"
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
launchctl print "gui/$(id -u)/io.t3swipe.bridge"
```

After editing `bridge.env`, restart with `systemctl --user restart t3-swipe-bridge` or `launchctl kickstart -k "gui/$(id -u)/io.t3swipe.bridge"`. Regenerate the rendered unit if the Node or repository path changes.

Open the Worker URL and sign in. On iOS, use Safari → Share → Add to Home Screen. On Android, use Chrome menu → Install app. Access may ask you to sign in again after installation. The service worker caches only the app shell; network access is required for cards and actions.

## Summaries and Markdown

Cards render safe GFM Markdown (line breaks, lists, tables, links, emphasis, inline code) using the bundled local `marked` build generated by `npm run prepare` (runs automatically during `npm ci`). **Read more** opens the original excerpt up to 700 characters. Fenced code blocks are stripped and common secret patterns are redacted. Raw HTML and remote images are never rendered or fetched. Only HTTP(S) links without embedded credentials are clickable. Legacy T3 thread links are converted to HTTPS.

To enable optional AI summaries via an OpenAI-compatible endpoint, configure the bridge's local env file:

- `SUMMARY_API_URLS`: comma-separated base URLs including `/v1` (e.g. `https://example.org/v1`). HTTPS is required; plain HTTP is allowed only on `localhost`, `127.0.0.1`, or `[::1]`. Do not put credentials, query parameters, or fragments in URLs.
- `SUMMARY_MODEL`: suggested model name.
- `SUMMARY_API_KEY`: API key for the first URL. Additional URLs use `SUMMARY_API_KEY_2`, `SUMMARY_API_KEY_3`, and so on in the same order.

Restart the bridge after changing these variables. In Settings, choose a provider, model and character limit (40–700, default 180) and optionally add instructions. **Smart Summary** highlights the outcome, changes since up to three previous updates, blockers and the owner's next step. The bridge sends up to 6,000 characters of cleaned context and instructions, including available PR metadata. Questions and MCP cards keep their original wording. A timeout or unavailable model triggers a local excerpt and a retry after 30 minutes.

### Smart Grouping

The latest ordinary update for each exact thread URL stays in the feed. Open **History** to read older events. Open questions, MCP cards, queued decisions and unconfirmed deliveries remain separate. A confirmed failure moves into history when the thread receives a newer update. Toggle grouping off to restore the full list. Grouping is on by default and requires no model.

### Smart Priority

1. Set `DECISIONS_API_KEY` on the bridge. Defaults are `DECISIONS_API_URL=https://generativelanguage.googleapis.com/v1beta` and `DECISIONS_MODEL=gemini-decision-2`.
2. Optionally configure a separate OpenAI-compatible provider with `PRIORITY_API_URL`, `PRIORITY_API_KEY` and `PRIORITY_MODEL`. Switching providers requires a deliberate selection.
3. Restart the bridge. Under **Settings → Smart priority**, select an endpoint and model, then enter your criteria. `PRIORITY_ENABLED=true` sets the initial preference before the first saved choice. All keys stay on the bridge.

Google grades urgency, production impact, blocked work, risk and completeness. Open **Details** to see the ranking score from 0 to 100 and a short reason. Scores are relative priorities, not probabilities. Questions start at 50 plus half their model score, and errors have a floor of 35. Questions gain one point every three hours up to 20, errors every six hours up to 10. Projects can gain or lose up to 20 points. Status and recency break ties. Queued and completed decisions remain at the end. A score never triggers an action.

Both AI features default to off for new installations. Enabling one processes eligible feed cards in the background, including existing cards. Scoring sends cleaned excerpts of titles, reports and questions, status and available PR metadata to the selected provider. Data can still be sensitive and calls may incur charges. D1 caches results. Changes to the rubric, model or PR state trigger a fresh evaluation. Project boosts and aging apply without new model requests. Errors or low confidence use a status-based score. Disabling smart priority restores the original status ordering.

To upgrade an existing deployment: `npm ci`, `npm run migrate`, `npm run deploy`, then restart the bridge.

## Covers

The built-in SVG generator picks deterministic palettes and terrain contours from the card status and hash with no external keys. To opt into OpenAI Images (`gpt-image-1`), set `T3_SWIPE_AI_COVERS=true` and `OPENAI_API_KEY` in the bridge env. Only an abstract landscape prompt is sent (no thread text). Calls are billed to your account. Errors or timeouts (`T3_SWIPE_COVER_TIMEOUT_MS`, default `12000` ms, clamped to `10`–`30000` ms) fall back to SVG.

## API contract and diagnostics

### D1 read budget

Apply all migrations through `0007` before deploying the Worker, then restart the bridge. Reopen older PWA tabs once to load conditional refreshes. The migration builds a compact index of active events and a separate index of thread heads. SQLite triggers keep the index, settings and feed version consistent with each write. Unchanged action polls read one row. The bridge skips AI work until the version changes or a retry is due. Both polling intervals stay at 15 seconds by default.

The PWA keeps its most recent feed in page memory only. Authenticated refreshes send `If-None-Match`. The Worker returns `304` when the feed and its time-based ranking are still current. Clients that also send `X-T3-Delta: 1` can receive IDs for unchanged cards alongside complete changed cards, in the current display order. Discard the snapshot on logout and fetch a full list if an ID is missing.

`node --test test/budget.test.js` estimates D1 reads from local SQL metrics. The regression scenario uses 12,000 events across 76 threads, 400 daily additions, 200 decisions and acknowledgements, 20 cold opens and a continuously visible feed. Smart Grouping reads current heads and unresolved decisions, then fills any remaining space from recent completed pages. Earlier updates remain available in History. With grouping off, ranking still reads the flat catalog. Extra devices, more distinct threads, settings changes and history views can increase usage.

| Endpoint | Description |
| --- | --- |
| `GET /health` | Public Worker health check (`{"ok": true}`) |
| `POST /api/bridge/events` | Multipart form with JSON `event` and 1–6 `media` files up to 8 MiB each (`image/svg+xml`, `image/png`, `image/jpeg`, `image/webp`; 9 MiB total body limit). Duplicate `dedupe_key` returns the existing ID |
| `POST /api/bridge/questions/sync` | Reconcile currently pending native question keys |
| `POST /api/bridge/providers` | Publishes allowed summary base URLs (up to 16) and suggested model |
| `GET /api/bridge/actions` | Returns up to 30 queued decisions and current summary settings |
| `POST /api/bridge/actions/:id/ack` | JSON `{ "delivery": ... }`. Repeating the same result is idempotent |
| `GET /api/events/:id/history` | Earlier updates for a thread, owner only |
| `GET /api/bridge/insights`, `POST /api/bridge/insights/jobs` | Pending scoring and summary jobs, optionally scoped to projects |
| `POST /api/bridge/insights`, `POST /api/bridge/review` | Save versioned results and PR state changes |
| `GET /api/events`, `GET /api/media/:id` | Owner feed (up to 150 cards in priority order) and protected cover images |
| `GET /api/settings`, `POST /api/settings` | Read or update feed preferences (same-origin check and `application/json` required on `POST`) |
| `POST /api/actions/recover` | `event_id`, `attempt`, `operation` (`retry` or `dismiss`) for failed attempts |
| `POST /api/actions` | JSON with UUID `id`, `event_id`, `kind` (`approve`, `skip`, `comment`, `answer`), `text` for comments or `answer` for structured replies in question order. One decision per card |

Bridge endpoints require `Authorization: Bearer <BRIDGE_TOKEN>` (minimum 16 characters). All `POST` routes require a non-zero `Content-Length` (128 KiB limit except `/api/bridge/events`).

The bridge checks the local `bridge.sqlite` journal, project allowlist and current turn. Stale cards return `failed`. A PR that has since merged can still be settled for the same turn and PR. Comments use `t3 thread send`. The bridge calls `thread.settle` over T3’s loopback WebSocket protocol v2. It requires `userdata/server-runtime.json` and `t3 auth session issue`. A session with orchestration read and operate scopes expires after 60 seconds and is revoked after use. There is no fallback to sending a message if Settle fails.

`delivered` means T3 confirmed the settlement or the CLI accepted the message. There is a small race between validation and dispatch. If a result is `uncertain`, inspect the thread before doing anything else. Commands are never replayed automatically. Retain `bridge.sqlite` with your configuration.

Troubleshooting:
- **Empty feed:** check exact `PROJECTS` values and recent turn timestamps.
- **HTTP 302 on `/api/bridge/actions`:** verify the narrower Access Bypass application for `/api/bridge`.
- **HTTP 401:** check `BRIDGE_TOKEN`, `PASSCODE`, and `ACCESS_AUD` values (tokens must be at least 16 characters; `PASSCODE` must differ from `BRIDGE_TOKEN`).
- **After upgrading T3:** run `npm run check` to validate local SQLite projection queries (internal T3 format).

## Development and checks

```sh
npm test
CHROMIUM_BIN="$(command -v chromium)" npm run test:ui
```

`npm test` runs Node tests for SQLite parsing, isolated delivery, JWT verification, covers, summarization, Worker API, and local D1/R2 via Miniflare. `npm run test:ui` exercises mobile Chromium gestures with intercepted requests. Neither suite uses real threads or live credentials.

For a local dev server: copy `wrangler.toml.example` to `wrangler.local.toml`, set a test D1 ID and `AUTH_MODE = "passcode"`, put two distinct random values (`PASSCODE` and `BRIDGE_TOKEN`) in `.dev.vars` (`chmod 600`), apply local migrations with `npx wrangler d1 migrations apply DB --local -c wrangler.local.toml`, then run `npm run dev`. Point a local bridge at `http://127.0.0.1:<port>` with a separate `STATE_DIR` (note: the bridge accepts plain HTTP only on `localhost` or `127.0.0.1`).

## Status and docs

- [MIT license](LICENSE)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security policy: [SECURITY.md](SECURITY.md)
