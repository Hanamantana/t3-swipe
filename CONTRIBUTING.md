# Contributing

Contributions are welcome under the [MIT license](LICENSE). Use fictional projects and synthetic events for examples and tests.

## Prerequisites

- Node.js `>=24.14` (with `node:sqlite`) and npm
- Chromium (optional, required only for `npm run test:ui`)
- Do not point tests or development runs at real T3 threads, live Cloudflare deployments, or production credentials

## Local setup

```sh
npm ci
```

`npm ci` automatically runs `npm run prepare` (`node scripts/prepare-ui.js`), which bundles `marked` into the gitignored `worker/public/marked.js` asset so the PWA runs without third-party scripts.

## Repository layout

- `bridge/` — Local Node.js daemon that reads T3 SQLite v2 (read-only), generates covers and optional summaries, uploads events, and delivers comments via the T3 CLI and settles threads via the local T3 WebSocket.
- `worker/` — Cloudflare Worker API, auth verification (`worker/auth.js`), D1 migrations (`worker/migrations/`), preferences (`worker/preferences.js`), and PWA assets (`worker/public/`).
- `deploy/` — Templates rendered by `scripts/render-unit.js` for systemd and launchd.
- `scripts/` — Setup check, UI bundling, unit rendering, and mobile UI tests.
- `test/` — Isolated Node test suites (`node --test`).

## Verification

Run the checks relevant to your change before committing:

```sh
npm test
CHROMIUM_BIN="$(command -v chromium)" npm run test:ui
```

`npm test` exercises SQLite parsing, isolated CLI delivery, auth verification, cover generation, summarization, Worker routes, and local D1/R2 through Miniflare. `npm run test:ui` verifies mobile Chromium interactions with intercepted requests.

For manual local Worker testing, copy `wrangler.toml.example` to `wrangler.local.toml`, set `AUTH_MODE = "passcode"`, store separate random `PASSCODE` and `BRIDGE_TOKEN` values in `.dev.vars` (`chmod 600`), apply local D1 migrations (`npx wrangler d1 migrations apply DB --local -c wrangler.local.toml`), and run `npm run dev`.

## Guidelines

- **Keep secrets and private data out of Git.** Never commit `.env`, `.dev.vars`, `wrangler.local.toml`, `*.sqlite*`, tokens, emails, hostnames, machine-specific paths, or real thread transcripts.
- **Preserve safe defaults.** Keep `DRY_RUN=true`, empty `PROJECTS` blocking startup, empty `SKIP_TEXT` skipping locally, `AUTH_MODE = "access"`, `preview_urls = false`, `T3_SWIPE_AI_COVERS=false`, and AI summaries off by default unless a change explicitly requires otherwise.
- **Keep the PWA self-contained.** Do not add third-party scripts or allow raw HTML or remote images in rendered Markdown.
- **Documentation.** Keep [README.md](README.md) (English) and [README.ru.md](README.ru.md) (Russian) aligned when changing setup, configuration variables, defaults, or API routes. Interface language strings live in the UI and default from the browser; agent content remains in its original language.
- **Formatting and scope.** Prettier is available in `devDependencies`. Keep changes focused and verify relative links when editing Markdown.

## Security issues

Do not report security issues in public issues or pull requests. See [SECURITY.md](SECURITY.md) for current repository status and handling guidance.
