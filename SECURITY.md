# Security Policy

## Reporting a vulnerability

Open **Security → Advisories → Report a vulnerability** on GitHub to send a private report. If the form is unavailable, contact the maintainer privately to agree on a secure channel. Keep credentials, private thread content and sensitive reproduction steps out of public issues, pull requests and screenshots.

## Supported versions

Security fixes target the current `main` branch.

## Security architecture and boundaries

- **Single-owner, outbound bridge.** One deployment serves one owner and one local bridge. The bridge reads T3's SQLite v2 projection read-only and makes outbound HTTPS requests to the Worker (plain HTTP is allowed only on `localhost` or `127.0.0.1`).
- **Authentication modes.**
  - `AUTH_MODE = "access"` (default): verifies Cloudflare Access `Cf-Access-Jwt-Assertion` RS256 tokens against team JWKS, issuer, `ACCESS_AUD`, expiration, and exact `OWNER_EMAIL` (case-insensitive).
  - `AUTH_MODE = "passcode"`: makes the PWA shell public while protecting `/api/*` and media with `Authorization: Bearer <PASSCODE>` (minimum 16 characters, required to differ from `BRIDGE_TOKEN`). Stored only in tab `sessionStorage`. Add Cloudflare rate limiting if exposed publicly.
  - Bridge routes (`/api/bridge/*`) always require a separate `Authorization: Bearer <BRIDGE_TOKEN>` (minimum 16 characters).
- **Safe defaults.** `wrangler.toml.example` sets `AUTH_MODE = "access"` and `preview_urls = false`. `.env.example` sets `DRY_RUN=true`, empty `PROJECTS` (blocks startup), empty `SKIP_TEXT` (skips locally), and `T3_SWIPE_AI_COVERS=false`. AI summaries are disabled by default.
- **Data minimization and redaction limits.** The bridge strips fenced code blocks and redacts common secret patterns before upload, but pattern-based redaction cannot guarantee removal of all sensitive content. Select `PROJECTS` carefully because their summaries are stored in Cloudflare D1 (and optionally sent to configured `SUMMARY_API_URLS`).
- **Browser hardening.** The Worker enforces CSP headers (`default-src 'self'`, `frame-ancestors 'none'`, `base-uri 'none'`, `object-src 'none'`), `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`. Media responses use `default-src 'none'; sandbox` and `cache-control: private, no-store`. Rendered Markdown constructs only allowlisted elements, never parses raw HTML, never loads remote images, and converts legacy thread links to HTTPS and allows only HTTP(S) links without embedded credentials.
- **Local storage.** Point `STATE_DIR` at a dedicated directory owned by the bridge user. The bridge and MCP restrict the directory to `0700` and their SQLite files to `0600`. Keep screenshot files outside that directory. The MCP tool descriptions can expose the configured screenshot directory to the model provider.
- **Local delivery safety.** Actions are verified against the local `bridge.sqlite` journal and re-checked against the current project and turn before invoking T3. A short race window remains because the CLI does not atomically bind sends to a thread revision. Interrupted deliveries become `uncertain` and are never automatically replayed.
- **Settlement.** The bridge issues a short-lived session scoped to orchestration read and operate, sends `thread.settle` over loopback only and revokes the session. Protect local access to your T3 account and configuration.
- **Credential storage.** Keep `.env`, `.dev.vars`, `wrangler.local.toml`, and `~/.config/t3-swipe/bridge.env` at mode `600` (`700` for state directories). Keep `SUMMARY_API_KEY*` and `OPENAI_API_KEY` strictly on the bridge host; only summary base URLs and the suggested model name are published to D1. Do not embed credentials, query parameters, or fragments in summary API URLs.
- **Structured replies.** Only pending user-input requests can receive a structured answer. Permission prompts are excluded. The bridge validates stored and current schemas and addresses the original request over a short-lived scoped loopback session.
- **MCP.** Grant stdio access only to trusted agents. Do not give the MCP process your bridge credentials. Keep its media root separate from your home, checkout and state directory. MCP content and screenshots are forwarded as supplied. A client namespace is not a security boundary. See [the MCP guide](docs/MCP.md).
- **Smart feed.** Grouping runs in D1. With AI enabled, the bridge sends cleaned excerpts and review metadata to the configured scoring and summary providers. Scoring includes question text and can include MCP text. Summaries can include prior updates from the same thread. Images and answer payloads are excluded. Redaction is best effort. Only configure trusted providers for projects whose content they may process. Model output controls rank or display text only and cannot issue T3 commands.
