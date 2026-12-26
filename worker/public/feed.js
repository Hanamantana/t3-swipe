import { guidance, prState, recoveryKind } from './attention.js';
import { webLink, isT3Link } from './thread-links.js';
import { mountDecision } from './decisions.js';
import { localize, language, t } from './i18n.js';
import { renderMarkdown } from './markdown.js';

const TOKEN_STORAGE_KEY = 't3_swipe_token';

const STATUS_META = {
  turn_completed: { label: t('done'), tone: 'done' },
  pending_question: { label: t('question'), tone: 'question' },
  pr_ready: { label: t('pr'), tone: 'pr' },
  error: { label: t('error'), tone: 'error' },
};

const STATUS_ORDER = ['pending_question', 'pr_ready', 'error', 'turn_completed'];

const DELIVERY_META = {
  queued: { label: t('queued'), detail: t('waiting'), tone: 'warning' },
  delivered: { label: t('delivered'), detail: t('sent'), tone: 'success' },
  dry_run: { label: t('dryRun'), detail: t('dryDetail'), tone: 'info' },
  skipped: { label: t('skipped'), detail: t('skipDetail'), tone: 'neutral' },
  failed: { label: t('failed'), detail: t('checkThread'), tone: 'error' },
  uncertain: { label: t('uncertain'), detail: t('uncertainDetail'), tone: 'warning' },
};

const COMPLETED_DELIVERIES = new Set(['delivered', 'dry_run', 'skipped']);
const LOCKED_DELIVERIES = new Set(Object.keys(DELIVERY_META));
const PRIORITY_REASONS = {
  urgent: 'reasonUrgent',
  blocked: 'reasonBlocked',
  risk: 'reasonRisk',
  review: 'reasonReview',
  routine: 'reasonRoutine',
  question: 'reasonQuestion',
  error: 'reasonError',
};
const PRIORITY_SOURCES = new Set(['decisions', 'chat', 'fallback']);
const MODEL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9.:_+/@-]{0,149}$/;
const QUICK_CHIPS = [t('continue'), t('diff'), t('test'), t('stop')];
const SVG_NS = 'http://www.w3.org/2000/svg';

const PALETTES = {
  turn_completed: ['#0c1721', '#142a33', '#1c3b42', '#0f2128', '#07090d', '#7ad3b0'],
  pending_question: ['#1b1610', '#2e2414', '#403119', '#241b11', '#07090d', '#f0b429'],
  pr_ready: ['#0c1524', '#162a45', '#213c60', '#112036', '#07090d', '#7eb6ff'],
  error: ['#1d1115', '#341920', '#48222a', '#241217', '#07090d', '#f07474'],
};

const state = {
  events: [],
  projects: [],
  activeEventId: null,
  filters: defaultFilters(),
  initialLoadDone: false,
  hiddenCompletedIds: new Set(),
  deferred: new Map(),
  decisionsOnly: false,
  sessionDecisions: new Map(), // eventId -> { delivery, kind, text, at }
  inFlightIds: new Set(),
  activeCommentEventId: null,
  authRequired: false,
  feedRequest: null,
  feedSnapshot: null,
  historyRequestId: 0,
  toastTimers: new Set(),
  cardRefs: new Map(), // eventId -> { root, gestureLayer, mediaEl, ... }
};

const dom = {
  topbar: document.getElementById('topbar'),
  modes: document.getElementById('feed-modes'),
  allMode: document.getElementById('mode-all'),
  decisionMode: document.getElementById('mode-decisions'),
  pendingCount: document.getElementById('mode-count'),
  filterToggle: document.getElementById('filter-toggle'),
  filterCount: document.getElementById('filter-count'),
  positionCounter: document.getElementById('position-counter'),
  refreshButton: document.getElementById('refresh-button'),
  feed: document.getElementById('feed'),
  loadingScreen: document.getElementById('loading-screen'),
  authScreen: document.getElementById('auth-screen'),
  authForm: document.getElementById('auth-form'),
  passcodeInput: document.getElementById('passcode-input'),
  authError: document.getElementById('auth-error'),
  authSubmit: document.getElementById('auth-submit'),
  emptyScreen: document.getElementById('empty-screen'),
  emptyTitle: document.getElementById('empty-title'),
  emptyCopy: document.getElementById('empty-copy'),
  emptyPrimary: document.getElementById('empty-primary'),
  emptySecondary: document.getElementById('empty-secondary'),
  errorScreen: document.getElementById('error-screen'),
  errorCopy: document.getElementById('error-copy'),
  retryButton: document.getElementById('retry-button'),
  toastRegion: document.getElementById('toast-region'),
  srAnnouncer: document.getElementById('sr-announcer'),
  filterDialog: document.getElementById('filter-dialog'),
  filterClose: document.getElementById('filter-close'),
  filterReset: document.getElementById('filter-reset'),
  filterApply: document.getElementById('filter-apply'),
  statusOptions: document.getElementById('status-options'),
  projectFilter: document.getElementById('project-filter'),
  showCompletedToggle: document.getElementById('show-completed-toggle'),
  settings: document.getElementById('settings-dialog'),
  reader: document.getElementById('reader'),
  readerTitle: document.getElementById('reader-title'),
  readerContent: document.getElementById('reader-content'),
  readerClose: document.getElementById('reader-close'),
  historyDialog: document.getElementById('history-dialog'),
  historyTitle: document.getElementById('history-title'),
  historyContent: document.getElementById('history-content'),
  historyClose: document.getElementById('history-close'),
  signoutRow: document.getElementById('signout-row'),
  signoutButton: document.getElementById('signout-button'),
  commentDialog: document.getElementById('comment-dialog'),
  commentClose: document.getElementById('comment-close'),
  commentCancel: document.getElementById('comment-cancel'),
  commentForm: document.getElementById('comment-form'),
  commentDialogTitle: document.getElementById('comment-dialog-title'),
  commentTarget: document.getElementById('comment-target'),
  commentHint: document.getElementById('comment-hint'),
  quickChips: document.getElementById('quick-chips'),
  commentInputLabel: document.getElementById('comment-input-label'),
  commentInput: document.getElementById('comment-input'),
  commentError: document.getElementById('comment-error'),
  commentSubmit: document.getElementById('comment-submit'),
};

/* ---------- Utility helpers ---------- */

function getStoredToken() {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredToken(token) {
  state.feedSnapshot = null;
  state.feedRequest?.abort();
  state.feedRequest = null;
  try {
    if (token) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

function makeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function safeRelativeMediaUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, window.location.origin);
    if (resolved.origin !== window.location.origin) return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}

function hashString(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function makeRng(seed) {
  let s = seed || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 45) return t('now');
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return language === 'en' ? `${diffMin}m ago` : `${diffMin} мин назад`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return language === 'en' ? `${diffHours}h ago` : `${diffHours} ч назад`;
  if (diffHours < 48) return t('yesterday');
  try {
    return new Intl.DateTimeFormat(language, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function pluralRu(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

function createIcon(name, size = 20) {
  const svg = createSvgElement('svg', {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });

  if (name === 'close') {
    svg.append(
      createSvgElement('line', { x1: 18, y1: 6, x2: 6, y2: 18 }),
      createSvgElement('line', { x1: 6, y1: 6, x2: 18, y2: 18 }),
    );
  } else if (name === 'check') {
    svg.append(createSvgElement('polyline', { points: '20 6 9 17 4 12' }));
  } else if (name === 'message-sent') {
    svg.append(createSvgElement('path', {d:'M21 12a9 9 0 0 1-12 8.5L3 22l1.5-6A9 9 0 1 1 21 12ZM8 12l3 3 5-6'}));
  } else if (name === 'trial') {
    svg.append(createSvgElement('path', {d:'M9 3h6M10 3v6l-6 10q-1 2 2 2h12q3 0 2-2L14 9V3M7 14h10'}));
  } else if (name === 'unknown') {
    svg.append(createSvgElement('path', {d:'M7 8a5 5 0 1 1 8 4c-2 1.5-3 2-3 4M12 20h.01'}));
  } else if (name === 'warning') {
    svg.append(createSvgElement('path', {d:'M12 5v9M12 19h.01'}));
  } else if (name === 'left' || name === 'right') {
    svg.append(createSvgElement('path', {d:name==='left'?'M20 12H4m7-7-7 7 7 7':'M4 12h16m-7-7 7 7-7 7'}));
  } else if (name === 'review') {
    svg.append(createSvgElement('path',{d:'M2 12Q12 -3 22 12Q12 27 2 12Z'}),createSvgElement('circle',{cx:12,cy:12,r:3}));
  } else if (name === 'info') {
    svg.append(createSvgElement('circle',{cx:12,cy:12,r:9}),createSvgElement('path',{d:'M12 11v5M12 8h.01'}));
  } else if (name === 'edit') {
    svg.append(createSvgElement('path', {d:'M4 20h4L20 8l-4-4L4 16zM13 7l4 4'}));
  } else if (name === 'comment') {
    svg.append(
      createSvgElement('path', {
        d: 'M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z',
      }),
    );
  } else if (name === 'reply') {
    svg.append(
      createSvgElement('polyline', { points: '9 17 4 12 9 7' }),
      createSvgElement('path', { d: 'M20 18v-2a4 4 0 0 0-4-4H4' }),
    );
  } else if (name === 'external') {
    svg.append(
      createSvgElement('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
      createSvgElement('polyline', { points: '15 3 21 3 21 9' }),
      createSvgElement('line', { x1: 10, y1: 14, x2: 21, y2: 3 }),
    );
  } else if (name === 'clock') {
    svg.append(
      createSvgElement('circle', { cx: 12, cy: 12, r: 9 }),
      createSvgElement('polyline', { points: '12 7 12 12 15.5 14' }),
    );
  } else if (name === 'alert') {
    svg.append(
      createSvgElement('circle', { cx: 12, cy: 12, r: 9 }),
      createSvgElement('line', { x1: 12, y1: 8, x2: 12, y2: 12.5 }),
      createSvgElement('line', { x1: 12, y1: 16, x2: 12.01, y2: 16 }),
    );
  }

  return svg;
}

function buildTopoFallbackSvg(event) {
  const palette = PALETTES[event.status] || PALETTES.turn_completed;
  const rng = makeRng(hashString(`${event.id}:${event.project}:${event.status}`));
  const svg = createSvgElement('svg', {
    class: 'card-topo-fallback',
    viewBox: '0 0 430 820',
    preserveAspectRatio: 'xMidYMid slice',
    'aria-hidden': 'true',
  });

  const gradId = `topo-${hashString(String(event.id)).toString(36)}`;
  const defs = createSvgElement('defs');
  const grad = createSvgElement('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0.2', y2: '1' });
  grad.append(
    createSvgElement('stop', { offset: '0%', 'stop-color': palette[0] }),
    createSvgElement('stop', { offset: '55%', 'stop-color': palette[1] }),
    createSvgElement('stop', { offset: '100%', 'stop-color': palette[4] }),
  );
  defs.append(grad);
  svg.append(defs);

  svg.append(createSvgElement('rect', { width: 430, height: 820, fill: `url(#${gradId})` }));

  const contourGroup = createSvgElement('g', {
    fill: 'none',
    stroke: palette[5],
    'stroke-width': 1.2,
  });
  for (let i = 0; i < 9; i += 1) {
    const baseY = 95 + i * 34;
    const amp = 18 + rng() * 32;
    const shift = rng() * 430;
    const d = `M -30 ${baseY} C ${90 + shift * 0.15} ${baseY - amp}, ${210} ${baseY + amp}, 460 ${baseY - (rng() - 0.5) * 44}`;
    contourGroup.append(createSvgElement('path', { d, 'stroke-opacity': (0.08 + i * 0.018).toFixed(3) }));
  }
  svg.append(contourGroup);

  const layers = [
    { y: 310, color: palette[2], opacity: 0.9 },
    { y: 405, color: palette[1], opacity: 0.95 },
    { y: 505, color: palette[3], opacity: 0.98 },
    { y: 610, color: palette[4], opacity: 1 },
  ];

  layers.forEach((layer, idx) => {
    const p1 = layer.y + (rng() - 0.5) * 80;
    const p2 = layer.y - 30 - rng() * 75;
    const p3 = layer.y + (rng() - 0.5) * 65;
    const p4 = layer.y - 10 + (rng() - 0.5) * 65;
    const d = `M -20 ${p1} C 85 ${p2}, 185 ${p3}, 280 ${p2 + 12} C 350 ${p3 - 20}, 395 ${p4}, 455 ${p1 + 24} L 455 840 L -20 840 Z`;
    svg.append(createSvgElement('path', { d, fill: layer.color, 'fill-opacity': layer.opacity }));
    if (idx < 3) {
      const crest = `M -20 ${p1} C 85 ${p2}, 185 ${p3}, 280 ${p2 + 12} C 350 ${p3 - 20}, 395 ${p4}, 455 ${p1 + 24}`;
      svg.append(
        createSvgElement('path', {
          d: crest,
          fill: 'none',
          stroke: palette[5],
          'stroke-opacity': (0.28 - idx * 0.05).toFixed(2),
          'stroke-width': 1.4,
        }),
      );
    }
  });

  return svg;
}

/* ---------- Announcements & toasts ---------- */

function announce(message) {
  dom.srAnnouncer.textContent = '';
  requestAnimationFrame(() => {
    dom.srAnnouncer.textContent = message;
  });
}

function showToast(message, tone = 'neutral') {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.tone = tone;
  toast.textContent = message;
  dom.toastRegion.append(toast);

  const timer = window.setTimeout(() => {
    toast.remove();
    state.toastTimers.delete(timer);
  }, 3200);
  state.toastTimers.add(timer);
  announce(message);
}

/* ---------- API layer ---------- */

function buildAuthHeaders(extra = {}) {
  const headers = { ...extra };
  const token = getStoredToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function apiGetEvents(previous, signal) {
  const headers = buildAuthHeaders({ Accept: 'application/json' });
  if (previous) {
    headers['If-None-Match'] = previous.etag;
    headers['X-T3-Delta'] = '1';
  }
  const response = await fetch('/api/events', {
    method: 'GET',
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });

  if (response.status === 304 && previous) return previous;
  if (response.status === 401) {
    const err = new Error('UNAUTHORIZED');
    err.status = 401;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`HTTP_${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  if (!data || !Array.isArray(data.events)) {
    throw new Error('INVALID_PAYLOAD');
  }
  // Deltas are the complete ordered list. IDs refer only to the last server
  // snapshot, never to locally hidden or optimistically updated cards.
  const known = new Map(previous?.events.map((event) => [event.id, event]));
  const events = data.events.map((event) => {
    if (typeof event !== 'string') return normalizeEvent(event);
    if (!previous) throw new Error('INVALID_PAYLOAD');
    return known.get(event);
  });
  if (events.includes(undefined)) return apiGetEvents(null, signal);
  return { events: events.filter((event) => event.id), etag: response.headers.get('ETag') };
}

async function apiGetHistory(eventId) {
  const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/history`, {
    method: 'GET',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
    credentials: 'same-origin',
    cache: 'no-store',
  });

  if (response.status === 401) {
    const err = new Error('UNAUTHORIZED');
    err.status = 401;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`HTTP_${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  if (!data || !Array.isArray(data.events)) {
    throw new Error('INVALID_PAYLOAD');
  }
  return data.events;
}

async function apiPostAction({ eventId, kind, text, answer }) {
  const body = {
    event_id: eventId,
    kind,
    id: makeUuid(),
  };
  if (kind === 'comment') {
    body.text = text;
  } else if (kind === 'answer') {
    body.answer=answer;
  }

  const response = await fetch('/api/actions', {
    method: 'POST',
    headers: buildAuthHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(body),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.status === 401) {
    const err = new Error('UNAUTHORIZED');
    err.status = 401;
    throw err;
  }

  if (response.status === 409) {
    const err = new Error('CONFLICT');
    err.status = 409;
    err.payload = payload;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(`HTTP_${response.status}`);
    err.status = response.status;
    err.payload = payload;
    throw err;
  }

  return payload && typeof payload === 'object' ? payload : { delivery: 'queued' };
}

/* ---------- Data & visibility ---------- */

function normalizePriority(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.score !== 'number' || !Number.isFinite(raw.score)) return null;
  const score = Math.max(0, Math.min(100, Math.round(raw.score)));
  const source = typeof raw.source === 'string' && PRIORITY_SOURCES.has(raw.source) ? raw.source : null;
  const confidence =
    typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? raw.confidence : null;
  const reason =
    typeof raw.reason === 'string' && Object.hasOwn(PRIORITY_REASONS, raw.reason) ? raw.reason : null;
  return { score, source, confidence, reason, nextAction: raw.nextAction,
    actionConfidence: Number.isFinite(raw.actionConfidence) ? raw.actionConfidence : 0 };
}

function normalizeEvent(raw) {
  const status = Object.hasOwn(STATUS_META, raw?.status) ? raw.status : 'turn_completed';
  const delivery = raw?.delivery && Object.hasOwn(DELIVERY_META, raw.delivery) ? raw.delivery : null;
  const rawProject = typeof raw?.project === 'string' ? raw.project.trim() : '';
  const historyCount =
    Number.isInteger(raw?.historyCount) && raw.historyCount > 0 ? raw.historyCount : 0;
  return {
    id: String(raw?.id ?? ''),
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : t('untitled'),
    project: rawProject || t('project'),
    rawProject,
    branch: typeof raw?.branch === 'string' ? raw.branch.trim() : '',
    status,
    summary: typeof raw?.summary === 'string' ? raw.summary.trim() : '',
    url: webLink(raw?.url),
    created_at: typeof raw?.created_at === 'string' ? raw.created_at : '',
    subtitle: typeof raw?.subtitle === 'string' ? raw.subtitle : '',
    decisionKind: raw?.decision_kind,
    recovery: raw?.recovery || null,
    interaction: raw?.interaction || null,
    review: raw?.review || null,
    priority: normalizePriority(raw?.priority),
    historyCount,
    media_urls: Array.isArray(raw?.media_urls) ? raw.media_urls.map(safeRelativeMediaUrl) : [],
    media_url: safeRelativeMediaUrl(raw?.media_url),
    delivery,
  };
}

function getEffectiveDelivery(event) {
  const local = state.sessionDecisions.get(event.id);
  if (local) {
    // Preserve local queued/completed feedback if server lags on refresh
    if (!event.delivery) {
      return local.delivery;
    }
  }
  return event.delivery;
}

function getEffectiveDecisionDetail(event) {
  const local = state.sessionDecisions.get(event.id);
  if (local && local.kind === 'comment' && local.text) {
    return `«${local.text}»`;
  }
  const delivery = getEffectiveDelivery(event);
  if (delivery === 'delivered' && (local?.kind || event.decisionKind) === 'approve') return t('settledDetail');
  return delivery ? DELIVERY_META[delivery].detail : '';
}

function getHiddenCompletedCount() {
  let count = 0;
  for (const event of state.events) {
    if (state.hiddenCompletedIds.has(event.id)) {
      count += 1;
    }
  }
  return count;
}

function needsDecision(event) {
  return event.status === 'pending_question' && !getEffectiveDelivery(event);
}

function binaryOptions(event) {
  const data = event.interaction;
  if (!data || !['decision', 'compare'].includes(data.type)) return null;
  const [q] = data.questions;
  return data.questions.length === 1 && !q.multiSelect && q.options.length===2 ? q.options : null;
}

function getVisibleEvents(filters = state.filters) {
  const visible = state.events.filter((event) => {
    if (state.decisionsOnly && !needsDecision(event)) return false;
    if (!filters.showCompleted && state.hiddenCompletedIds.has(event.id)) {
      return false;
    }
    if (filters.project !== 'all' && event.project !== filters.project) {
      return false;
    }
    if (filters.status !== 'all' && event.status !== filters.status) {
      return false;
    }
    return true;
  });
  if (state.deferred.size) {
    visible.sort((a,b) => (state.deferred.get(a.id) || 0) - (state.deferred.get(b.id) || 0));
  }
  return visible;
}

function deferCard(id) {
  const cards = getVisibleEvents();
  const index = cards.findIndex(card => card.id === id);
  const next = cards[index + 1] || cards[0];
  if (!next || next.id === id) return;
  state.deferred.delete(id);
  state.deferred.set(id, Math.max(0, ...state.deferred.values()) + 1);
  state.activeEventId = next.id;
  reconcileFeed();
  dom.feed.focus({preventScroll:true});
  showToast(t('deferred'), 'neutral');
}

function activeFilterCount() {
  let count = 0;
  if (state.filters.project !== 'all') count += 1;
  if (state.filters.status !== 'all') count += 1;
  if (state.filters.showCompleted) count += 1;
  return count;
}

/* ---------- Screen state management ---------- */

function showScreen(mode) {
  dom.loadingScreen.hidden = mode !== 'loading';
  dom.authScreen.hidden = mode !== 'auth';
  dom.emptyScreen.hidden = mode !== 'empty';
  dom.errorScreen.hidden = mode !== 'error';
  dom.feed.hidden = mode !== 'feed';
  dom.topbar.hidden = mode === 'auth';
  dom.modes.hidden = !['empty','feed'].includes(mode) || (!state.decisionsOnly && !state.events.some(e=>e.interaction && needsDecision(e)));
  dom.signoutRow.hidden = !getStoredToken();
}

function updateTopbar(visibleEvents) {
  dom.pendingCount.textContent=state.events.filter(needsDecision).length;
  dom.allMode.setAttribute('aria-pressed',String(!state.decisionsOnly));
  dom.decisionMode.setAttribute('aria-pressed',String(state.decisionsOnly));
  const count = activeFilterCount();
  dom.filterCount.hidden = count === 0;
  dom.filterCount.textContent = String(count);

  if (visibleEvents.length === 0) {
    dom.positionCounter.hidden = true;
    return;
  }

  let idx = visibleEvents.findIndex((e) => e.id === state.activeEventId);
  if (idx < 0) idx = 0;
  dom.positionCounter.hidden = false;
  dom.positionCounter.textContent = `${idx + 1} / ${visibleEvents.length}`;
}

function updateEmptyState() {
  const hasFilters = state.filters.project !== 'all' || state.filters.status !== 'all';
  const hiddenCount = getHiddenCompletedCount();

  if (state.decisionsOnly && !hasFilters) {
    dom.emptyTitle.textContent = t('caughtUp');
    dom.emptyCopy.textContent = t('noPending');
    dom.emptyPrimary.textContent = t('allEvents');
    dom.emptyPrimary.dataset.action = 'reset';
    dom.emptySecondary.hidden = true;
  } else if (hasFilters) {
    dom.emptyTitle.textContent = t('noMatches');
    dom.emptyCopy.textContent = t('clearToSee');
    dom.emptyPrimary.textContent = t('resetFilters');
    dom.emptyPrimary.dataset.action = 'reset';
    dom.emptySecondary.hidden = hiddenCount === 0 || state.filters.showCompleted;
    dom.emptySecondary.textContent = t('showCompleted');
  } else if (hiddenCount > 0) {
    const noun = pluralRu(hiddenCount, 'завершённое событие', 'завершённых события', 'завершённых событий');
    dom.emptyTitle.textContent = t('caughtUp');
    dom.emptyCopy.textContent = language === 'en'
      ? `${hiddenCount} reviewed ${hiddenCount === 1 ? 'event' : 'events'} hidden. Refresh to check for new ones.`
      : `Скрыто ${hiddenCount} ${noun}. Обновите ленту, чтобы проверить новые.`;
    dom.emptyPrimary.textContent = t('refresh');
    dom.emptyPrimary.dataset.action = 'refresh';
    dom.emptySecondary.hidden = false;
    dom.emptySecondary.textContent = t('showCompleted');
  } else {
    dom.emptyTitle.textContent = t('emptyFeed');
    dom.emptyCopy.textContent = t('emptyHint');
    dom.emptyPrimary.textContent = t('refresh');
    dom.emptyPrimary.dataset.action = 'refresh';
    dom.emptySecondary.hidden = true;
  }
}

/* ---------- Card rendering & in-place reconciliation ---------- */

function updateDeliveryMark(ref, event, delivery) {
  const kind = state.sessionDecisions.get(event.id)?.kind || event.decisionKind;
  const key = delivery && delivery + '/' + kind + '/' + recoveryKind(event);
  if (key === ref.deliveryKey) return;
  ref.deliveryKey = key;
  ref.deliveryMark?.remove();
  ref.deliveryMark = null;
  if (!delivery) {
    delete ref.gestureLayer.dataset.delivery;
    return;
  }

  const icon = {
    queued: 'clock',
    delivered: kind === 'comment' ? 'message-sent' : 'check',
    skipped: 'close',
    dry_run: 'trial',
    failed: 'warning',
    uncertain: 'unknown',
  }[delivery];
  const label = delivery === 'delivered' && kind === 'approve' ? t('settled')
    : delivery === 'failed' ? t(({approve:'settleFailed',comment:'messageFailed',answer:'answerFailed'})[kind]||'failed')
    : DELIVERY_META[delivery].label;
  const mark = document.createElement('div');
  mark.className = 'delivery-mark';
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', [label, getEffectiveDecisionDetail(event)].filter(Boolean).join('. '));
  mark.title = label;
  mark.dataset.icon = icon;
  mark.append(createIcon(icon, 40));
  if (['failed', 'uncertain', 'dry_run'].includes(delivery)) {
    const caption = document.createElement('span');
    caption.textContent = label;
    if (recoveryKind(event)) {
      const hint=document.createElement('small');
      hint.textContent=t('help_'+recoveryKind(event));
      caption.append(hint);
    }
    mark.append(caption);
  }
  ref.gestureLayer.dataset.delivery = delivery;
  ref.mediaWrap.append(mark);
  ref.deliveryMark = mark;
}

function reviewLine(review) {
  const el=document.createElement('div');
  el.className='review-line';
  const labels=language==='ru' ? {open:'открыт',merged:'влит',closed:'закрыт',passing:'прошли',pending:'идут',failing:'ошибка',approved:'одобрено',changes_requested:'нужны правки',review_required:'нужно ревью'} : {};
  const label = x=>labels[String(x).toLowerCase()] || String(x).replaceAll('_',' ').toLowerCase();
  const parts=[];
  if (review.number) parts.push(`PR #${review.number} ${review.state ? label(review.state) : ''}`);
  if (review.state==='open' && review.mergeability==='conflicting') parts.push(t('mergeConflict'));
  if (review.isDraft) parts.push(t('pr_draft'));
  if (review.checks) parts.push('CI '+label(review.checks));
  if (review.changedFiles!=null) parts.push(language==='ru' ? `${review.changedFiles} ${pluralRu(review.changedFiles,'файл','файла','файлов')}` : `${review.changedFiles} file${review.changedFiles===1?'':'s'}`);
  if (review.additions!=null && review.deletions!=null) parts.push(`+${review.additions} −${review.deletions}`);
  if (review.reviewDecision) parts.push(label(review.reviewDecision));
  if (review.unresolvedComments!=null) parts.push(`${t('unresolved')} ${review.unresolvedComments}`);
  el.textContent=parts.join(' · ');
  return el;
}

const actionIcons = {
  conflict:'alert',changes:'edit',ciFailed:'alert',ciRunning:'clock',error:'alert',
  reply:'comment',answer:'reply',review:'review',fix:'alert',none:'check',
  wait:'clock',info:'info',unknown:'review',
};

function updateGuidance(ref,event) {
  const cue=guidance(event);
  if (ref.cue!==cue) {
    ref.cue=cue;
    ref.guidanceEl.dataset.cue=cue;
    ref.guidanceEl.replaceChildren(createIcon(actionIcons[cue],17),document.createTextNode(t('action_'+cue)));
  }
  const pr=event.review;
  ref.prEl.hidden=!pr?.number;
  if (pr?.number) {
    const state=prState(pr);
    ref.prEl.dataset.state=state;
    ref.prEl.textContent='PR #'+pr.number+' '+t('pr_'+state);
  }
}

function showDetails(event) {
  dom.readerTitle.textContent=event.title;
  const meta=document.createElement('p');
  meta.className='detail-meta';
  const status=event.interaction?.type==='info' ? t('notification') : STATUS_META[event.status].label;
  meta.textContent=[event.project,event.branch,status,formatRelativeTime(event.created_at)].filter(Boolean).join(' · ');
  const details=document.createElement('div');
  details.className='detail-facts';
  details.append(meta);
  if(event.review)details.append(reviewLine(event.review));
  if(event.priority){
    const p=event.priority;
    const priority=document.createElement('span');
    priority.className='priority-meta';
    priority.dataset.reason=p.reason||'';
    const reason=p.reason ? t(PRIORITY_REASONS[p.reason]) : '';
    priority.textContent=[String(p.score),reason].filter(Boolean).join(' · ');
    const source=p.source==='decisions'?'Google Decisions':p.source==='chat'?'Chat API':t('rules');
    const line=document.createElement('div');
    line.append(t('priorityScore')+' ',priority,' · '+source);
    details.append(line);
  }
  const body=document.createElement('div');
  renderMarkdown(body,event.summary);
  dom.readerContent.replaceChildren(details,body);
  dom.reader.showModal();
  dom.reader.scrollTop=0;
}

async function recoverDelivery(event,operation) {
  if (!event?.recovery?.attempt || state.inFlightIds.has(event.id)) return;
  if (operation==='retry' && (event.delivery!=='failed' || !event.recovery.canRetry))return;
  const ref=state.cardRefs.get(event.id);
  if(!ref)return;
  state.inFlightIds.add(event.id);
  updateCardContent(ref,event);
  try {
    const res=await fetch('/api/actions/recover',{
      method:'POST',headers:buildAuthHeaders({'Content-Type':'application/json'}),
      redirect:'error',credentials:'same-origin',
      body:JSON.stringify({operation,attempt:event.recovery.attempt,event_id:event.id})
    });
    if (!res.ok) {
      if(res.status===409) await loadEvents({isRefresh:true,quiet:true});
      throw Error();
    }
    const result=await res.json();
    event.delivery=result.delivery;
    event.recovery=null;
    state.sessionDecisions.delete(event.id);
    if (operation==='dismiss') state.hiddenCompletedIds.add(event.id);
    announce(t(operation==='retry'?'queued':'hidden'));
  } catch {
    showToast(t('recoveryFailed'),'error');
  } finally {
    state.inFlightIds.delete(event.id);
    reconcileFeed();
  }
}

function updateRecovery(ref,event) {
  const problem=recoveryKind(event);
  ref.recoveryDock.hidden=!problem;
  ref.actionDock.hidden=!!problem;
  if (!problem) return;
  const busy=state.inFlightIds.has(event.id);
  ref.hideBtn.disabled=busy;
  ref.retryBtn.disabled=busy;
  ref.retryBtn.hidden=problem!=='failed' || !event.recovery?.canRetry;
  ref.retryBtn.textContent=t(({approve:'retrySettle',comment:'retryMessage',answer:'retryAnswer'})[event.decisionKind]||'retry');
  ref.checkLink.hidden=!event.url || !ref.retryBtn.hidden;
  if(event.url)ref.checkLink.href=event.url;
  ref.skipCueLabel.textContent=t('hideCard');
}

function updateCardContent(ref, event) {
  const { server, recovery } = event;
  const delivery = getEffectiveDelivery(event);
  const busy = state.inFlightIds.has(event.id);
  const local = state.sessionDecisions.get(event.id);

  // A 304 or delta ID reuses the server object. Local actions and recovery
  // can still change the card independently of that snapshot.
  const last = ref.rendered;
  if (
    last &&
    last.server === server &&
    last.delivery === delivery &&
    last.recovery === recovery &&
    last.busy === busy &&
    last.local === local
  ) return;

  const isLocked = busy || (delivery !== null && LOCKED_DELIVERIES.has(delivery));
  const isQuestion = event.status === 'pending_question';
  const isError = event.status === 'error';

  ref.root.dataset.status = event.status;
  ref.root.setAttribute('aria-label', event.title);
  const info=event.interaction?.type==='info';
  updateGuidance(ref,event);

  ref.titleEl.textContent = event.title;
  ref.summaryEl.hidden = !event.summary || event.interaction?.source==='native';
  const preview = event.subtitle || event.summary;
  if (ref.summaryText !== preview) {
    ref.summaryText = preview;
    if (event.subtitle) ref.summaryEl.textContent = preview;
    else renderMarkdown(ref.summaryEl, preview);
    ref.summaryEl.dataset.short = String(Boolean(event.subtitle));
    const clipped = ref.summaryEl.scrollHeight > ref.summaryEl.clientHeight + 1;
    ref.summaryEl.classList.toggle('clipped', clipped);
  }

  if (event.historyCount > 0) {
    ref.historyBtn.hidden = false;
    ref.historyBtn.textContent = `${t('history')} (${event.historyCount})`;
  } else {
    ref.historyBtn.hidden = true;
    ref.historyBtn.textContent = '';
  }

  if (event.url) {
    ref.linkEl.hidden = false;
    ref.linkEl.href = event.url;
    if (isT3Link(event.url)) ref.linkEl.removeAttribute('target');
    else ref.linkEl.target = '_blank';
  } else {
    ref.linkEl.hidden = true;
    ref.linkEl.removeAttribute('href');
  }


  // Refresh swipe reveal cue text
  ref.approveCueLabel.textContent = isQuestion ? t('reply') : isError ? t('comment') : t('settle');

  updateDeliveryMark(ref, event, delivery);

  // Refresh media only if URL changed
  if (ref.currentMediaUrl !== event.media_url && !event.interaction?.gallery?.length) {
    ref.currentMediaUrl = event.media_url;
    if (ref.mediaEl) {
      ref.mediaEl.remove();
      ref.mediaEl = null;
    }
    if (event.media_url) {
      const img = document.createElement('img');
      img.className = 'card-media';
      img.alt = '';
      img.decoding = 'async';
      img.loading = 'lazy';
      img.addEventListener('load', () => {
        img.classList.add('is-loaded');
      });
      img.addEventListener('error', () => {
        img.remove();
        if (ref.mediaEl === img) ref.mediaEl = null;
      });
      if (getStoredToken()) {
        const observer = new IntersectionObserver(([entry]) => {
          if (!entry.isIntersecting) return;
          observer.disconnect();
          fetch(event.media_url, {headers:buildAuthHeaders(),redirect:'error'})
            .then(response => {
              if (!response.ok) throw new Error('media');
              return response.blob();
            })
            .then(blob => {
              if (!img.isConnected) return;
              const url = URL.createObjectURL(blob);
              const release = () => URL.revokeObjectURL(url);
              img.addEventListener('load',release,{once:true});
              img.addEventListener('error',release,{once:true});
              img.src = url;
            }).catch(()=>img.remove());
        }, {rootMargin:'100%'});
        observer.observe(img);
      } else {
        img.src = event.media_url;
      }
      ref.mediaWrap.append(img);
      ref.mediaEl = img;
    }
  }

  // Action dock state
  ref.skipBtn.disabled = isLocked;
  ref.primaryBtn.disabled = isLocked;
  ref.commentBtn.disabled = isLocked;

  ref.primaryBtn.dataset.mode = isQuestion ? 'answer' : 'approve';
  ref.primaryLabel.textContent = isLocked
    ? delivery
      ? DELIVERY_META[delivery].label
      : t('sending')
    : ref.approveCueLabel.textContent;

  ref.primaryBtn.title = ref.primaryLabel.textContent;
  if (info) {
    ref.commentBtn.hidden=true;
    ref.skipBtn.hidden=true;
    if (!isLocked) ref.primaryLabel.textContent = ref.primaryBtn.title = t('dismiss');
    ref.approveCueLabel.textContent=t('dismiss');
    ref.skipCueLabel.textContent=t('dismiss');
  }
  const choices=binaryOptions(event);
  if (choices) {
    ref.approveCueLabel.textContent=choices[1].label;
    ref.skipCueLabel.textContent=choices[0].label;
    ref.skipBtn.title=choices[0].label;
    ref.skipBtn.setAttribute('aria-label', choices[0].label);
    if (!isLocked) ref.primaryLabel.textContent=ref.primaryBtn.title=choices[1].label;
  } else if(event.interaction && isQuestion) {
    ref.skipBtn.title=t('later');
    ref.skipBtn.setAttribute('aria-label',t('later'));
    ref.skipCueLabel.textContent=t('later');
    ref.skipBtn.hidden=true;
  }
  if (ref.decision && !busy) ref.decision.setLocked(isLocked);
  ref.laterBtn.disabled = isLocked;
  const nextIcon = choices ? 'right' : isQuestion ? 'reply' : isError ? 'comment' : 'check';
  if (ref.primaryIconName !== nextIcon) {
    const newIcon = createIcon(nextIcon, 19);
    ref.primaryIcon.replaceWith(newIcon);
    ref.primaryIcon = newIcon;
    ref.primaryIconName = nextIcon;
  }
  updateRecovery(ref,event);
  ref.rendered = { server, delivery, recovery, busy, local };
}

const summaryObserver = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const clipped = target.scrollHeight > target.clientHeight + 1;
    target.classList.toggle('clipped', clipped);
    for (const link of target.querySelectorAll('a')) {
      link.tabIndex = link.offsetTop + link.offsetHeight > target.clientHeight ? -1 : 0;
    }
  }
});

function statusIcon(status) {
  const paths = {
    all: 'M3 5h18M3 12h18M3 19h18',
    turn_completed: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8 12l2.7 2.7L16.5 9',
    pending_question: 'M21 11a8.5 8.5 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 21l1.3-5.3A8.6 8.6 0 0 1 3 11a9 8.5 0 0 1 18 0ZM9.6 8.5C10 5.8 14.3 6 14.3 8.6c0 1.8-2.3 1.7-2.3 3.5M12 15h.01',
    pr_ready: 'M8 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM5.5 8v8m2.5 2.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm13 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm-2.5-2.5V9q0-3.5-3.5-3.5h-3M15 2.5l-3 3 3 3',
    error: 'M10.3 4a2 2 0 0 1 3.4 0L22 18a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18ZM12 9v4M12 17h.01',
  };
  const svg = createSvgElement('svg', {
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
    'data-kind': status, width: 18, height: 18,
  });
  svg.append(createSvgElement('path', {d: paths[status]}));
  return svg;
}

function buildCardElement(event) {
  const choices=binaryOptions(event);
  const root = document.createElement('article');
  root.className = 'event-card';
  root.dataset.eventId = event.id;
  root.dataset.status = event.status;
  root.setAttribute('aria-label', event.title);

  // Swipe reveal backdrop
  const reveal = document.createElement('div');
  reveal.className = 'swipe-reveal';
  reveal.setAttribute('aria-hidden', 'true');

  const approveCue = document.createElement('div');
  approveCue.className = 'swipe-cue swipe-cue--approve';
  approveCue.append(createIcon(choices ? 'right' : event.status === 'pending_question' ? 'reply' : event.status === 'error' ? 'comment' : 'check', 30));
  const approveCueLabel = document.createElement('span');
  approveCue.append(approveCueLabel);

  const skipCue = document.createElement('div');
  skipCue.className = 'swipe-cue swipe-cue--skip';
  skipCue.append(createIcon(choices ? 'left' : event.interaction?.type==='info' ? 'check' : event.interaction ? 'clock' : 'close',30));
  const skipCueLabel = document.createElement('span');
  skipCueLabel.textContent = t('skip');
  skipCue.append(skipCueLabel);

  reveal.append(approveCue, skipCue);
  root.append(reveal);

  // Draggable gesture layer
  const gestureLayer = document.createElement('div');
  gestureLayer.className = 'card-gesture-layer';

  const mediaWrap = document.createElement('div');
  mediaWrap.className = 'card-media-wrap';
  mediaWrap.append(buildTopoFallbackSvg(event));
  gestureLayer.append(mediaWrap);

  const contentEl = document.createElement('div');
  contentEl.className = 'card-content';

  const headline = document.createElement('div');
  headline.className='card-headline';
  const guidanceEl=document.createElement('span');
  guidanceEl.className='owner-action';
  const prEl=document.createElement('span');
  prEl.className='pr-state';
  headline.append(guidanceEl,prEl);

  const titleEl = document.createElement('h2');
  titleEl.className = 'card-title';

  const summaryEl = document.createElement('div');
  summaryEl.className = 'card-summary markdown';

  const linkRow = document.createElement('div');
  linkRow.className = 'card-link-row';

  const linkEl = document.createElement('a');
  linkEl.className = 'thread-link';
  linkEl.rel = 'noopener noreferrer';
  linkEl.append(createIcon('external', 15));
  const linkText = document.createElement('span');
  linkText.textContent = t('thread');
  linkEl.append(linkText);

  const readMore = document.createElement('button');
  readMore.type = 'button';
  readMore.className = 'read-more';
  readMore.textContent=t('details');
  readMore.addEventListener('click',()=>{
    const current=getEventById(event.id);
    if(current)showDetails(current);
  });

  const historyBtn = document.createElement('button');
  historyBtn.type = 'button';
  historyBtn.className = 'history-btn';
  historyBtn.hidden = true;
  historyBtn.addEventListener('click', () => {
    const current = getEventById(event.id);
    if (current) openHistoryDialog(current);
  });

  linkRow.append(readMore, historyBtn, linkEl);

  summaryObserver.observe(summaryEl);

  const actionDock = document.createElement('div');
  actionDock.className = 'action-dock';

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'action-icon-btn';
  skipBtn.dataset.control = 'skip';
  skipBtn.setAttribute('aria-label', t('skip'));
  skipBtn.title = t('skip');
  skipBtn.append(createIcon(choices ? 'left' : 'close',22));

  const primaryBtn = document.createElement('button');
  primaryBtn.type = 'button';
  primaryBtn.className = 'action-primary-btn';
  primaryBtn.dataset.control = 'primary';
  const primaryIcon = createIcon('check', 19);
  const primaryLabel = document.createElement('span');
  primaryLabel.className = 'visually-hidden';
  primaryBtn.append(primaryIcon, primaryLabel);
  const laterBtn = document.createElement('button');
  laterBtn.type = 'button';
  laterBtn.className = 'action-icon-btn';
  laterBtn.dataset.control = 'later';
  laterBtn.title = t('later');
  laterBtn.setAttribute('aria-label', t('later'));
  laterBtn.append(createIcon('clock', 21));
  laterBtn.addEventListener('click', () => deferCard(event.id));

  const commentBtn = document.createElement('button');
  commentBtn.type = 'button';
  commentBtn.className = 'action-icon-btn';
  commentBtn.dataset.control = 'comment';
  commentBtn.setAttribute('aria-label', t('comment'));
  commentBtn.title = t('comment');
  commentBtn.append(createIcon('edit', 21));

  actionDock.append(skipBtn, laterBtn, commentBtn, primaryBtn);

  const recoveryDock=document.createElement('div');
  recoveryDock.className='recovery-dock';
  const hideBtn=document.createElement('button');
  hideBtn.type='button';
  hideBtn.textContent=t('hideCard');
  hideBtn.dataset.recover='dismiss';
  hideBtn.addEventListener('click',()=>recoverDelivery(getEventById(event.id),'dismiss'));
  const retryBtn=document.createElement('button');
  retryBtn.type='button';
  retryBtn.dataset.recover='retry';
  retryBtn.addEventListener('click',()=>recoverDelivery(getEventById(event.id),'retry'));
  const checkLink=document.createElement('a');
  checkLink.textContent=t('checkInT3');
  checkLink.rel='noopener noreferrer';
  recoveryDock.append(hideBtn,retryBtn,checkLink);
  contentEl.append(headline,titleEl,summaryEl,linkRow);
  gestureLayer.append(contentEl);
  root.append(gestureLayer,actionDock,recoveryDock);

  const ref = {
    root,
    gestureLayer,
    mediaWrap,
    mediaEl: null,
    currentMediaUrl: undefined,
    contentEl,
    guidanceEl, prEl, recoveryDock, hideBtn, retryBtn, checkLink, actionDock,
    titleEl,
    summaryEl,
    readMore,
    historyBtn,
    linkRow,
    linkEl,

    approveCueLabel,
    skipCueLabel,
    deliveryMark: null,
    laterBtn,
    skipBtn,
    primaryBtn,
    primaryIcon,
    primaryIconName: 'check',
    primaryLabel,
    commentBtn,
  };

  skipBtn.addEventListener('click', () => {
    const current = getEventById(event.id);
    if (current) handleAction(current, 'skip', null, { animateDirection: 'left' });
  });

  primaryBtn.addEventListener('click', () => {
    const current = getEventById(event.id);
    if (!current) return;
    handleAction(current, 'approve', null, { animateDirection: 'right' });
  });

  commentBtn.addEventListener('click', () => {
    const current = getEventById(event.id);
    if (current) openCommentSheet(current, { requireAnswer: current.status === 'pending_question' });
  });

  if (event.interaction && event.interaction.type !== 'info') {
    ref.decision=mountDecision(ref,event,{
      authHeaders:buildAuthHeaders,
      onAnswer:answer=>{
        const current=getEventById(event.id);
        return current ? handleAction(current,'answer',null,{answer}) : false;
      },
    });
  }
  attachHorizontalGesture(ref, event.id);
  updateCardContent(ref, event);
  return ref;
}

function attachHorizontalGesture(ref, eventId) {
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let locked = false;
  let cancelled = false;

  const isInteractive = (target) =>
    Boolean(target && target.closest('button, a, input, textarea, [data-no-gesture]'));

  const resetVisual = (animate) => {
    ref.root.classList.remove('is-dragging-right', 'is-dragging-left', 'is-armed');
    if (animate) {
      ref.gestureLayer.classList.add('is-settling');
    } else {
      ref.gestureLayer.classList.remove('is-settling');
    }
    ref.gestureLayer.style.transform = '';
    if (animate) {
      window.setTimeout(() => {
        ref.gestureLayer.classList.remove('is-settling');
      }, 280);
    }
  };

  ref.root.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isInteractive(e.target)) return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    locked = false;
    cancelled = false;
    ref.gestureLayer.classList.remove('is-settling');
  });

  ref.root.addEventListener('pointermove', (e) => {
    if (pointerId !== e.pointerId || cancelled) return;
    const moveX = e.clientX - startX;
    const moveY = e.clientY - startY;

    if (!locked) {
      if (Math.abs(moveY) > 12 && Math.abs(moveY) >= Math.abs(moveX)) {
        cancelled = true;
        return;
      }
      if (Math.abs(moveX) > 12 && Math.abs(moveX) > Math.abs(moveY) * 1.2) {
        locked = true;
        try {
          ref.root.setPointerCapture(pointerId);
        } catch {
          // Ignore capture errors
        }
      } else {
        return;
      }
    }

    const event = getEventById(eventId);
    const delivery = event ? getEffectiveDelivery(event) : null;
    const canHide = event?.recovery?.attempt && recoveryKind(event) && moveX < 0;
    const isBlocked =
      !event || state.inFlightIds.has(eventId) || (!canHide && delivery !== null && LOCKED_DELIVERIES.has(delivery));

    // Gentle resistance when already decided
    dx = isBlocked ? moveX * 0.22 : moveX;
    const threshold = Math.min(104, ref.root.clientWidth * 0.27);
    const rotation = Math.max(-7, Math.min(7, dx / 36));
    ref.gestureLayer.style.transform = `translate3d(${dx.toFixed(1)}px, 0, 0) rotate(${rotation.toFixed(2)}deg)`;

    ref.root.classList.toggle('is-dragging-right', !isBlocked && dx > 16);
    ref.root.classList.toggle('is-dragging-left', !isBlocked && dx < -16);
    ref.root.classList.toggle('is-armed', !isBlocked && Math.abs(dx) >= threshold);
  });

  const finishGesture = (e) => {
    if (pointerId !== e.pointerId) return;
    const wasLocked = locked;
    const finalDx = dx;
    pointerId = null;
    locked = false;

    if (!wasLocked || cancelled) {
      return;
    }

    const event = getEventById(eventId);
    const delivery = event ? getEffectiveDelivery(event) : null;
    const canHide = event?.recovery?.attempt && recoveryKind(event) && finalDx < 0;
    const isBlocked =
      !event || state.inFlightIds.has(eventId) || (!canHide && delivery !== null && LOCKED_DELIVERIES.has(delivery));
    const threshold = Math.min(104, ref.root.clientWidth * 0.27);

    if (isBlocked || Math.abs(finalDx) < threshold) {
      resetVisual(true);
      return;
    }

    if (finalDx < 0) {
      resetVisual(false);
      handleAction(event, 'skip', null, { animateDirection: 'left' });
    } else if (event.interaction || event.status === 'pending_question') {
      resetVisual(true);
      handleAction(event,'approve',null,{animateDirection:'right'});
    } else {
      resetVisual(false);
      handleAction(event, 'approve', null, { animateDirection: 'right' });
    }
  };

  ref.root.addEventListener('pointerup', finishGesture);
  ref.root.addEventListener('pointercancel', (e) => {
    if (pointerId !== e.pointerId) return;
    pointerId = null;
    locked = false;
    cancelled = true;
    resetVisual(true);
  });
}

function getEventById(id) {
  return state.events.find((e) => e.id === id) || null;
}

function captureFocusSnapshot() {
  const active = document.activeElement;
  if (!active || !dom.feed.contains(active)) return null;
  const card = active.closest('.event-card');
  if (!card) return null;
  const control = active.dataset.control || (active.classList.contains('thread-link') ? 'link' : null);
  return {
    eventId: card.dataset.eventId,
    control,
  };
}

function restoreFocusSnapshot(snapshot) {
  if (!snapshot) return;
  const ref = state.cardRefs.get(snapshot.eventId);
  if (!ref || !ref.root.isConnected) return;
  let target = null;
  if (snapshot.control === 'skip') target = ref.skipBtn;
  else if (snapshot.control === 'later') target = ref.laterBtn;
  else if (snapshot.control === 'primary') target = ref.primaryBtn;
  else if (snapshot.control === 'comment') target = ref.commentBtn;
  else if (snapshot.control === 'link') target = ref.linkEl;
  if (target && !target.disabled && !target.hidden) {
    target.focus({ preventScroll: true });
  }
}

// Every card fills the scrollport. After a priority reorder a pending
// scrollsnapchange can refer to the old ordering, so use the visible card.
function syncVisibleCard() {
  const { clientHeight, scrollTop, children } = dom.feed;
  if (!clientHeight) return;
  const index = Math.max(0, Math.min(children.length - 1, Math.round(scrollTop / clientHeight)));
  const id = children[index]?.dataset.eventId;
  if (!id || id === state.activeEventId) return;
  state.activeEventId = id;
  updateTopbar(getVisibleEvents());
}

function reconcileFeed({ preservePosition = true } = {}) {
  const focusSnap = preservePosition ? captureFocusSnapshot() : null;
  const prevActiveId = state.activeEventId;
  const visible = getVisibleEvents();

  if (state.authRequired) {
    showScreen('auth');
    return;
  }

  const visibleIds = new Set(visible.map(e=>e.id));
  for (const [id, ref] of state.cardRefs) {
    if (visibleIds.has(id)) continue;
    ref.decision?.destroy();
    summaryObserver.unobserve(ref.summaryEl);
    ref.root.remove();
    state.cardRefs.delete(id);
  }
  if (visible.length === 0) {
    updateEmptyState();
    updateTopbar(visible);
    showScreen('empty');
    return;
  }

  showScreen('feed');

  // Upsert & order cards in place without wiping existing DOM
  let cursor = dom.feed.firstElementChild;
  for (const event of visible) {
    let ref = state.cardRefs.get(event.id);
    if (!ref) {
      ref = buildCardElement(event);
      state.cardRefs.set(event.id, ref);
    } else {
      updateCardContent(ref, event);
    }

    const disableLater = visible.length === 1 || ref.primaryBtn.disabled;
    if (ref.laterBtn.disabled !== disableLater) ref.laterBtn.disabled = disableLater;
    if (ref.root !== cursor) {
      dom.feed.insertBefore(ref.root, cursor);
    } else {
      cursor = cursor.nextElementSibling;
    }
  }

  // Keep user's anchored card position
  const targetId = preservePosition && prevActiveId && visibleIds.has(prevActiveId) ? prevActiveId : visible[0].id;
  state.activeEventId = targetId;
  const targetRef = state.cardRefs.get(targetId);
  if (targetRef) {
    dom.feed.scrollTo({ top: targetRef.root.offsetTop, behavior: 'instant' });
  }

  restoreFocusSnapshot(focusSnap);
  updateTopbar(visible);
}

function scrollToCardIndex(index) {
  const visible = getVisibleEvents();
  if (visible.length === 0) return;
  const clamped = Math.max(0, Math.min(visible.length - 1, index));
  const target = visible[clamped];
  const ref = state.cardRefs.get(target.id);
  if (!ref) return;
  state.activeEventId = target.id;
  updateTopbar(visible);
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  dom.feed.scrollTo({ top: ref.root.offsetTop, behavior });
}

function advanceAfterCompleted(eventId) {
  const visible = getVisibleEvents();
  if (state.decisionsOnly && !visible.some(e=>e.id===eventId)) {
    reconcileFeed();
    return;
  }
  const idx = visible.findIndex((e) => e.id === eventId);
  if (idx >= 0 && idx < visible.length - 1 && state.activeEventId === eventId) {
    scrollToCardIndex(idx + 1);
  }
}

/* ---------- Actions ---------- */

async function handleAction(event, kind, text, { animateDirection = null, answer } = {}) {
  const existingDelivery = getEffectiveDelivery(event);
  if (state.inFlightIds.has(event.id)) return false;
  if (recoveryKind(event) && kind==='skip') return recoverDelivery(event,'dismiss');
  if (existingDelivery && LOCKED_DELIVERIES.has(existingDelivery)) {
    showToast(`${t('alreadyReviewed')}: ${DELIVERY_META[existingDelivery].label}`, 'warning');
    return false;
  }

  if (event.interaction?.type==='info') kind='skip';
  else if(event.interaction && kind!=='answer') {
    const controller=state.cardRefs.get(event.id)?.decision;
    if (!controller) return false;
    if (binaryOptions(event)) return controller.choose(kind==='skip'?0:1);
    if (kind==='skip') deferCard(event.id);
    else controller.open();
    return false;
  }
  if (kind === 'approve' && event.status === 'error') {
    openCommentSheet(event);
    return false;
  }
  if (kind === 'approve' && event.status === 'pending_question') {
    openCommentSheet(event, { requireAnswer: true });
    return false;
  }

  if (kind === 'comment' && (!text || !text.trim())) {
    return false;
  }

  const trimmedText = kind === 'comment' ? text.trim() : null;
  const ref = state.cardRefs.get(event.id);
  state.inFlightIds.add(event.id);
  if (ref) updateCardContent(ref, event);

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (ref && animateDirection && !reduceMotion) {
    ref.gestureLayer.classList.add(animateDirection === 'right' ? 'is-exiting-right' : 'is-exiting-left');
  }

  try {
    const result = await apiPostAction({
      eventId: event.id,
      kind,
      text: trimmedText,
      answer,
    });

    const delivery =
      result?.delivery && Object.hasOwn(DELIVERY_META, result.delivery) ? result.delivery : 'queued';

    state.sessionDecisions.set(event.id, {
      delivery,
      kind,
      text: trimmedText,
      at: Date.now(),
    });
    event.delivery = delivery;
    state.inFlightIds.delete(event.id);

    if (ref) {
      ref.gestureLayer.classList.remove('is-exiting-right', 'is-exiting-left');
      ref.gestureLayer.style.transform = '';
      updateCardContent(ref, event);
    }

    announce(DELIVERY_META[delivery].label);

    if (delivery === 'queued' || COMPLETED_DELIVERIES.has(delivery)) {
      window.setTimeout(() => {
        advanceAfterCompleted(event.id);
      }, reduceMotion ? 60 : 260);
    }
    return true;
  } catch (err) {
    state.inFlightIds.delete(event.id);
    if (ref) {
      ref.gestureLayer.classList.remove('is-exiting-right', 'is-exiting-left');
      ref.gestureLayer.style.transform = '';
      updateCardContent(ref, event);
    }

    if (err.status === 401) {
      setStoredToken('');
      state.authRequired = true;
      showScreen('auth');
      dom.authError.hidden = false;
      dom.authError.textContent = t('expired');
      dom.passcodeInput.focus();
      return false;
    }

    if (err.status === 409) {
      showToast(t('conflict'), 'warning');
      loadEvents({ isRefresh: true, quiet: true });
      return false;
    }

    showToast(t('sendFailed'), 'error');
    return false;
  }
}

/* ---------- Loading & refreshing ---------- */

async function loadEvents({
  isRefresh = false,
  quiet = false,
  preservePosition = isRefresh && dom.feed.scrollTop > 1,
} = {}) {
  if (state.feedRequest) return;
  const token = getStoredToken();
  if (state.feedSnapshot?.token !== token) state.feedSnapshot = null;
  const request = new AbortController();
  state.feedRequest = request;
  dom.refreshButton.classList.add('is-spinning');
  if (!isRefresh && !state.initialLoadDone) {
    showScreen('loading');
  }

  try {
    const snapshot = await apiGetEvents(isRefresh ? state.feedSnapshot : null, request.signal);
    if (request.signal.aborted || token !== getStoredToken()) return;
    state.feedSnapshot = snapshot.etag ? { ...snapshot, token } : null;

    // Actions mutate delivery and recovery on the view, never on the
    // normalized server records that future deltas can reference.
    const normalized = snapshot.events.map((server) => ({
      ...server,
      server,
      delivery: server.delivery ?? state.sessionDecisions.get(server.id)?.delivery ?? null,
    }));

    if (!state.initialLoadDone) {
      for (const event of normalized) {
        if (event.delivery && COMPLETED_DELIVERIES.has(event.delivery)) {
          state.hiddenCompletedIds.add(event.id);
        }
      }
      state.initialLoadDone = true;
    }

    state.events = normalized;
    state.projects = Array.from(new Set(normalized.map((e) => e.project))).sort((a, b) =>
      a.localeCompare(b, language),
    );

    if (state.filters.project !== 'all' && !state.projects.includes(state.filters.project)) {
      state.filters.project = 'all';
    }

    state.authRequired = false;
    // Follow incoming priority cards at the top without interrupting a reader further down.
    reconcileFeed({ preservePosition });
    if (isRefresh && !quiet) {
      showToast(t('refreshed'), 'neutral');
    }
  } catch (err) {
    if (request.signal.aborted || token !== getStoredToken()) return;
    if (err.status === 401) {
      state.feedSnapshot = null;
      state.authRequired = true;
      showScreen('auth');
      if (getStoredToken()) {
        setStoredToken('');
        dom.authError.hidden = false;
        dom.authError.textContent = t('invalidCode');
      } else {
        dom.authError.hidden = true;
      }
      dom.passcodeInput.focus();
    } else if (isRefresh && state.events.length > 0) {
      showToast(t('refreshFailed'), 'error');
    } else {
      dom.errorCopy.textContent =
        err.message === 'INVALID_PAYLOAD'
          ? t('invalidResponse')
          : t('tryAgain');
      showScreen('error');
    }
  } finally {
    if (state.feedRequest === request) state.feedRequest = null;
    if (!state.feedRequest) dom.refreshButton.classList.remove('is-spinning');
  }
}

/* ---------- Filters dialog ---------- */

function defaultFilters() {
  return { status: 'all', project: 'all', showCompleted: false };
}

function selectedFilters() {
  return {
    status: dom.statusOptions.querySelector(':checked').value,
    project: dom.projectFilter.value,
    showCompleted: dom.showCompletedToggle.checked,
  };
}

function populateFilters(filters) {
  dom.projectFilter.replaceChildren(new Option(t('allProjects'), 'all'));
  for (const project of state.projects) dom.projectFilter.add(new Option(project, project));
  dom.projectFilter.value = filters.project;
  if (!dom.statusOptions.querySelector('input')) {
    for (const status of ['all', ...STATUS_ORDER]) {
      const row = document.createElement('label');
      row.className = 'status-option';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'status';
      radio.value = status;
      const name = document.createElement('span');
      name.textContent = status === 'all' ? t('allEvents') : STATUS_META[status].label;
      const count = document.createElement('span');
      count.className = 'row-count';
      row.append(radio, statusIcon(status), name, count, createIcon('check', 17));
      dom.statusOptions.append(row);
    }
  }
  for (const input of dom.statusOptions.querySelectorAll('input')) input.checked = input.value === filters.status;
  dom.showCompletedToggle.checked = filters.showCompleted;
  dom.showCompletedToggle.parentElement.hidden = !getHiddenCompletedCount() && !filters.showCompleted;
  updateFilterCounts();
}

function updateFilterCounts() {
  const filters = selectedFilters();
  for (const input of dom.statusOptions.querySelectorAll('input')) {
    const count = getVisibleEvents({ ...filters, status: input.value }).length;
    input.parentElement.querySelector('.row-count').textContent = count;
  }
  const n = getVisibleEvents(filters).length;
  dom.filterApply.textContent = n ? language === 'en' ? `Show ${n} ${n === 1 ? 'event' : 'events'}` : `Показать ${n} ${pluralRu(n, 'событие', 'события', 'событий')}` : t('noEvents');
  dom.filterApply.disabled = n === 0;
  dom.filterReset.hidden = filters.status === 'all' && filters.project === 'all' && !filters.showCompleted;
}

function resetFilters() {
  state.decisionsOnly=false;
  state.filters = defaultFilters();
  reconcileFeed({ preservePosition: false });
}

/* ---------- Comment / answer dialog ---------- */

function renderQuickChips() {
  dom.quickChips.replaceChildren();
  const currentText = dom.commentInput.value.trim();
  for (const chip of QUICK_CHIPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-button';
    btn.textContent = chip;
    btn.classList.toggle('is-selected', currentText === chip);
    btn.addEventListener('click', () => {
      dom.commentInput.value = chip;
      dom.commentError.hidden = true;
      updateCommentSubmitState();
      renderQuickChips();
      dom.commentInput.focus();
    });
    dom.quickChips.append(btn);
  }
}

function updateCommentSubmitState() {
  const hasText = dom.commentInput.value.trim().length > 0;
  dom.commentSubmit.disabled = !hasText;
}

function openCommentSheet(event, { requireAnswer = false } = {}) {
  if (getEffectiveDelivery(event)) return;
  if (event.interaction) {
    state.cardRefs.get(event.id)?.decision?.open();
    return;
  }
  state.activeCommentEventId = event.id;
  dom.commentDialogTitle.textContent = requireAnswer ? t('answerQuestion') : t('comment');
  if (requireAnswer) renderMarkdown(dom.commentTarget, event.summary);
  else dom.commentTarget.textContent = event.title;
  dom.commentHint.hidden = !requireAnswer;
  dom.quickChips.hidden = requireAnswer;
  dom.commentInputLabel.textContent = requireAnswer ? t('yourAnswer') : t('message');
  dom.commentInput.placeholder = requireAnswer
    ? t('answerInput')
    : t('commentInput');
  dom.commentSubmit.textContent = requireAnswer ? t('sendAnswer') : t('send');
  dom.commentInput.value = '';
  dom.commentError.hidden = true;
  if (!requireAnswer) {
    renderQuickChips();
  }
  updateCommentSubmitState();

  if (typeof dom.commentDialog.showModal === 'function') {
    if (!dom.commentDialog.open) {
      dom.commentDialog.showModal();
    }
  } else {
    dom.commentDialog.setAttribute('open', '');
  }
  dom.commentInput.focus();
}

function closeDialog(dialog) {
  if (typeof dialog.close === 'function' && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
}

function wireDialogBackdropDismiss(dialog) {
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inside) {
      closeDialog(dialog);
    }
  });
}

/* ---------- Events wiring ---------- */

function wireEvents() {
  for (const mode of [dom.allMode,dom.decisionMode]) {
    mode.addEventListener('click',()=>{
      state.decisionsOnly=mode===dom.decisionMode;
      state.filters=defaultFilters();
      reconcileFeed({preservePosition:false});
    });
  }
  dom.feed.addEventListener('scroll', syncVisibleCard, { passive: true });
  dom.feed.addEventListener('scrollend', syncVisibleCard);

  dom.refreshButton.addEventListener('click', () => {
    loadEvents({ isRefresh: true });
  });

  dom.retryButton.addEventListener('click', () => {
    loadEvents({ isRefresh: false });
  });

  dom.emptyPrimary.addEventListener('click', () => {
    if (dom.emptyPrimary.dataset.action === 'reset') {
      resetFilters();
    } else {
      loadEvents({ isRefresh: true });
    }
  });

  dom.emptySecondary.addEventListener('click', () => {
    state.filters.showCompleted = true;
    reconcileFeed({ preservePosition: false });
  });

  dom.readerClose.append(createIcon('close'));
  dom.readerClose.addEventListener('click', () => dom.reader.close());
  wireDialogBackdropDismiss(dom.reader);
  dom.historyClose.append(createIcon('close'));
  dom.historyClose.addEventListener('click', () => dom.historyDialog.close());
  wireDialogBackdropDismiss(dom.historyDialog);
  wireSettings();
  wireFilters();
  wireReplies();
}

function renderHistoryItems(event, items) {
  const nodes = [];
  if (event.title) {
    const heading = document.createElement('p');
    heading.className = 'history-thread-title';
    heading.textContent = event.title;
    nodes.push(heading);
  }
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'history-state';
    empty.textContent = t('historyEmpty');
    nodes.push(empty);
    dom.historyContent.replaceChildren(...nodes);
    return;
  }
  for (const raw of items) {
    const article = document.createElement('article');
    article.className = 'history-item';

    const meta = document.createElement('div');
    meta.className = 'history-item-meta';
    const statusKey = Object.hasOwn(STATUS_META, raw?.status) ? raw.status : null;
    if (statusKey) {
      const statusEl = document.createElement('span');
      statusEl.dataset.kind = statusKey;
      statusEl.textContent = STATUS_META[statusKey].label;
      meta.append(statusEl);
    }
    const createdAt = typeof raw?.created_at === 'string' ? raw.created_at : '';
    if (createdAt) {
      const timeEl = document.createElement('time');
      timeEl.dateTime = createdAt;
      timeEl.textContent = formatRelativeTime(createdAt);
      meta.append(timeEl);
    }
    const deliveryKey = raw?.delivery && Object.hasOwn(DELIVERY_META, raw.delivery) ? raw.delivery : null;
    if (deliveryKey) {
      const deliveryEl = document.createElement('span');
      deliveryEl.textContent = DELIVERY_META[deliveryKey].label;
      meta.append(deliveryEl);
    }
    if (meta.childNodes.length) article.append(meta);

    const titleEl = document.createElement('h3');
    titleEl.className = 'history-item-title';
    titleEl.textContent =
      typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : t('untitled');
    article.append(titleEl);

    const subtitle = typeof raw?.subtitle === 'string' ? raw.subtitle.trim() : '';
    if (subtitle) {
      const subtitleEl = document.createElement('p');
      subtitleEl.className = 'history-item-subtitle';
      subtitleEl.textContent = subtitle;
      article.append(subtitleEl);
    }

    const summaryText = typeof raw?.summary === 'string' ? raw.summary.trim() : '';
    if (summaryText) {
      const bodyEl = document.createElement('div');
      bodyEl.className = 'markdown history-item-summary';
      renderMarkdown(bodyEl, summaryText);
      article.append(bodyEl);
    }

    const safeHref = webLink(raw?.url);
    if (safeHref) {
      const link = document.createElement('a');
      link.className = 'thread-link history-item-link';
      link.href = safeHref;
      link.rel = 'noopener noreferrer';
      if (!isT3Link(safeHref)) link.target = '_blank';
      link.append(createIcon('external', 14));
      const label = document.createElement('span');
      label.textContent = t('thread');
      link.append(label);
      article.append(link);
    }

    nodes.push(article);
  }
  dom.historyContent.replaceChildren(...nodes);
}

async function openHistoryDialog(event) {
  const reqId = ++state.historyRequestId;
  dom.historyTitle.textContent = t('history');
  const subtitle = document.createElement('p');
  subtitle.className = 'history-thread-title';
  subtitle.textContent = event.title;
  const loading = document.createElement('p');
  loading.className = 'history-state';
  loading.textContent = t('historyLoading');
  dom.historyContent.replaceChildren(subtitle, loading);
  dom.historyDialog.showModal();
  dom.historyDialog.scrollTop = 0;

  try {
    const items = await apiGetHistory(event.id);
    if (reqId !== state.historyRequestId || !dom.historyDialog.open) return;
    renderHistoryItems(event, items);
  } catch (err) {
    if (reqId !== state.historyRequestId || !dom.historyDialog.open) return;
    if (err.status === 401) {
      closeDialog(dom.historyDialog);
      setStoredToken('');
      state.authRequired = true;
      showScreen('auth');
      dom.authError.hidden = false;
      dom.authError.textContent = t('expired');
      dom.passcodeInput.focus();
      return;
    }
    const fail = document.createElement('p');
    fail.className = 'history-state';
    fail.dataset.tone = 'error';
    fail.textContent = t('historyFailed');
    dom.historyContent.replaceChildren(subtitle, fail);
  }
}

function normalizeUrlBase(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function wireSettings() {
  const byId = (id) => document.getElementById(id);
  const enabled = byId('ai-enabled');
  const details = byId('ai-details');
  const meta = byId('ai-meta');
  const fields = byId('ai-fields');
  const url = byId('ai-url');
  const model = byId('ai-model');
  const limit = byId('ai-limit');
  const instructions = byId('ai-instructions');
  const note = byId('ai-note');
  const grouping = byId('grouping-enabled');
  const priorityEnabled = byId('priority-enabled');
  const priorityDetails = byId('priority-details');
  const priorityMeta = byId('priority-meta');
  const priorityFields = byId('priority-fields');
  const priorityUrl = byId('priority-url');
  const priorityModel = byId('priority-model');
  const priorityInstructions = byId('priority-instructions');
  const priorityProjects = byId('priority-projects');
  const priorityNote = byId('priority-note');
  const save = byId('settings-save');
  const error = byId('ai-error');
  const close = byId('settings-close');
  close.append(createIcon('close'));
  close.addEventListener('click', () => dom.settings.close());
  wireDialogBackdropDismiss(dom.settings);

  let urls = [];
  let normalizedUrls = [];
  let priorityProviders = [];
  let priorityUrls = [];
  let normalizedPriorityUrls = [];
  let loaded = false;

  const showError = (text) => {
    error.textContent = text;
    error.hidden = !text;
  };

  const countActiveBoosts = () => {
    let count = 0;
    for (const input of priorityProjects.querySelectorAll('.boost-input')) {
      const value = Number(input.value.trim());
      if (input.value.trim() !== '' && Number.isInteger(value) && value !== 0) count += 1;
    }
    return count;
  };

  const updateSummaryMeta = () => {
    if (!urls.length) {
      meta.textContent = t('unavailable');
      return;
    }
    if (!enabled.checked) {
      meta.textContent = t('summaryOff');
      return;
    }
    const parts = [];
    if (model.value.trim()) parts.push(model.value.trim());
    if (Number.isFinite(limit.valueAsNumber)) parts.push(String(limit.valueAsNumber));
    meta.textContent = parts.join(' \u00b7 ') || t('summaryOn');
  };

  const updatePriorityMeta = () => {
    if (!priorityProviders.length) {
      priorityMeta.textContent = t('unavailable');
      return;
    }
    if (!priorityEnabled.checked) {
      priorityMeta.textContent = t('summaryOff');
      return;
    }
    const parts = [];
    if (priorityModel.value.trim()) parts.push(priorityModel.value.trim());
    const boosts = countActiveBoosts();
    if (boosts > 0) parts.push(`${boosts} ${t('boostsCount')}`);
    priorityMeta.textContent = parts.join(' \u00b7 ') || t('summaryOn');
  };

  const syncPriorityModelsAndNote = ({ autofillModel = false } = {}) => {
    if (!priorityProviders.length) {
      byId('priority-approved-models').replaceChildren();
      priorityNote.textContent = t('noPriorityProvider');
      return;
    }
    const base = normalizeUrlBase(priorityUrl.value);
    const matching = priorityProviders.filter((p) => normalizeUrlBase(p.url) === base);
    const pool = matching.length ? matching : priorityProviders;
    const models = Array.from(new Set(pool.map((p) => p.model).filter(Boolean)));
    byId('priority-approved-models').replaceChildren(...models.map((value) => new Option(value, value)));
    if (autofillModel && matching.length && !models.includes(priorityModel.value.trim())) {
      priorityModel.value = matching[0].model || '';
    }
    const currentModel = priorityModel.value.trim();
    const matched = matching.find((p) => p.model === currentModel) || (matching.length === 1 ? matching[0] : null);
    if (matched) {
      const kindLabel = matched.kind === 'decisions' ? t('providerDecisions') : matched.kind === 'chat' ? t('providerChat') : '';
      priorityNote.textContent = kindLabel
        ? `${kindLabel}. ${t('priorityApiHint')}`
        : t('priorityApiHint');
    } else {
      priorityNote.textContent = t('priorityApiHint');
    }
  };

  const renderBoostRows = (savedProjects) => {
    const projectSet = new Set();
    for (const event of state.events) {
      if (event.rawProject) projectSet.add(event.rawProject);
    }
    for (const key of Object.keys(savedProjects || {})) {
      if (key.trim()) projectSet.add(key);
    }
    const names = Array.from(projectSet).sort((a, b) => a.localeCompare(b, language));
    if (!names.length) {
      const empty = document.createElement('p');
      empty.className = 'boost-empty';
      empty.textContent = t('noProjectsYet');
      priorityProjects.replaceChildren(empty);
      return;
    }
    const rows = names.map((name) => {
      const rawValue = savedProjects && Object.hasOwn(savedProjects, name) ? Number(savedProjects[name]) : 0;
      const value = Number.isInteger(rawValue) ? Math.max(-20, Math.min(20, rawValue)) : 0;

      const row = document.createElement('div');
      row.className = 'boost-row';
      row.dataset.project = name;

      const labelEl = document.createElement('span');
      labelEl.className = 'boost-name';
      labelEl.textContent = name;
      labelEl.title = name;

      const stepper = document.createElement('div');
      stepper.className = 'boost-stepper';

      const minusBtn = document.createElement('button');
      minusBtn.type = 'button';
      minusBtn.className = 'boost-step';
      minusBtn.dataset.step = '-1';
      minusBtn.textContent = '\u2212';
      minusBtn.setAttribute('aria-label', `${t('decreaseBoost')} ${name}`);

      const input = document.createElement('input');
      input.type = 'number';
      input.className = 'text-input boost-input';
      input.min = '-20';
      input.max = '20';
      input.step = '1';
      input.inputMode = 'numeric';
      input.value = String(value);
      input.setAttribute('aria-label', `${t('boostFor')} ${name}`);

      const plusBtn = document.createElement('button');
      plusBtn.type = 'button';
      plusBtn.className = 'boost-step';
      plusBtn.dataset.step = '1';
      plusBtn.textContent = '+';
      plusBtn.setAttribute('aria-label', `${t('increaseBoost')} ${name}`);

      const adjust = (delta) => {
        const current = Number(input.value.trim());
        const base = input.value.trim() !== '' && Number.isFinite(current) ? Math.round(current) : 0;
        input.value = String(Math.max(-20, Math.min(20, base + delta)));
        showError('');
        updatePriorityMeta();
      };
      minusBtn.addEventListener('click', () => adjust(-1));
      plusBtn.addEventListener('click', () => adjust(1));
      input.addEventListener('input', () => {
        showError('');
        updatePriorityMeta();
      });

      stepper.append(minusBtn, input, plusBtn);
      row.append(labelEl, stepper);
      return row;
    });
    priorityProjects.replaceChildren(...rows);
  };

  enabled.addEventListener('change', () => {
    fields.disabled = !enabled.checked || !urls.length;
    if (enabled.checked && (!url.value.trim() || !model.value.trim())) details.open = true;
    showError('');
    updateSummaryMeta();
  });
  model.addEventListener('input', updateSummaryMeta);
  limit.addEventListener('input', updateSummaryMeta);

  priorityEnabled.addEventListener('change', () => {
    priorityFields.disabled = !priorityEnabled.checked || !priorityProviders.length;
    if (priorityEnabled.checked && (!priorityUrl.value.trim() || !priorityModel.value.trim())) {
      priorityDetails.open = true;
    }
    showError('');
    updatePriorityMeta();
  });
  priorityUrl.addEventListener('input', () => {
    showError('');
    syncPriorityModelsAndNote({ autofillModel: false });
  });
  priorityUrl.addEventListener('change', () => {
    syncPriorityModelsAndNote({ autofillModel: true });
    updatePriorityMeta();
  });
  priorityModel.addEventListener('input', () => {
    syncPriorityModelsAndNote({ autofillModel: false });
    updatePriorityMeta();
  });

  byId('settings-toggle').addEventListener('click', async () => {
    loaded = false;
    details.open = false;
    priorityDetails.open = false;
    dom.settings.showModal();
    fields.disabled = enabled.disabled = grouping.disabled = priorityEnabled.disabled = priorityFields.disabled = save.disabled = true;
    showError('');
    try {
      const response = await fetch('/api/settings', { headers: buildAuthHeaders(), cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data = await response.json();
      urls = Array.isArray(data.urls) ? data.urls.filter((u) => typeof u === 'string' && u) : [];
      normalizedUrls = urls.map(normalizeUrlBase);
      byId('approved-urls').replaceChildren(...urls.map((value) => new Option(value, value)));

      const summaryActive = urls.length > 0 && data.enabled === true;
      enabled.checked = summaryActive;
      enabled.disabled = urls.length === 0;
      fields.disabled = !summaryActive;
      model.value = typeof data.model === 'string' ? data.model : '';
      url.value = typeof data.url === 'string' && data.url ? data.url : urls[0] || '';
      limit.value = Number.isInteger(data.limit) ? String(data.limit) : '180';
      instructions.value = typeof data.summaryInstructions === 'string' ? data.summaryInstructions : '';
      note.textContent = urls.length ? t('limitNote') : t('configure');
      updateSummaryMeta();

      grouping.checked = data.grouping === true;
      grouping.disabled = false;

      const p = data.priority && typeof data.priority === 'object' ? data.priority : {};
      priorityProviders = Array.isArray(p.providers)
        ? p.providers.filter((item) => item && typeof item.url === 'string' && item.url)
        : [];
      priorityUrls = Array.from(new Set(priorityProviders.map((item) => item.url)));
      normalizedPriorityUrls = priorityUrls.map(normalizeUrlBase);
      byId('priority-approved-urls').replaceChildren(...priorityUrls.map((value) => new Option(value, value)));

      const priorityActive = priorityProviders.length > 0 && p.enabled === true;
      priorityEnabled.checked = priorityActive;
      priorityEnabled.disabled = priorityProviders.length === 0;
      priorityFields.disabled = !priorityActive;
      priorityUrl.value =
        typeof p.url === 'string' && p.url ? p.url : priorityUrls[0] || '';
      priorityModel.value =
        typeof p.model === 'string' && p.model ? p.model : priorityProviders[0]?.model || '';
      priorityInstructions.value = typeof p.instructions === 'string' ? p.instructions : '';
      renderBoostRows(p.projects && typeof p.projects === 'object' ? p.projects : {});
      syncPriorityModelsAndNote({ autofillModel: false });
      updatePriorityMeta();

      loaded = true;
      save.disabled = false;
    } catch {
      showError(t('settingsFailed'));
    }
  });

  byId('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!loaded) return;

    const summaryBase = normalizeUrlBase(url.value);
    const summaryModel = model.value.trim();
    const summaryLimit = limit.valueAsNumber;
    const summaryWanted = Boolean(enabled.checked && urls.length > 0);

    if (summaryWanted) {
      const idx = normalizedUrls.indexOf(summaryBase);
      if (idx < 0) {
        details.open = true;
        showError(t('chooseUrl'));
        url.focus();
        return;
      }
      if (!MODEL_NAME_RE.test(summaryModel)) {
        details.open = true;
        showError(t('saveFailed'));
        model.focus();
        return;
      }
      if (!Number.isInteger(summaryLimit) || summaryLimit < 40 || summaryLimit > 700) {
        details.open = true;
        showError(t('limitNote'));
        limit.focus();
        return;
      }
    }

    const priorityBase = normalizeUrlBase(priorityUrl.value);
    const priorityModelVal = priorityModel.value.trim();
    const priorityWanted = Boolean(priorityEnabled.checked && priorityProviders.length > 0);

    if (priorityWanted) {
      const idx = normalizedPriorityUrls.indexOf(priorityBase);
      if (idx < 0) {
        priorityDetails.open = true;
        showError(t('priorityChooseUrl'));
        priorityUrl.focus();
        return;
      }
      if (!MODEL_NAME_RE.test(priorityModelVal)) {
        priorityDetails.open = true;
        showError(t('priorityModelRequired'));
        priorityModel.focus();
        return;
      }
    }

    const projects = {};
    for (const row of priorityProjects.querySelectorAll('.boost-row')) {
      const name = row.dataset.project;
      const input = row.querySelector('.boost-input');
      const raw = input.value.trim();
      if (raw === '') continue;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < -20 || parsed > 20) {
        priorityDetails.open = true;
        showError(t('priorityBoostRange'));
        input.focus();
        return;
      }
      if (parsed !== 0) projects[name] = parsed;
    }

    showError('');
    save.disabled = true;
    try {
      const summaryUrlIdx = normalizedUrls.indexOf(summaryBase);
      const priorityUrlIdx = normalizedPriorityUrls.indexOf(priorityBase);
      const body = {
        enabled: summaryWanted,
        url: summaryWanted
          ? urls[summaryUrlIdx]
          : summaryUrlIdx >= 0
            ? urls[summaryUrlIdx]
            : urls[0] || '',
        model: summaryWanted
          ? summaryModel
          : MODEL_NAME_RE.test(summaryModel)
            ? summaryModel
            : '',
        limit:
          Number.isInteger(summaryLimit) && summaryLimit >= 40 && summaryLimit <= 700
            ? summaryLimit
            : 180,
        summaryInstructions: instructions.value.trim(),
        grouping: Boolean(grouping.checked),
        priority: {
          enabled: priorityWanted,
          url: priorityWanted
            ? priorityUrls[priorityUrlIdx]
            : priorityUrlIdx >= 0
              ? priorityUrls[priorityUrlIdx]
              : priorityUrls[0] || '',
          model: priorityWanted
            ? priorityModelVal
            : MODEL_NAME_RE.test(priorityModelVal)
              ? priorityModelVal
              : '',
          instructions: priorityInstructions.value.trim(),
          projects,
        },
      };
      const response = await fetch('/api/settings', {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        redirect: 'error',
      });
      if (!response.ok) throw new Error();
      dom.settings.close();
      showToast(t('saved'), 'success');
      await loadEvents({ isRefresh: true, quiet: true, preservePosition: true });
    } catch {
      showError(t('saveFailed'));
    } finally {
      save.disabled = false;
    }
  });
}

function wireFilters() {
  dom.filterClose.append(createIcon('close'));
  dom.filterToggle.addEventListener('click', () => {
    populateFilters(state.filters);
    if (typeof dom.filterDialog.showModal === 'function') {
      dom.filterDialog.showModal();
    } else {
      dom.filterDialog.setAttribute('open', '');
    }
  });

  dom.filterClose.addEventListener('click', () => closeDialog(dom.filterDialog));
  dom.filterApply.addEventListener('click', () => {
    state.filters = selectedFilters();
    closeDialog(dom.filterDialog);
    reconcileFeed({ preservePosition: false });
  });
  dom.filterReset.addEventListener('click', () => populateFilters(defaultFilters()));
  dom.filterDialog.addEventListener('change', updateFilterCounts);
  wireDialogBackdropDismiss(dom.filterDialog);
}

function wireReplies() {
  dom.signoutButton.addEventListener('click', () => {
    setStoredToken('');
    closeDialog(dom.settings);
    state.authRequired = true;
    showScreen('auth');
    dom.authError.hidden = true;
    dom.passcodeInput.value = '';
    dom.passcodeInput.focus();
  });

  // Passcode login
  dom.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = dom.passcodeInput.value.trim();
    if (!token) {
      dom.authError.hidden = false;
      dom.authError.textContent = t('enterPasscode');
      dom.passcodeInput.focus();
      return;
    }
    dom.authError.hidden = true;
    dom.authSubmit.disabled = true;
    setStoredToken(token);
    await loadEvents({ isRefresh: false });
    dom.authSubmit.disabled = false;
  });

  // Comment / answer dialog
  dom.commentClose.addEventListener('click', () => closeDialog(dom.commentDialog));
  dom.commentCancel.addEventListener('click', () => closeDialog(dom.commentDialog));
  wireDialogBackdropDismiss(dom.commentDialog);

  dom.commentInput.addEventListener('input', () => {
    dom.commentError.hidden = true;
    updateCommentSubmitState();
    if (!dom.quickChips.hidden) {
      renderQuickChips();
    }
  });

  dom.commentInput.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (!dom.commentSubmit.disabled) {
        dom.commentForm.requestSubmit();
      }
    }
  });

  dom.commentForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const event = getEventById(state.activeCommentEventId);
    if (!event) {
      closeDialog(dom.commentDialog);
      return;
    }
    const text = dom.commentInput.value.trim();
    if (!text) {
      dom.commentError.hidden = false;
      dom.commentError.textContent = t('enterReply');
      dom.commentInput.focus();
      return;
    }

    dom.commentSubmit.disabled = true;
    const ok = await handleAction(event, 'comment', text);
    dom.commentSubmit.disabled = false;
    if (ok) {
      closeDialog(dom.commentDialog);
    }
  });

  // Desktop & keyboard triage shortcuts
  document.addEventListener('keydown', (e) => {
    if (state.authRequired) return;
    if (document.querySelector('dialog[open]')) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (['ArrowLeft', 'ArrowRight', 'c', 'C', 'с', 'С'].includes(e.key)) syncVisibleCard();

    const visible = getVisibleEvents();
    if (visible.length === 0) return;
    let idx = visible.findIndex((item) => item.id === state.activeEventId);
    if (idx < 0) idx = 0;
    const current = visible[idx];

    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      scrollToCardIndex(idx + 1);
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      scrollToCardIndex(idx - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      handleAction(current, 'approve', null, { animateDirection: 'right' });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      handleAction(current, 'skip', null, { animateDirection: 'left' });
    } else if (e.key === 'c' || e.key === 'C' || e.key === 'с' || e.key === 'С') {
      e.preventDefault();
      openCommentSheet(current, { requireAnswer: current.status === 'pending_question' });
    } else if (e.key === 'r' || e.key === 'R' || e.key === 'к' || e.key === 'К') {
      e.preventDefault();
      loadEvents({ isRefresh: true });
    }
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return;
  }
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Ignore registration failures in restricted environments
    });
  });
}

localize();
wireEvents();
registerServiceWorker();
loadEvents({ isRefresh: false });

setInterval(() => {
  if (!document.hidden && !state.authRequired && !state.inFlightIds.size && !document.querySelector('dialog[open]')) {
    loadEvents({ isRefresh: true, quiet: true });
  }
}, 15000);
