# T3 Swipe MCP Server & Local Outbox

`mcp/server.js` exposes T3 Swipe as a local Node ESM **stdio** MCP server backed by a synchronous SQLite outbox (`mcp/outbox.js`). Agents queue non-blocking cards locally and poll `swipe_status` for the user's answer—**no cloud token, Cloudflare config, or T3 send happens inside the MCP server**.

## Requirements

- Node.js `>= 24.14` (uses built-in `node:sqlite` `DatabaseSync`)
- Dependencies:
  - `@modelcontextprotocol/sdk` (v1, e.g. `^1.0.0`)
  - `zod` (v4, e.g. `^4.0.0`)

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `STATE_DIR` | `~/.config/t3-swipe` | Directory holding `mcp-outbox.sqlite` (enforced `0700` dir, `0600` DB/WAL/SHM, `umask 0077`). |
| `MCP_MEDIA_ROOT` | _(unset)_ | Explicit root directory for local screenshot attachments. Required whenever a tool attaches images; if unset, attachment calls fail cleanly. |
| `MCP_CLIENT_ID` | `default` | Optional client namespace (`1–64` chars of `[A-Za-z0-9._-]`). Scopes `idempotency_key` hashing and `swipe_status` lookups so multiple clients can share one outbox without colliding or reading each other's cards. |

Use a dedicated, non-symlink directory for screenshots. The server rejects the filesystem root, your home or current working directory, their parents, and directories that overlap with `STATE_DIR`. The tool descriptions include the absolute attachment directory to tell the agent where to save screenshots. Clients may send that path to their model provider. Choose a neutral directory name, or leave `MCP_MEDIA_ROOT` unset to disable attachments.

Logs are written **only to `stderr`** with tokens, credentials, emails, and long opaque strings redacted. `stdout` carries MCP stdio JSON-RPC frames exclusively.

## Client Configuration

Example MCP stdio client entry (replace `/path/to/...` with your local paths):

```json
{
  "mcpServers": {
    "t3-swipe": {
      "command": "node",
      "args": ["/path/to/t3-swipe/mcp/server.js"],
      "env": {
        "STATE_DIR": "/path/to/state",
        "MCP_MEDIA_ROOT": "/path/to/screenshots",
        "MCP_CLIENT_ID": "my-agent"
      }
    }
  }
}
```

## Tools

All write tools accept common metadata:

- `title` (string, `1–256` chars, required)
- `summary` (string, `0–2000` chars, required)
- `project` (string, `1–180` chars, required)
- `branch` (string, `<= 180` chars, optional)
- `url` (string, `<= 2000` chars, optional — must be empty, `https://...` without embedded credentials, or a legacy `t3-thread:...` link that the bridge converts to HTTPS). Prefer `https://app.t3.codes/threads/<environment>/<thread>` with each ID URL-encoded separately.
- `idempotency_key` (string, `1–256` chars, optional — scoped to `MCP_CLIENT_ID`)

All write tools return immediately with `{ duplicate, id, card_id, state, type, status, ... }` and never block waiting for a user reply.

| Tool | Purpose | Extra Fields |
| --- | --- | --- |
| `swipe_ask` | Decision or choice card (`pending_question`). | `type?: "decision" \| "choice"`, `questions` (`1–12` items, each `1–20` options with `label`/`description`, optional `id`, `header`, `multi_select`, `allow_custom_answer`, `required`). |
| `swipe_compare` | Two-screenshot comparison card (`compare`, `gallery: [0, 1]`). | `left` and `right` (`{ label, description?, path }`), optional `header`, `question`, `multi_select`, `allow_custom_answer`. |
| `swipe_review` | Screenshot review card (`review`, approve / request changes + comment). | `screenshots` (`1–6` paths), optional `header`, `question`, `approve_label`, `changes_label`, `allow_custom_answer`. |
| `swipe_notify` | Informational card with no question (`turn_completed`, `type: "info"`). | None. |
| `swipe_status` | Poll status and user answer inside this client namespace. | `id` (64-hex `dedupe_key`) and/or `idempotency_key`. Returns `state`, `dismissed`, `answers` (with selected `indices`, `labels`, and `custom`), and `note`. |

### Example Agent Instructions

```text
When you need a user decision, UI comparison, screenshot review, or want to leave a non-blocking update:
1. Call swipe_ask, swipe_compare, swipe_review, or swipe_notify with a clear title, concise summary, project, optional branch/url, and a stable idempotency_key for this prompt.
2. Do not block waiting for an answer. Save the returned 64-hex id and continue independent work (or end your turn cleanly).
3. When you need the decision, call swipe_status with the id or idempotency_key. Read answers[].labels, answers[].custom, and note (or dismissed for swipe_notify).
4. For swipe_compare and swipe_review, write PNG/JPEG/WebP files inside MCP_MEDIA_ROOT before calling the tool.
```

## Attachment Safety

`mcp/media.js` loads visual attachments strictly from `MCP_MEDIA_ROOT`:

- Local raster files only: **PNG**, **JPEG**, and **WebP** (`.png`, `.jpg`, `.jpeg`, `.webp`).
- Extension must match the file's magic bytes.
- Rejects SVG/XML (both by extension and by content sniffing).
- Rejects remote URLs and URI schemes (`http:`, `https:`, `file:`, `data:`, etc.).
- Rejects path traversal, absolute paths outside `MCP_MEDIA_ROOT`, symlinks in any path segment, and hard links (`nlink > 1`).
- Opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, validates `fstat` before and after bounded reads from the same file descriptor (detecting concurrent modification or size growth), and re-checks `realpath`.
- Enforces limits: max **6** images, **3 MB** per file, **6 MB** total per card, non-empty regular files only.

## Local Outbox Contract (`mcp/outbox.js`)

`openOutbox(stateDir)` returns a **synchronous** SQLite-backed handle (`mcp-outbox.sqlite`, WAL mode, `busy_timeout = 5000`, `synchronous = FULL`, `foreign_keys = ON`):

```js
import { openOutbox } from './mcp/outbox.js';

const outbox = openOutbox(process.env.STATE_DIR);
const items = outbox.pending(5); // [{ event, media }]
outbox.markUploaded(event.dedupe_key, cardId); // boolean
outbox.resolve(event.dedupe_key, cardId, result); // boolean (idempotent; false if unknown or cardId mismatch)
outbox.close();
```

- `event`: `{ dedupe_key, title, summary, project, branch, status, url, created_at, interaction }`
  - `interaction`: `{ source: 'mcp', type, questions, gallery? }`
  - `media`: array of `{ body: Uint8Array, type: 'image/png' | 'image/jpeg' | 'image/webp' }` (`media[0]` is the cover; generate one if empty).
- `result`:
  - Question cards: `{ answers: [{ indices: number[], custom: string }], comment: string }` in question order.
  - Info cards: `{ dismissed: true }`.
- `resolve` requires `markUploaded` to have recorded the matching `cardId` first, validates `result` against `event.interaction`, and is idempotent (re-resolving an already-resolved card with the same `cardId` returns `true` without overwriting the first result).

## Testing

```bash
node --test test/mcp.test.js
```

The test suite spawns `node mcp/server.js` over real stdio in an isolated temp directory without any cloud token and verifies tool schemas, persistence across restarts, idempotency, client namespace isolation, masked stderr logs, outbox contract semantics, and attachment safety checks.

## A complete example

Start the bridge with the same dedicated state directory as the stdio server. Use the exact project name allowed by `PROJECTS`. Run the server directly with Node rather than passing it the bridge environment file. The bridge sends pending cards and reads decisions at its normal polling interval. If you use an npm launcher, use `npm run --silent mcp` to keep stdout clean.

Call `swipe_ask` with a stable key unique to this decision.

```json
{
  "project": "Example",
  "title": "Navigation",
  "summary": "Choose the default for narrow screens.",
  "idempotency_key": "navigation-mobile-v1",
  "questions": [{
    "question": "Where should navigation go?",
    "options": [
      {"label": "Bottom tabs", "description": "Quick thumb access"},
      {"label": "Sidebar", "description": "Room for more destinations"}
    ],
    "allow_custom_answer": true
  }]
}
```

For a visual comparison, use `swipe_compare` with the same common fields, a **new** key, and `left` and `right` objects containing `label`, `path` and an optional `description`. Write only final, shareable screenshots under the media root. Reusing a key returns the original card.

Retrieve the first answer via `swipe_status` with `{"idempotency_key":"navigation-mobile-v1"}`. States are `pending`, `uploaded` and `resolved`. A notification resolves on dismissal. Check for a result when needed. Avoid busy polling and never interpret a timeout as a decision.

The server, local bridge and Cloudflare store are separate trust boundaries. All clients sharing the default namespace and OS account must be trusted. `MCP_CLIENT_ID` prevents accidental key collisions, not access by a local user with file permissions. Remote cards contain the supplied text and screenshots. Local SQLite retains the original cards, images and results. No automatic retention policy is configured.
