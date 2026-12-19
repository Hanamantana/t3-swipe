import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadAttachments } from './media.js';
import { defaultStateDir, openOutbox } from './outbox.js';
import {
  HEX64_RE,
  LIMITS,
  deriveAutoDedupeKey,
  deriveDedupeKey,
  formatStatusResponse,
  maskLog,
  normalizeClientId,
  validateUrl,
} from './validate.js';

const commonFields = {
  title: z.string().trim().min(1).max(LIMITS.title).describe('Short card title'),
  summary: z.string().trim().max(LIMITS.summary).describe('Card summary text (max 2000 chars)'),
  project: z.string().trim().min(1).max(LIMITS.project).describe('Project name'),
  branch: z.string().trim().max(LIMITS.branch).optional().describe('Optional git branch name'),
  url: z
    .string()
    .trim()
    .max(LIMITS.url)
    .optional()
    .describe(
      'Optional HTTPS URL, preferably https://app.t3.codes/threads/<environment>/<thread> with each ID URL-encoded',
    ),
  idempotency_key: z
    .string()
    .trim()
    .min(1)
    .max(LIMITS.idempotencyKey)
    .optional()
    .describe('Optional idempotency key scoped to MCP_CLIENT_ID'),
};

const askOptionSchema = z.object({
  label: z.string().trim().min(1).max(LIMITS.optionLabel),
  description: z.string().trim().max(LIMITS.optionDescription).optional(),
});

const askQuestionSchema = z.object({
  id: z.string().trim().min(1).max(LIMITS.questionId).optional(),
  header: z.string().trim().min(1).max(LIMITS.header).optional(),
  question: z.string().trim().min(1).max(LIMITS.question),
  options: z.array(askOptionSchema).min(1).max(LIMITS.options),
  multi_select: z.boolean().optional(),
  allow_custom_answer: z.boolean().optional(),
  required: z.boolean().optional(),
});

const compareSideSchema = z.object({
  label: z.string().trim().min(1).max(LIMITS.optionLabel),
  description: z.string().trim().max(LIMITS.optionDescription).optional(),
  path: z.string().trim().min(1).describe('Local raster image path inside MCP_MEDIA_ROOT'),
});

function logError(context, err) {
  const detail = maskLog(err?.message || err?.code || err?.name || 'error');
  process.stderr.write(`[t3-swipe-mcp] ${context}: ${detail}\n`);
}

function logInfo(message) {
  process.stderr.write(`[t3-swipe-mcp] ${maskLog(message)}\n`);
}

function jsonOk(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function jsonErr(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: maskLog(message) }],
  };
}

function resolveDedupeKey(clientId, idempotencyKey) {
  return idempotencyKey
    ? deriveDedupeKey(clientId, idempotencyKey)
    : deriveAutoDedupeKey(clientId, randomUUID());
}

function truncateHeader(text) {
  const clean = text.trim();
  if (clean.length <= LIMITS.header) return clean;
  return `${clean.slice(0, LIMITS.header - 3)}...`;
}

function buildBaseEvent({ dedupeKey, title, summary, project, branch, url, status, interaction }) {
  return {
    dedupe_key: dedupeKey,
    title,
    summary,
    project,
    branch: branch ?? '',
    status,
    url: validateUrl(url),
    created_at: new Date().toISOString(),
    interaction,
  };
}

function enqueueResponse(result) {
  return jsonOk({
    duplicate: !result.created,
    ...formatStatusResponse(result),
  });
}

export function createSwipeMcpServer({
  outbox,
  clientId = normalizeClientId(process.env.MCP_CLIENT_ID),
  mediaRoot = process.env.MCP_MEDIA_ROOT,
} = {}) {
  if (!outbox) throw new Error('outbox instance is required');
  const stateDir = outbox.stateDir || defaultStateDir();
  const ns = normalizeClientId(clientId);
  const mediaGuide = mediaRoot
    ? ' Place the files under ' + resolve(mediaRoot) + ' and provide relative paths.'
    : ' Configure MCP_MEDIA_ROOT before attaching files.';

  const server = new McpServer({
    name: 't3-swipe',
    version: '0.1.0',
  });

  const maybeReplay = (idempotencyKey) => {
    if (!idempotencyKey) return null;
    const dedupeKey = deriveDedupeKey(ns, idempotencyKey);
    const existing = outbox.getStatus({ clientId: ns, dedupeKey });
    if (!existing) return null;
    return jsonOk({ duplicate: true, ...formatStatusResponse(existing) });
  };

  server.registerTool(
    'swipe_ask',
    {
      title: 'Ask user via T3 Swipe',
      description:
        'Queue a non-blocking decision or choice card with 1-12 questions and optional custom/multi-select answers. Poll swipe_status with the returned id.',
      inputSchema: {
        ...commonFields,
        type: z.enum(['decision', 'choice']).optional(),
        questions: z.array(askQuestionSchema).min(1).max(LIMITS.questions),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const replay = maybeReplay(args.idempotency_key);
        if (replay) return replay;

        const inferredType =
          args.type !== 'choice' &&
          args.questions.length === 1 &&
          !args.questions[0].multi_select &&
          args.questions[0].options.length === 2
            ? 'decision'
            : 'choice';
        const dedupeKey = resolveDedupeKey(ns, args.idempotency_key);
        const questions = args.questions.map((q, i) => ({
          id: q.id ?? `q${i + 1}`,
          header: q.header ?? truncateHeader(args.title),
          question: q.question,
          options: q.options.map((opt) => ({
            label: opt.label,
            description: opt.description ?? '',
          })),
          multiSelect: q.multi_select ?? false,
          allowCustomAnswer: q.allow_custom_answer ?? true,
          required: q.required ?? true,
        }));

        const event = buildBaseEvent({
          dedupeKey,
          title: args.title,
          summary: args.summary,
          project: args.project,
          branch: args.branch,
          url: args.url,
          status: 'pending_question',
          interaction: { source: 'mcp', type: inferredType, questions },
        });
        const res = outbox.enqueue({
          clientId: ns,
          idempotencyKey: args.idempotency_key ?? null,
          event,
          media: [],
        });
        logInfo(`queued ${inferredType} id=${dedupeKey.slice(0, 8)} dup=${!res.created}`);
        return enqueueResponse(res);
      } catch (err) {
        logError('swipe_ask', err);
        return jsonErr(err?.message || 'Failed to queue question');
      }
    },
  );

  server.registerTool(
    'swipe_compare',
    {
      title: 'Compare two screenshots via T3 Swipe',
      description:
        'Queue a non-blocking side-by-side comparison card with two local raster screenshots (PNG/JPEG/WebP) from MCP_MEDIA_ROOT.' +
        mediaGuide,
      inputSchema: {
        ...commonFields,
        header: z.string().trim().min(1).max(LIMITS.header).optional(),
        question: z.string().trim().min(1).max(LIMITS.question).optional(),
        left: compareSideSchema,
        right: compareSideSchema,
        multi_select: z.boolean().optional(),
        allow_custom_answer: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const replay = maybeReplay(args.idempotency_key);
        if (replay) return replay;

        const media = loadAttachments([args.left.path, args.right.path], mediaRoot, stateDir);
        const dedupeKey = resolveDedupeKey(ns, args.idempotency_key);
        const event = buildBaseEvent({
          dedupeKey,
          title: args.title,
          summary: args.summary,
          project: args.project,
          branch: args.branch,
          url: args.url,
          status: 'pending_question',
          interaction: {
            source: 'mcp',
            type: 'compare',
            questions: [
              {
                id: 'compare',
                header: args.header ?? 'Compare',
                question: args.question ?? 'Which version should be used?',
                options: [
                  {
                    label: args.left.label,
                    description: args.left.description ?? '',
                    mediaIndex: 0,
                  },
                  {
                    label: args.right.label,
                    description: args.right.description ?? '',
                    mediaIndex: 1,
                  },
                ],
                multiSelect: args.multi_select ?? false,
                allowCustomAnswer: args.allow_custom_answer ?? true,
                required: true,
              },
            ],
            gallery: [0, 1],
          },
        });
        const res = outbox.enqueue({
          clientId: ns,
          idempotencyKey: args.idempotency_key ?? null,
          event,
          media,
        });
        logInfo(`queued compare id=${dedupeKey.slice(0, 8)} dup=${!res.created}`);
        return enqueueResponse(res);
      } catch (err) {
        logError('swipe_compare', err);
        return jsonErr(err?.message || 'Failed to queue comparison');
      }
    },
  );

  server.registerTool(
    'swipe_review',
    {
      title: 'Review screenshots via T3 Swipe',
      description:
        'Queue a non-blocking visual review card with 1-6 local raster screenshots (PNG/JPEG/WebP) from MCP_MEDIA_ROOT for approve or request-changes with optional comment.' +
        mediaGuide,
      inputSchema: {
        ...commonFields,
        header: z.string().trim().min(1).max(LIMITS.header).optional(),
        question: z.string().trim().min(1).max(LIMITS.question).optional(),
        approve_label: z.string().trim().min(1).max(LIMITS.optionLabel).optional(),
        changes_label: z.string().trim().min(1).max(LIMITS.optionLabel).optional(),
        allow_custom_answer: z.boolean().optional(),
        screenshots: z
          .array(z.string().trim().min(1))
          .min(1)
          .max(LIMITS.mediaCount)
          .describe('1-6 local raster image paths inside MCP_MEDIA_ROOT'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const replay = maybeReplay(args.idempotency_key);
        if (replay) return replay;

        const media = loadAttachments(args.screenshots, mediaRoot, stateDir);
        const dedupeKey = resolveDedupeKey(ns, args.idempotency_key);
        const event = buildBaseEvent({
          dedupeKey,
          title: args.title,
          summary: args.summary,
          project: args.project,
          branch: args.branch,
          url: args.url,
          status: 'pending_question',
          interaction: {
            source: 'mcp',
            type: 'review',
            questions: [
              {
                id: 'review',
                header: args.header ?? 'Review',
                question: args.question ?? 'Approve these screenshots or request changes?',
                options: [
                  {
                    label: args.approve_label ?? 'Approve',
                    description: 'Approve as shown',
                  },
                  {
                    label: args.changes_label ?? 'Request changes',
                    description: 'Request changes with a comment',
                  },
                ],
                multiSelect: false,
                allowCustomAnswer: args.allow_custom_answer ?? true,
                required: true,
              },
            ],
            gallery: media.map((_, idx) => idx),
          },
        });
        const res = outbox.enqueue({
          clientId: ns,
          idempotencyKey: args.idempotency_key ?? null,
          event,
          media,
        });
        logInfo(`queued review id=${dedupeKey.slice(0, 8)} dup=${!res.created}`);
        return enqueueResponse(res);
      } catch (err) {
        logError('swipe_review', err);
        return jsonErr(err?.message || 'Failed to queue review');
      }
    },
  );

  server.registerTool(
    'swipe_notify',
    {
      title: 'Send info card via T3 Swipe',
      description: 'Queue a non-blocking informational card requiring no answer.',
      inputSchema: { ...commonFields },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        const replay = maybeReplay(args.idempotency_key);
        if (replay) return replay;

        const dedupeKey = resolveDedupeKey(ns, args.idempotency_key);
        const event = buildBaseEvent({
          dedupeKey,
          title: args.title,
          summary: args.summary,
          project: args.project,
          branch: args.branch,
          url: args.url,
          status: 'turn_completed',
          interaction: { source: 'mcp', type: 'info', questions: [] },
        });
        const res = outbox.enqueue({
          clientId: ns,
          idempotencyKey: args.idempotency_key ?? null,
          event,
          media: [],
        });
        logInfo(`queued info id=${dedupeKey.slice(0, 8)} dup=${!res.created}`);
        return enqueueResponse(res);
      } catch (err) {
        logError('swipe_notify', err);
        return jsonErr(err?.message || 'Failed to queue notification');
      }
    },
  );

  server.registerTool(
    'swipe_status',
    {
      title: 'Check T3 Swipe card status',
      description:
        'Look up a queued card by id (64-hex dedupe_key) or idempotency_key within this client namespace and return selected labels, custom answers, and note.',
      inputSchema: {
        id: z.string().trim().regex(HEX64_RE).optional(),
        idempotency_key: z.string().trim().min(1).max(LIMITS.idempotencyKey).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      try {
        if (!args.id && !args.idempotency_key) {
          return jsonErr('Provide id or idempotency_key');
        }
        let dedupeKey = args.id;
        if (args.idempotency_key) {
          const derived = deriveDedupeKey(ns, args.idempotency_key);
          if (dedupeKey && dedupeKey !== derived) {
            return jsonErr('id does not match idempotency_key in this client namespace');
          }
          dedupeKey = derived;
        }
        const status = outbox.getStatus({ clientId: ns, dedupeKey });
        if (!status) {
          return jsonErr('Card not found');
        }
        return jsonOk(formatStatusResponse(status));
      } catch (err) {
        logError('swipe_status', err);
        return jsonErr(err?.message || 'Failed to read status');
      }
    },
  );

  return server;
}

async function main() {
  process.umask(0o077);
  const stateDir = defaultStateDir();
  const clientId = normalizeClientId(process.env.MCP_CLIENT_ID);
  const outbox = openOutbox(stateDir);
  const server = createSwipeMcpServer({
    outbox,
    clientId,
    mediaRoot: process.env.MCP_MEDIA_ROOT,
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.close();
    } catch {
      // Ignore shutdown error.
    }
    try {
      outbox.close();
    } catch {
      // Ignore close error.
    }
  };

  process.once('SIGINT', () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0));
  });

  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void shutdown();
  };
  await server.connect(transport);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    logError('startup', err);
    process.exit(1);
  });
}
