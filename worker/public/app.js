const TOKEN_STORAGE_KEY = 't3_swipe_token';

const STATUS_META = {
  turn_completed: { label: 'Готово', tone: 'done' },
  pending_question: { label: 'Нужен ответ', tone: 'question' },
  pr_ready: { label: 'PR готов', tone: 'pr' },
  error: { label: 'Ошибка', tone: 'error' },
};

const STATUS_ORDER = ['pending_question', 'pr_ready', 'error', 'turn_completed'];

const DELIVERY_META = {
  queued: { label: 'В очереди', detail: 'Ожидает доставки в тред', tone: 'warning' },
  delivered: { label: 'Доставлено', detail: 'Отправлено в тред', tone: 'success' },
  dry_run: { label: 'Тестовый прогон', detail: 'Действие записано без отправки', tone: 'info' },
  skipped: { label: 'Пропущено', detail: 'Скрыто из очереди при обновлении', tone: 'neutral' },
  failed: { label: 'Ошибка доставки', detail: 'Проверьте связь и статус треда', tone: 'error' },
  uncertain: { label: 'Статус неясен', detail: 'Не удалось подтвердить доставку', tone: 'warning' },
};

const COMPLETED_DELIVERIES = new Set(['delivered', 'dry_run', 'skipped']);
const LOCKED_DELIVERIES = new Set(Object.keys(DELIVERY_META));
const QUICK_CHIPS = ['Продолжай', 'Покажи diff', 'Сделай тесты', 'Стоп'];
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
  filters: {
    project: 'all',
    status: 'all',
    showCompleted: false,
  },
  initialLoadDone: false,
  hiddenCompletedIds: new Set(),
  sessionDecisions: new Map(), // eventId -> { delivery, kind, text, at }
  inFlightIds: new Set(),
  activeCommentEventId: null,
  authRequired: false,
  loading: false,
  toastTimers: new Set(),
  cardRefs: new Map(), // eventId -> { root, gestureLayer, mediaEl, ... }
};

const dom = {
  topbar: document.getElementById('topbar'),
  filterToggle: document.getElementById('filter-toggle'),
  filterLabel: document.getElementById('filter-label'),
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
  statusFilterChips: document.getElementById('status-filter-chips'),
  projectFilterChips: document.getElementById('project-filter-chips'),
  showCompletedToggle: document.getElementById('show-completed-toggle'),
  hiddenCompletedHint: document.getElementById('hidden-completed-hint'),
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

function safeExternalUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const resolved = new URL(trimmed, window.location.origin);
    if (resolved.protocol !== 't3-thread:' && resolved.protocol !== 'https:') return null;
    return resolved.href;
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
  if (diffSec < 45) return 'только что';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} мин назад`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours} ч назад`;
  if (diffHours < 48) return 'вчера';
  try {
    return new Intl.DateTimeFormat('ru-RU', {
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

async function apiGetEvents() {
  const response = await fetch('/api/events', {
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

async function apiPostAction({ eventId, kind, text }) {
  const body = {
    event_id: eventId,
    kind,
    id: makeUuid(),
  };
  if (kind === 'comment') {
    body.text = text;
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

function normalizeEvent(raw) {
  const status = Object.hasOwn(STATUS_META, raw?.status) ? raw.status : 'turn_completed';
  const delivery = raw?.delivery && Object.hasOwn(DELIVERY_META, raw.delivery) ? raw.delivery : null;
  return {
    id: String(raw?.id ?? ''),
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Событие без заголовка',
    project: typeof raw?.project === 'string' && raw.project.trim() ? raw.project.trim() : 'Проект',
    branch: typeof raw?.branch === 'string' ? raw.branch.trim() : '',
    status,
    summary: typeof raw?.summary === 'string' ? raw.summary.trim() : '',
    url: safeExternalUrl(raw?.url),
    created_at: typeof raw?.created_at === 'string' ? raw.created_at : '',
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

function getVisibleEvents() {
  return state.events.filter((event) => {
    if (!state.filters.showCompleted && state.hiddenCompletedIds.has(event.id)) {
      return false;
    }
    if (state.filters.project !== 'all' && event.project !== state.filters.project) {
      return false;
    }
    if (state.filters.status !== 'all' && event.status !== state.filters.status) {
      return false;
    }
    return true;
  });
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
  dom.signoutRow.hidden = !getStoredToken();
}

function updateTopbar(visibleEvents) {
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

  if (hasFilters) {
    dom.emptyTitle.textContent = 'Нет событий по фильтру';
    dom.emptyCopy.textContent = 'Сбросьте фильтр, чтобы увидеть остальные карточки.';
    dom.emptyPrimary.textContent = 'Сбросить фильтры';
    dom.emptyPrimary.dataset.action = 'reset';
    dom.emptySecondary.hidden = hiddenCount === 0 || state.filters.showCompleted;
    dom.emptySecondary.textContent = 'Показать завершённые';
  } else if (hiddenCount > 0) {
    const noun = pluralRu(hiddenCount, 'завершённое событие', 'завершённых события', 'завершённых событий');
    dom.emptyTitle.textContent = 'Всё разобрано';
    dom.emptyCopy.textContent = `Скрыто ${hiddenCount} ${noun}. Потяните или обновите, чтобы проверить новые.`;
    dom.emptyPrimary.textContent = 'Обновить';
    dom.emptyPrimary.dataset.action = 'refresh';
    dom.emptySecondary.hidden = false;
    dom.emptySecondary.textContent = 'Показать завершённые';
  } else {
    dom.emptyTitle.textContent = 'Лента пуста';
    dom.emptyCopy.textContent = 'Когда агенты завершат шаг или зададут вопрос, карточки появятся здесь.';
    dom.emptyPrimary.textContent = 'Обновить';
    dom.emptyPrimary.dataset.action = 'refresh';
    dom.emptySecondary.hidden = true;
  }
}

/* ---------- Card rendering & in-place reconciliation ---------- */

function createDeliveryBanner(event) {
  const delivery = getEffectiveDelivery(event);
  if (!delivery) return null;
  const meta = DELIVERY_META[delivery];
  const banner = document.createElement('div');
  banner.className = 'delivery-banner';
  banner.dataset.delivery = delivery;

  const iconName =
    delivery === 'delivered'
      ? 'check'
      : delivery === 'queued'
        ? 'clock'
        : delivery === 'skipped'
          ? 'close'
          : 'alert';
  banner.append(createIcon(iconName, 18));

  const textWrap = document.createElement('div');
  textWrap.className = 'delivery-banner-text';

  const label = document.createElement('span');
  label.textContent = meta.label;
  textWrap.append(label);

  const detail = getEffectiveDecisionDetail(event);
  if (detail) {
    const detailEl = document.createElement('span');
    detailEl.className = 'delivery-banner-detail';
    detailEl.textContent = detail;
    textWrap.append(detailEl);
  }

  banner.append(textWrap);
  return banner;
}

function updateCardContent(ref, event) {
  const statusMeta = STATUS_META[event.status];
  const delivery = getEffectiveDelivery(event);
  const isLocked = state.inFlightIds.has(event.id) || (delivery !== null && LOCKED_DELIVERIES.has(delivery));
  const isQuestion = event.status === 'pending_question';

  ref.root.dataset.status = event.status;
  ref.statusBadge.dataset.status = event.status;
  ref.statusLabel.textContent = statusMeta.label;
  ref.projectEl.textContent = event.project;

  if (event.branch) {
    ref.branchEl.hidden = false;
    ref.branchEl.textContent = event.branch;
  } else {
    ref.branchEl.hidden = true;
    ref.branchEl.textContent = '';
  }

  ref.titleEl.textContent = event.title;
  ref.summaryEl.hidden = !event.summary;
  ref.summaryEl.textContent = event.summary;

  if (event.url) {
    ref.linkEl.hidden = false;
    ref.linkEl.href = event.url;
  } else {
    ref.linkEl.hidden = true;
    ref.linkEl.removeAttribute('href');
  }

  ref.timeEl.textContent = formatRelativeTime(event.created_at);
  ref.timeEl.dateTime = event.created_at || '';

  // Refresh swipe reveal cue text
  ref.approveCueLabel.textContent = isQuestion ? 'Ответить' : 'Принять';

  // Refresh delivery banner in place
  const nextBanner = createDeliveryBanner(event);
  if (ref.deliveryBanner && nextBanner) {
    ref.deliveryBanner.replaceWith(nextBanner);
    ref.deliveryBanner = nextBanner;
  } else if (ref.deliveryBanner && !nextBanner) {
    ref.deliveryBanner.remove();
    ref.deliveryBanner = null;
  } else if (!ref.deliveryBanner && nextBanner) {
    ref.contentEl.insertBefore(nextBanner, ref.actionDock);
    ref.deliveryBanner = nextBanner;
  }

  // Refresh media only if URL changed
  if (ref.currentMediaUrl !== event.media_url) {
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
      : 'Отправляется...'
    : isQuestion
      ? 'Ответить'
      : 'Принять';

  const nextIcon = isQuestion ? 'reply' : 'check';
  if (ref.primaryIconName !== nextIcon) {
    const newIcon = createIcon(nextIcon, 19);
    ref.primaryIcon.replaceWith(newIcon);
    ref.primaryIcon = newIcon;
    ref.primaryIconName = nextIcon;
  }
}

function buildCardElement(event) {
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
  approveCue.append(createIcon(event.status === 'pending_question' ? 'reply' : 'check', 30));
  const approveCueLabel = document.createElement('span');
  approveCueLabel.textContent = event.status === 'pending_question' ? 'Ответить' : 'Принять';
  approveCue.append(approveCueLabel);

  const skipCue = document.createElement('div');
  skipCue.className = 'swipe-cue swipe-cue--skip';
  skipCue.append(createIcon('close', 30));
  const skipCueLabel = document.createElement('span');
  skipCueLabel.textContent = 'Пропустить';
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

  const scrim = document.createElement('div');
  scrim.className = 'card-scrim';
  scrim.setAttribute('aria-hidden', 'true');
  gestureLayer.append(scrim);

  const contentEl = document.createElement('div');
  contentEl.className = 'card-content';

  const metaRow = document.createElement('div');
  metaRow.className = 'card-meta-row';

  const statusBadge = document.createElement('span');
  statusBadge.className = 'status-badge';
  statusBadge.dataset.status = event.status;
  const statusDot = document.createElement('span');
  statusDot.className = 'status-dot';
  statusDot.setAttribute('aria-hidden', 'true');
  const statusLabel = document.createElement('span');
  statusBadge.append(statusDot, statusLabel);

  const projectEl = document.createElement('span');
  projectEl.className = 'meta-project';

  const branchEl = document.createElement('span');
  branchEl.className = 'meta-branch';

  metaRow.append(statusBadge, projectEl, branchEl);

  const titleEl = document.createElement('h2');
  titleEl.className = 'card-title';

  const summaryEl = document.createElement('p');
  summaryEl.className = 'card-summary';

  const linkRow = document.createElement('div');
  linkRow.className = 'card-link-row';

  const linkEl = document.createElement('a');
  linkEl.className = 'thread-link';
  linkEl.target = '_blank';
  linkEl.rel = 'noopener noreferrer';
  linkEl.append(createIcon('external', 15));
  const linkText = document.createElement('span');
  linkText.textContent = 'Открыть тред';
  linkEl.append(linkText);

  const timeEl = document.createElement('time');
  timeEl.className = 'card-time';

  linkRow.append(linkEl, timeEl);

  const actionDock = document.createElement('div');
  actionDock.className = 'action-dock';

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'action-icon-btn';
  skipBtn.dataset.control = 'skip';
  skipBtn.setAttribute('aria-label', 'Пропустить');
  skipBtn.title = 'Пропустить';
  skipBtn.append(createIcon('close', 22));

  const primaryBtn = document.createElement('button');
  primaryBtn.type = 'button';
  primaryBtn.className = 'action-primary-btn';
  primaryBtn.dataset.control = 'primary';
  const primaryIcon = createIcon('check', 19);
  const primaryLabel = document.createElement('span');
  primaryBtn.append(primaryIcon, primaryLabel);

  const commentBtn = document.createElement('button');
  commentBtn.type = 'button';
  commentBtn.className = 'action-icon-btn';
  commentBtn.dataset.control = 'comment';
  commentBtn.setAttribute('aria-label', 'Комментарий');
  commentBtn.title = 'Комментарий';
  commentBtn.append(createIcon('comment', 21));

  actionDock.append(skipBtn, primaryBtn, commentBtn);

  contentEl.append(metaRow, titleEl, summaryEl, linkRow, actionDock);
  gestureLayer.append(contentEl);
  root.append(gestureLayer);

  const ref = {
    root,
    gestureLayer,
    mediaWrap,
    mediaEl: null,
    currentMediaUrl: undefined,
    contentEl,
    statusBadge,
    statusLabel,
    projectEl,
    branchEl,
    titleEl,
    summaryEl,
    linkEl,
    timeEl,
    approveCueLabel,
    deliveryBanner: null,
    actionDock,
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
    if (current.status === 'pending_question') {
      openCommentSheet(current, { requireAnswer: true });
    } else {
      handleAction(current, 'approve', null, { animateDirection: 'right' });
    }
  });

  commentBtn.addEventListener('click', () => {
    const current = getEventById(event.id);
    if (current) openCommentSheet(current, { requireAnswer: current.status === 'pending_question' });
  });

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
    const isBlocked =
      !event || state.inFlightIds.has(eventId) || (delivery !== null && LOCKED_DELIVERIES.has(delivery));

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
    const isBlocked =
      !event || state.inFlightIds.has(eventId) || (delivery !== null && LOCKED_DELIVERIES.has(delivery));
    const threshold = Math.min(104, ref.root.clientWidth * 0.27);

    if (isBlocked || Math.abs(finalDx) < threshold) {
      resetVisual(true);
      return;
    }

    if (finalDx < 0) {
      resetVisual(false);
      handleAction(event, 'skip', null, { animateDirection: 'left' });
    } else if (event.status === 'pending_question') {
      resetVisual(true);
      openCommentSheet(event, { requireAnswer: true });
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
  else if (snapshot.control === 'primary') target = ref.primaryBtn;
  else if (snapshot.control === 'comment') target = ref.commentBtn;
  else if (snapshot.control === 'link') target = ref.linkEl;
  if (target && !target.disabled && !target.hidden) {
    target.focus({ preventScroll: true });
  }
}

let snapObserver = null;

function observeFeedCards() {
  if ('onscrollsnapchange' in HTMLElement.prototype) {
    return;
  }
  if (snapObserver) {
    snapObserver.disconnect();
  }
  snapObserver = new IntersectionObserver(
    (entries) => {
      let best = null;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        if (!best || entry.intersectionRatio > best.intersectionRatio) {
          best = entry;
        }
      }
      if (best && best.intersectionRatio >= 0.55) {
        const id = best.target.dataset.eventId;
        if (id && id !== state.activeEventId) {
          state.activeEventId = id;
          updateTopbar(getVisibleEvents());
        }
      }
    },
    {
      root: dom.feed,
      threshold: [0.55, 0.85],
    },
  );
  for (const child of dom.feed.children) {
    snapObserver.observe(child);
  }
}

function reconcileFeed({ preservePosition = true } = {}) {
  const focusSnap = preservePosition ? captureFocusSnapshot() : null;
  const prevActiveId = state.activeEventId;
  const visible = getVisibleEvents();

  if (state.authRequired) {
    showScreen('auth');
    return;
  }

  if (visible.length === 0) {
    updateEmptyState();
    updateTopbar(visible);
    showScreen('empty');
    return;
  }

  showScreen('feed');

  const visibleIds = new Set(visible.map((e) => e.id));

  // Remove stale card nodes
  for (const [id, ref] of state.cardRefs.entries()) {
    if (!visibleIds.has(id)) {
      ref.root.remove();
      state.cardRefs.delete(id);
    }
  }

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

    if (ref.root !== cursor) {
      dom.feed.insertBefore(ref.root, cursor);
    } else {
      cursor = cursor.nextElementSibling;
    }
  }

  observeFeedCards();

  // Keep user's anchored card position
  let targetId = prevActiveId && visibleIds.has(prevActiveId) ? prevActiveId : visible[0].id;
  state.activeEventId = targetId;
  const targetRef = state.cardRefs.get(targetId);
  if (preservePosition && targetRef) {
    dom.feed.scrollTo({ top: targetRef.root.offsetTop, behavior: 'auto' });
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
  const idx = visible.findIndex((e) => e.id === eventId);
  if (idx >= 0 && idx < visible.length - 1 && state.activeEventId === eventId) {
    scrollToCardIndex(idx + 1);
  }
}

/* ---------- Actions ---------- */

async function handleAction(event, kind, text, { animateDirection = null } = {}) {
  const existingDelivery = getEffectiveDelivery(event);
  if (state.inFlightIds.has(event.id)) return false;
  if (existingDelivery && LOCKED_DELIVERIES.has(existingDelivery)) {
    showToast(`Уже обработано: ${DELIVERY_META[existingDelivery].label}`, 'warning');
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

    const meta = DELIVERY_META[delivery];
    showToast(meta.label, meta.tone === 'info' ? 'neutral' : meta.tone);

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
      dom.authError.textContent = 'Сессия истекла. Введите код доступа снова.';
      dom.passcodeInput.focus();
      return false;
    }

    if (err.status === 409) {
      showToast('По этому событию решение уже принято', 'warning');
      loadEvents({ isRefresh: true, quiet: true });
      return false;
    }

    showToast('Не удалось отправить действие. Попробуйте ещё раз.', 'error');
    return false;
  }
}

/* ---------- Loading & refreshing ---------- */

async function loadEvents({ isRefresh = false, quiet = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  dom.refreshButton.classList.add('is-spinning');
  if (!isRefresh && !state.initialLoadDone) {
    showScreen('loading');
  }

  try {
    const rawEvents = await apiGetEvents();
    const normalized = rawEvents
      .map(normalizeEvent)
      .filter((e) => e.id.length > 0);

    // Keep queued/completed local feedback intact during in-app refreshes
    for (const event of normalized) {
      const local = state.sessionDecisions.get(event.id);
      if (local && (!event.delivery)) {
        event.delivery = local.delivery;
      }
    }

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
      a.localeCompare(b, 'ru'),
    );

    if (state.filters.project !== 'all' && !state.projects.includes(state.filters.project)) {
      state.filters.project = 'all';
    }

    state.authRequired = false;
    renderFilterChips();
    reconcileFeed({ preservePosition: isRefresh });
    if (isRefresh && !quiet) {
      showToast('Лента обновлена', 'neutral');
    }
  } catch (err) {
    if (err.status === 401) {
      state.authRequired = true;
      showScreen('auth');
      if (getStoredToken()) {
        setStoredToken('');
        dom.authError.hidden = false;
        dom.authError.textContent = 'Неверный код доступа. Попробуйте ещё раз.';
      } else {
        dom.authError.hidden = true;
      }
      dom.passcodeInput.focus();
    } else if (isRefresh && state.events.length > 0) {
      showToast('Не удалось обновить. Показываем текущую ленту.', 'error');
    } else {
      dom.errorCopy.textContent =
        err.message === 'INVALID_PAYLOAD'
          ? 'Сервер вернул неожиданный формат данных.'
          : 'Проверьте соединение и попробуйте снова.';
      showScreen('error');
    }
  } finally {
    state.loading = false;
    dom.refreshButton.classList.remove('is-spinning');
  }
}

/* ---------- Filters dialog ---------- */

function renderFilterChips() {
  // Status chips
  dom.statusFilterChips.replaceChildren();
  const statusOptions = [
    { value: 'all', label: 'Все' },
    ...STATUS_ORDER.map((status) => ({ value: status, label: STATUS_META[status].label })),
  ];
  for (const opt of statusOptions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-button';
    btn.textContent = opt.label;
    btn.setAttribute('aria-pressed', String(state.filters.status === opt.value));
    btn.addEventListener('click', () => {
      state.filters.status = opt.value;
      renderFilterChips();
      reconcileFeed({ preservePosition: false });
    });
    dom.statusFilterChips.append(btn);
  }

  // Project chips
  dom.projectFilterChips.replaceChildren();
  const projectOptions = [
    { value: 'all', label: 'Все' },
    ...state.projects.map((project) => ({ value: project, label: project })),
  ];
  for (const opt of projectOptions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-button';
    btn.textContent = opt.label;
    btn.setAttribute('aria-pressed', String(state.filters.project === opt.value));
    btn.addEventListener('click', () => {
      state.filters.project = opt.value;
      renderFilterChips();
      reconcileFeed({ preservePosition: false });
    });
    dom.projectFilterChips.append(btn);
  }

  dom.showCompletedToggle.checked = state.filters.showCompleted;
  const hiddenCount = getHiddenCompletedCount();
  dom.hiddenCompletedHint.textContent =
    hiddenCount > 0
      ? `Скрыто: ${hiddenCount}`
      : 'Нет скрытых завершённых карточек';

  dom.signoutRow.hidden = !getStoredToken();
}

function resetFilters() {
  state.filters.project = 'all';
  state.filters.status = 'all';
  state.filters.showCompleted = false;
  renderFilterChips();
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
  state.activeCommentEventId = event.id;
  dom.commentDialogTitle.textContent = requireAnswer ? 'Ответ на вопрос' : 'Комментарий';
  dom.commentTarget.textContent = requireAnswer ? event.summary : event.title;
  dom.commentHint.hidden = !requireAnswer;
  dom.quickChips.hidden = requireAnswer;
  dom.commentInputLabel.textContent = requireAnswer ? 'Ваш ответ' : 'Сообщение';
  dom.commentInput.placeholder = requireAnswer
    ? 'Введите явный ответ для агента...'
    : 'Напишите инструкцию или выберите быстрый ответ...';
  dom.commentSubmit.textContent = requireAnswer ? 'Отправить ответ' : 'Отправить';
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
  // Native scrollsnapchange sync
  if ('onscrollsnapchange' in HTMLElement.prototype) {
    dom.feed.addEventListener('scrollsnapchange', (e) => {
      const target = e.snapTargetBlock;
      if (target && target.dataset.eventId) {
        state.activeEventId = target.dataset.eventId;
        updateTopbar(getVisibleEvents());
      }
    });
  }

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
    renderFilterChips();
    reconcileFeed({ preservePosition: false });
  });

  dom.filterToggle.addEventListener('click', () => {
    renderFilterChips();
    if (typeof dom.filterDialog.showModal === 'function') {
      dom.filterDialog.showModal();
    } else {
      dom.filterDialog.setAttribute('open', '');
    }
  });

  dom.filterClose.addEventListener('click', () => closeDialog(dom.filterDialog));
  dom.filterApply.addEventListener('click', () => closeDialog(dom.filterDialog));
  dom.filterReset.addEventListener('click', resetFilters);
  wireDialogBackdropDismiss(dom.filterDialog);

  dom.showCompletedToggle.addEventListener('change', () => {
    state.filters.showCompleted = dom.showCompletedToggle.checked;
    reconcileFeed({ preservePosition: false });
  });

  dom.signoutButton.addEventListener('click', () => {
    setStoredToken('');
    closeDialog(dom.filterDialog);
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
      dom.authError.textContent = 'Введите код доступа.';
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
      dom.commentError.textContent = 'Введите текст ответа перед отправкой.';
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
    if (dom.filterDialog.open || dom.commentDialog.open) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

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
      if (current.status === 'pending_question') {
        openCommentSheet(current, { requireAnswer: true });
      } else {
        handleAction(current, 'approve', null, { animateDirection: 'right' });
      }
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

wireEvents();
registerServiceWorker();
loadEvents({ isRefresh: false });

setInterval(() => {
  if (!document.hidden && !state.authRequired && !state.inFlightIds.size && !document.querySelector('dialog[open]')) {
    loadEvents({ isRefresh: true, quiet: true });
  }
}, 15000);
