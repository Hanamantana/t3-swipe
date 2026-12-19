import { language } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const COPY = {
  en: {
    swipeLeft: 'Swipe left',
    swipeRight: 'Swipe right',
    option: 'Option',
    options: 'Options',
    zoomImage: 'Inspect image',
    close: 'Close',
    cancel: 'Cancel',
    sendAnswer: 'Send answer',
    sending: 'Sending\u2026',
    answerQuestions: 'Answer',
    chooseOption: 'Choose an option',
    viewGallery: 'View images',
    questionsCount: (n) => `${n} ${n === 1 ? 'question' : 'questions'}`,
    optional: 'Optional',
    required: 'Required',
    multiHint: 'Choose one or more',
    customLabel: 'Other answer',
    customPlaceholder: 'Type your own answer\u2026',
    customOrLabel: 'Or type your own answer',
    commentLabel: 'Comment (optional)',
    commentPlaceholder: 'Add a note for the agent\u2026',
    missingRequired: (title) => `Choose an option or enter an answer for "${title}".`,
    missingAny: 'Select an option or write an answer before sending.',
    sendFailed: 'Could not send your decision. Try again.',
    imageFailed: 'Could not load image',
    imageAlt: (label, idx) => (label ? `Image for ${label}` : `Image ${idx + 1}`),
    prevImage: 'Previous image',
    nextImage: 'Next image',
    zoomIn: 'Zoom in',
    zoomOut: 'Fit image',
    sideBySide: 'Side by side',
    singleView: 'Single view',
    compareLabel: 'Comparison',
    galleryLabel: 'Gallery',
    sourceMcp: 'MCP',
    selected: 'Selected',
    noOptions: 'No choices available for this event.',
    dialogTitle: 'Choose an answer',
    reviewTitle: 'Review details',
    later: 'Later',
    openDetails: 'Details & custom reply',
    moreOptions: (n) => `+${n} more`,
    answeredSummary: (label) => `Selected: ${label}`,
    imageCounter: (i, total) => `${i} / ${total}`,
    orMore: 'Open to answer',
  },
  ru: {
    swipeLeft: 'Свайп влево',
    swipeRight: 'Свайп вправо',
    option: 'Вариант',
    options: 'Варианты',
    zoomImage: 'Открыть крупно',
    close: 'Закрыть',
    cancel: 'Отмена',
    sendAnswer: 'Отправить ответ',
    sending: 'Отправляется\u2026',
    answerQuestions: 'Ответить',
    chooseOption: 'Выбрать вариант',
    viewGallery: 'Открыть изображения',
    questionsCount: (n) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      if (mod10 === 1 && mod100 !== 11) return `${n} вопрос`;
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} вопроса`;
      return `${n} вопросов`;
    },
    optional: 'Необязательно',
    required: 'Обязательно',
    multiHint: 'Можно выбрать несколько',
    customLabel: 'Свой вариант',
    customPlaceholder: 'Введите свой ответ\u2026',
    customOrLabel: 'Или введите свой вариант',
    commentLabel: 'Комментарий (необязательно)',
    commentPlaceholder: 'Добавьте заметку для агента\u2026',
    missingRequired: (title) => `Выберите вариант или введите ответ для «${title}».`,
    missingAny: 'Выберите вариант или введите ответ перед отправкой.',
    sendFailed: 'Не удалось отправить решение. Попробуйте ещё раз.',
    imageFailed: 'Не удалось загрузить изображение',
    imageAlt: (label, idx) => (label ? `Изображение: ${label}` : `Изображение ${idx + 1}`),
    prevImage: 'Предыдущее изображение',
    nextImage: 'Следующее изображение',
    zoomIn: 'Увеличить',
    zoomOut: 'По размеру',
    sideBySide: 'Рядом',
    singleView: 'По одному',
    compareLabel: 'Сравнение',
    galleryLabel: 'Галерея',
    sourceMcp: 'MCP',
    selected: 'Выбрано',
    noOptions: 'Для этого события нет доступных вариантов.',
    dialogTitle: 'Выберите ответ',
    reviewTitle: 'Детали проверки',
    later: 'Позже',
    openDetails: 'Подробнее и свой ответ',
    moreOptions: (n) => `Ещё ${n}`,
    answeredSummary: (label) => `Выбрано: ${label}`,
    imageCounter: (i, total) => `${i} / ${total}`,
    orMore: 'Открыть для ответа',
  },
};

function getCopy() {
  return COPY[language === 'ru' ? 'ru' : 'en'];
}

const VALID_SOURCES = new Set(['native', 'mcp']);
const VALID_TYPES = new Set(['decision', 'choice', 'compare', 'review']);
const SUPPORTS_CLOSED_BY = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

let mountCounter = 0;

function safeRelativeMediaUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//') || trimmed.includes('\\')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, window.location.origin);
    if (resolved.origin !== window.location.origin) return null;
    if (!resolved.pathname.startsWith('/')) return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}

function asText(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function createSvg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function icon(name, size = 18) {
  const svg = createSvg('svg', {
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

  if (name === 'arrow-left') {
    svg.append(
      createSvg('line', { x1: 19, y1: 12, x2: 5, y2: 12 }),
      createSvg('polyline', { points: '12 19 5 12 12 5' }),
    );
  } else if (name === 'arrow-right') {
    svg.append(
      createSvg('line', { x1: 5, y1: 12, x2: 19, y2: 12 }),
      createSvg('polyline', { points: '12 5 19 12 12 19' }),
    );
  } else if (name === 'chevron-left') {
    svg.append(createSvg('polyline', { points: '15 18 9 12 15 6' }));
  } else if (name === 'chevron-right') {
    svg.append(createSvg('polyline', { points: '9 18 15 12 9 6' }));
  } else if (name === 'close') {
    svg.append(
      createSvg('line', { x1: 18, y1: 6, x2: 6, y2: 18 }),
      createSvg('line', { x1: 6, y1: 6, x2: 18, y2: 18 }),
    );
  } else if (name === 'check') {
    svg.append(createSvg('polyline', { points: '20 6 9 17 4 12' }));
  } else if (name === 'zoom-in') {
    svg.append(
      createSvg('circle', { cx: 11, cy: 11, r: 7 }),
      createSvg('line', { x1: 21, y1: 21, x2: 16.65, y2: 16.65 }),
      createSvg('line', { x1: 11, y1: 8, x2: 11, y2: 14 }),
      createSvg('line', { x1: 8, y1: 11, x2: 14, y2: 11 }),
    );
  } else if (name === 'zoom-out') {
    svg.append(
      createSvg('circle', { cx: 11, cy: 11, r: 7 }),
      createSvg('line', { x1: 21, y1: 21, x2: 16.65, y2: 16.65 }),
      createSvg('line', { x1: 8, y1: 11, x2: 14, y2: 11 }),
    );
  } else if (name === 'columns') {
    svg.append(
      createSvg('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
      createSvg('line', { x1: 12, y1: 4, x2: 12, y2: 20 }),
    );
  } else if (name === 'square') {
    svg.append(createSvg('rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }));
  } else if (name === 'list') {
    svg.append(
      createSvg('line', { x1: 8, y1: 6, x2: 21, y2: 6 }),
      createSvg('line', { x1: 8, y1: 12, x2: 21, y2: 12 }),
      createSvg('line', { x1: 8, y1: 18, x2: 21, y2: 18 }),
      createSvg('circle', { cx: 4, cy: 6, r: 1 }),
      createSvg('circle', { cx: 4, cy: 12, r: 1 }),
      createSvg('circle', { cx: 4, cy: 18, r: 1 }),
    );
  } else if (name === 'image') {
    svg.append(
      createSvg('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
      createSvg('circle', { cx: 9, cy: 10, r: 1.5 }),
      createSvg('polyline', { points: '21 16 16 11 5 20' }),
    );
  } else if (name === 'alert') {
    svg.append(
      createSvg('circle', { cx: 12, cy: 12, r: 9 }),
      createSvg('line', { x1: 12, y1: 8, x2: 12, y2: 12.5 }),
      createSvg('line', { x1: 12, y1: 16, x2: 12.01, y2: 16 }),
    );
  }

  return svg;
}

// The label is always authoritative. Use a neutral arrow for unfamiliar choices.
function symbolFor(label, index) {
  const symbols = [
    [/bottom tab|вкладки снизу|нижн.*(вклад|навигац)/i,'M7 2h10v20H7zM7 16h10M9 19h.2m2.6 0h.2m2.6 0h.2'],
    [/sidebar|боков.*(панел|меню)/i,'M2 4h20v16H2zM9 4v16M4.5 8h2M4.5 11h2M4.5 14h2'],
    [/postgres|mysql|sql(ite)?|база данных/i,'M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0'],
    [/cloud|облак|\bd1\b/i,'M6 19a5 5 0 1 1 0-10 7 7 0 0 1 13 1 4.5 4.5 0 0 1-1 9Z'],
    [/mobile|ios|android|мобил/i,'M6 2h12v20H6zM10 19h4'],
    [/desktop|десктоп/i,'M2 4h20v13H2zM12 17v4M8 21h8'],
    [/^(yes|да|подтвердить|accept|approve)$/i,'M4 12l5 5L20 6'],
    [/^(no|нет|отменить|cancel|reject)$/i,'M5 5l14 14M5 19 19 5'],
  ];
  const d = symbols.find(([pattern]) => pattern.test(label))?.[1] ??
    (index ? 'M3 12h18m-7-7 7 7-7 7' : 'M21 12H3m7-7-7 7 7 7');
  const svg = createSvg('svg', {viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.3,'stroke-linecap':'round','stroke-linejoin':'round'});
  svg.append(createSvg('path',{d}));
  return svg;
}

function normalizeInteraction(event, strings) {
  const raw = event?.interaction;
  if (!raw || typeof raw !== 'object') return null;
  const type = VALID_TYPES.has(raw.type) ? raw.type : 'decision';
  const source = VALID_SOURCES.has(raw.source) ? raw.source : 'native';

  const mediaUrls = Array.isArray(event?.media_urls)
    ? event.media_urls.map(safeRelativeMediaUrl)
    : [];

  const validMediaCount = mediaUrls.filter(Boolean).length;

  const rawQuestions = Array.isArray(raw.questions) ? raw.questions : [];
  const questions = rawQuestions
    .filter((q) => q && typeof q === 'object')
    .map((q, qIdx) => {
      const rawOptions = Array.isArray(q.options) ? q.options : [];
      const options = rawOptions
        .filter((o) => o && typeof o === 'object')
        .map((o, oIdx) => {
          const mediaIndex =
            Number.isInteger(o.mediaIndex) && o.mediaIndex >= 0 && o.mediaIndex < mediaUrls.length && mediaUrls[o.mediaIndex]
              ? o.mediaIndex
              : null;
          return {
            index: oIdx,
            label: asText(o.label) || `${strings.option} ${oIdx + 1}`,
            description: asText(o.description),
            mediaIndex,
          };
        });

      const multiSelect = Boolean(q.multiSelect);
      const allowCustomAnswer = Boolean(q.allowCustomAnswer);
      const required = q.required !== undefined ? Boolean(q.required) : true;
      const header = asText(q.header);
      const question = asText(q.question) || (qIdx === 0 ? asText(event?.title) : '');

      return {
        id: asText(q.id, `q-${qIdx}`),
        header,
        question,
        options,
        multiSelect,
        allowCustomAnswer,
        required,
      };
    });

  // For compare cards with 2 options and 2+ images, implicitly map options 0/1 to images 0/1 when omitted.
  if (
    type === 'compare' &&
    questions.length === 1 &&
    questions[0].options.length === 2 &&
    questions[0].options[0].mediaIndex === null &&
    questions[0].options[1].mediaIndex === null &&
    mediaUrls.length >= 2 &&
    mediaUrls[0] &&
    mediaUrls[1]
  ) {
    questions[0].options[0].mediaIndex = 0;
    questions[0].options[1].mediaIndex = 1;
  }

  // Gallery indices
  let gallery = [];
  if (Array.isArray(raw.gallery) && raw.gallery.length > 0) {
    const seen = new Set();
    for (const idx of raw.gallery) {
      if (Number.isInteger(idx) && idx >= 0 && idx < mediaUrls.length && mediaUrls[idx] && !seen.has(idx)) {
        seen.add(idx);
        gallery.push(idx);
      }
    }
  } else if (type === 'review' && validMediaCount > 0) {
    gallery = mediaUrls.map((url, idx) => (url ? idx : -1)).filter((idx) => idx >= 0);
  } else {
    const seen = new Set();
    for (const q of questions) {
      for (const opt of q.options) {
        if (opt.mediaIndex !== null && !seen.has(opt.mediaIndex)) {
          seen.add(opt.mediaIndex);
          gallery.push(opt.mediaIndex);
        }
      }
    }
    if (gallery.length === 0 && type === 'compare' && validMediaCount > 0) {
      gallery = mediaUrls.map((url, idx) => (url ? idx : -1)).filter((idx) => idx >= 0);
    }
  }

  if (questions.length === 0 && gallery.length === 0) {
    return null;
  }

  const isBinary =
    ['decision','compare'].includes(type) && questions.length === 1 &&
    !questions[0].multiSelect &&
    questions[0].options.length === 2;

  const comparePair = (() => {
    if (isBinary) {
      const [opt0, opt1] = questions[0].options;
      if (opt0.mediaIndex !== null && opt1.mediaIndex !== null) {
        return [
          { mediaIndex: opt0.mediaIndex, label: opt0.label, description: opt0.description, optionIndex: 0 },
          { mediaIndex: opt1.mediaIndex, label: opt1.label, description: opt1.description, optionIndex: 1 },
        ];
      }
    }
    if (type === 'compare' && gallery.length >= 2) {
      const q0 = questions[0];
      return [
        {
          mediaIndex: gallery[0],
          label: q0?.options[0]?.label || `${strings.option} 1`,
          description: q0?.options[0]?.description || '',
          optionIndex: q0?.options[0] ? 0 : null,
        },
        {
          mediaIndex: gallery[1],
          label: q0?.options[1]?.label || `${strings.option} 2`,
          description: q0?.options[1]?.description || '',
          optionIndex: q0?.options[1] ? 1 : null,
        },
      ];
    }
    return null;
  })();

  return {
    source,
    type,
    questions,
    mediaUrls,
    gallery,
    isBinary,
    comparePair,
    hasCardMedia: Boolean(comparePair || gallery.length > 0),
  };
}

function attachLightDismissFallback(dialog, signal) {
  if (SUPPORTS_CLOSED_BY) return;
  let pressedOutside = false;
  const isOutside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  dialog.addEventListener(
    'pointerdown',
    (e) => {
      pressedOutside = isOutside(e);
    },
    { signal },
  );
  dialog.addEventListener(
    'pointerup',
    (e) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    },
    { signal },
  );
}

function noopHandle() {
  return {
    open() {},
    async choose() {
      return false;
    },
    setLocked() {},
    destroy() {},
  };
}

export function mountDecision(ref, event, options = {}) {
  const { onAnswer, onLater, authHeaders } = options || {};
  const strings = getCopy();

  if (!ref || !ref.root || !ref.contentEl || !ref.mediaWrap) {
    return noopHandle();
  }

  const model = normalizeInteraction(event, strings);
  if (!model) {
    return noopHandle();
  }

  mountCounter += 1;
  const instanceId = `d${mountCounter}`;
  const ac = new AbortController();
  const { signal } = ac;

  let destroyed = false;
  let locked = false;
  let busy = false;
  let activeGalleryIdx = 0;
  let lightboxState = {
    open: false,
    items: [],
    index: 0,
    zoomed: false,
    split: false,
  };

  // Per-question draft state (kept alive when dialog re-opens after cancel/error)
  const drafts = model.questions.map(() => ({
    indices: new Set(),
    custom: '',
  }));
  let commentDraft = '';
  let chosenOptionIndex = null;

  // Media blob cache scoped strictly to this mount
  const blobUrls = new Map(); // mediaIndex -> objectUrl
  const blobPromises = new Map(); // mediaIndex -> Promise<string | null>

  // Remember original attributes we touch so destroy() restores cleanly
  const savedAttrs = new Map();
  const attrNames = [
    'data-decision-mode',
    'data-decision-type',
    'data-decision-source',
    'data-decision-has-media',
    'data-decision-media',
    'data-decision-locked',
    'data-decision-busy',
  ];
  for (const name of attrNames) {
    savedAttrs.set(name, ref.root.getAttribute(name));
  }

  const createdNodes = [];
  const trackNode = (node) => {
    createdNodes.push(node);
    return node;
  };

  // Elements updated dynamically
  const optionButtons = [];
  let mediaContainer = null;
  let cardPanel = null;
  let dialogEl = null;
  let dialogErrorEl = null;
  let dialogSubmitBtn = null;
  let dialogCancelBtn = null;
  let dialogCommentEl = null;
  let lightboxEl = null;
  let lightboxStage = null;
  let lightboxCaption = null;
  let lightboxCounter = null;
  let lightboxPrevBtn = null;
  let lightboxNextBtn = null;
  let lightboxZoomBtn = null;
  let lightboxSplitBtn = null;
  let lightboxThumbs = null;
  let galleryImgEl = null;
  let galleryCounterEl = null;
  let galleryCaptionEl = null;
  let galleryPrevBtn = null;
  let galleryNextBtn = null;
  let galleryZoomBtn = null;
  let galleryDots = [];
  let cardOpenBtn = null;
  let cardErrorEl = null;
  let cardLaterBtn = null;
  let dialogQuestionRefs = [];

  function setRootData() {
    ref.root.dataset.decisionMode = model.isBinary ? 'binary' : model.questions.length > 0 ? 'multi' : 'review';
    ref.root.dataset.decisionType = model.type;
    ref.root.dataset.decisionSource = model.source;
    ref.root.dataset.decisionHasMedia = String(model.hasCardMedia);
    if (model.comparePair) {
      ref.root.dataset.decisionMedia = 'compare';
    } else if (model.gallery.length > 0) {
      ref.root.dataset.decisionMedia = 'gallery';
    } else {
      ref.root.dataset.decisionMedia = 'none';
    }
    ref.root.dataset.decisionLocked = String(locked);
    ref.root.dataset.decisionBusy = String(busy);
  }

  function safeAuthHeaders() {
    if (typeof authHeaders !== 'function') return {};
    try {
      const value = authHeaders();
      if (!value || typeof value !== 'object') return {};
      const cleaned = {};
      for (const [k, v] of Object.entries(value)) {
        if (typeof k === 'string' && typeof v === 'string' && v.length > 0) {
          cleaned[k] = v;
        }
      }
      return cleaned;
    } catch {
      return {};
    }
  }

  function loadMediaUrl(mediaIndex) {
    if (destroyed) return Promise.resolve(null);
    if (blobUrls.has(mediaIndex)) return Promise.resolve(blobUrls.get(mediaIndex));
    if (blobPromises.has(mediaIndex)) return blobPromises.get(mediaIndex);

    const url = model.mediaUrls[mediaIndex];
    if (!url) return Promise.resolve(null);

    const promise = fetch(url, {
      method: 'GET',
      headers: safeAuthHeaders(),
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP_${response.status}`);
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (contentType && !contentType.startsWith('image/')) {
          throw new Error('NOT_IMAGE');
        }
        return response.blob();
      })
      .then((blob) => {
        if (destroyed) return null;
        if (blob.type && !blob.type.startsWith('image/')) {
          throw new Error('NOT_IMAGE');
        }
        const objectUrl = URL.createObjectURL(blob);
        blobUrls.set(mediaIndex, objectUrl);
        return objectUrl;
      })
      .catch(() => null);

    blobPromises.set(mediaIndex, promise);
    return promise;
  }

  function populateImage(imgEl, mediaIndex, { alt = '', onFail = null, onLoad = null } = {}) {
    imgEl.alt = alt;
    imgEl.decoding = 'async';
    imgEl.classList.remove('is-loaded', 'is-error');
    imgEl.removeAttribute('src');

    const cached = blobUrls.get(mediaIndex);
    if (cached) {
      imgEl.src = cached;
      imgEl.classList.add('is-loaded');
      if (onLoad) onLoad();
      return;
    }

    loadMediaUrl(mediaIndex).then((objectUrl) => {
      if (destroyed || !imgEl.isConnected) return;
      if (imgEl.dataset.mediaIndex !== String(mediaIndex)) return;
      if (!objectUrl) {
        imgEl.classList.add('is-error');
        if (onFail) onFail();
        return;
      }
      imgEl.addEventListener(
        'load',
        () => {
          if (destroyed || imgEl.dataset.mediaIndex !== String(mediaIndex)) return;
          imgEl.classList.add('is-loaded');
          if (onLoad) onLoad();
        },
        { once: true, signal },
      );
      imgEl.addEventListener(
        'error',
        () => {
          if (destroyed || imgEl.dataset.mediaIndex !== String(mediaIndex)) return;
          imgEl.classList.add('is-error');
          if (onFail) onFail();
        },
        { once: true, signal },
      );
      imgEl.src = objectUrl;
    });
  }

  function showCardError(message) {
    if (!cardErrorEl) return;
    if (!message) {
      cardErrorEl.hidden = true;
      cardErrorEl.textContent = '';
    } else {
      cardErrorEl.textContent = message;
      cardErrorEl.hidden = false;
    }
  }

  function showDialogError(message) {
    if (!dialogErrorEl) return;
    if (!message) {
      dialogErrorEl.hidden = true;
      dialogErrorEl.textContent = '';
    } else {
      dialogErrorEl.textContent = message;
      dialogErrorEl.hidden = false;
    }
  }

  function syncInteractiveState() {
    const disabled = locked || busy;
    setRootData();

    for (const entry of optionButtons) {
      entry.button.disabled = disabled;
      entry.button.classList.toggle('is-selected', chosenOptionIndex === entry.optionIndex);
      entry.button.setAttribute('aria-pressed', String(chosenOptionIndex === entry.optionIndex));
    }

    if (cardOpenBtn) {
      cardOpenBtn.disabled = disabled;
    }
    if (cardLaterBtn) {
      cardLaterBtn.disabled = disabled;
    }
    if (dialogSubmitBtn) {
      dialogSubmitBtn.disabled = disabled;
      dialogSubmitBtn.textContent = busy ? strings.sending : strings.sendAnswer;
    }
    if (dialogCancelBtn) {
      dialogCancelBtn.disabled = busy;
    }
    for (const qRef of dialogQuestionRefs) {
      for (const input of qRef.inputs) {
        input.disabled = disabled;
      }
      if (qRef.customInput) {
        qRef.customInput.disabled = disabled;
      }
      if (qRef.customRadio) {
        qRef.customRadio.disabled = disabled;
      }
    }
    if (dialogCommentEl) {
      dialogCommentEl.disabled = disabled;
    }
  }

  function closeDialogSafely(dlg) {
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) {
      dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  }

  /* ---------- Media layer inside ref.mediaWrap (z-index <= 2) ---------- */

  function buildCompareMedia() {
    const wrap = document.createElement('div');
    wrap.className = 'decision-media decision-media--compare';
    wrap.dataset.noGesture = '';

    const items = model.comparePair.map((item, idx) => ({
      mediaIndex: item.mediaIndex,
      label: item.label,
      description: item.description,
      optionIndex: item.optionIndex,
      side: idx === 0 ? 'left' : 'right',
    }));

    items.forEach((item, idx) => {
      const pane = document.createElement('div');
      pane.className = 'decision-compare-pane';
      pane.dataset.side = item.side;

      const stage = document.createElement('button');
      stage.type = 'button';
      stage.className = 'decision-compare-image-btn';
      stage.setAttribute('aria-label', `${strings.zoomImage}: ${item.label}`);
      stage.addEventListener(
        'click',
        () => {
          openLightbox(items, idx, false);
        },
        { signal },
      );

      const img = document.createElement('img');
      img.className = 'decision-img';
      img.dataset.mediaIndex = String(item.mediaIndex);

      const fallback = document.createElement('span');
      fallback.className = 'decision-img-fallback';
      fallback.hidden = true;
      fallback.append(icon('image', 20));
      const failText = document.createElement('span');
      failText.textContent = strings.imageFailed;
      fallback.append(failText);

      stage.append(img, fallback);
      populateImage(img, item.mediaIndex, {
        alt: strings.imageAlt(item.label, idx),
        onFail: () => {
          fallback.hidden = false;
        },
      });

      const labelBar = document.createElement('div');
      labelBar.className = 'decision-pane-bar';

      const pill = document.createElement('span');
      pill.className = 'decision-pane-label';
      pill.dataset.side = item.side;
      pill.textContent = item.label;

      const zoomBadge = document.createElement('span');
      zoomBadge.className = 'decision-pane-zoom';
      zoomBadge.setAttribute('aria-hidden', 'true');
      zoomBadge.append(icon('zoom-in', 14));

      labelBar.append(pill, zoomBadge);
      pane.append(stage, labelBar);
      wrap.append(pane);
    });

    mediaContainer = trackNode(wrap);
    ref.mediaWrap.append(wrap);
  }

  function buildGalleryItems() {
    const labelByMedia = new Map();
    for (const q of model.questions) {
      for (const opt of q.options) {
        if (opt.mediaIndex !== null && !labelByMedia.has(opt.mediaIndex)) {
          labelByMedia.set(opt.mediaIndex, { label: opt.label, description: opt.description });
        }
      }
    }
    return model.gallery.map((mediaIndex, idx) => {
      const meta = labelByMedia.get(mediaIndex);
      return {
        mediaIndex,
        label: meta ? meta.label : `${strings.imageAlt('', idx)}`,
        description: meta ? meta.description : '',
        side: null,
      };
    });
  }

  function renderGallerySlide() {
    if (!galleryImgEl) return;
    const items = buildGalleryItems();
    if (items.length === 0) return;
    if (activeGalleryIdx < 0) activeGalleryIdx = 0;
    if (activeGalleryIdx >= items.length) activeGalleryIdx = items.length - 1;
    const current = items[activeGalleryIdx];
    const failEl = mediaContainer.querySelector('.decision-img-fallback');
    if (failEl) failEl.hidden = true;
    galleryImgEl.dataset.mediaIndex = String(current.mediaIndex);
    populateImage(galleryImgEl, current.mediaIndex, {
      alt: current.label,
      onFail: () => {
        if (failEl) failEl.hidden = false;
      },
    });
    if (galleryCounterEl) {
      galleryCounterEl.textContent = strings.imageCounter(activeGalleryIdx + 1, items.length);
    }
    if (galleryCaptionEl) {
      const hasOptionLabel = model.questions.some((q) => q.options.some((o) => o.mediaIndex === current.mediaIndex));
      galleryCaptionEl.textContent = hasOptionLabel ? current.label : '';
      galleryCaptionEl.hidden = !hasOptionLabel;
    }
    if (galleryPrevBtn) {
      galleryPrevBtn.disabled = activeGalleryIdx === 0;
    }
    if (galleryNextBtn) {
      galleryNextBtn.disabled = activeGalleryIdx === items.length - 1;
    }
    galleryDots.forEach((dot, idx) => {
      dot.classList.toggle('is-active', idx === activeGalleryIdx);
      dot.setAttribute('aria-current', idx === activeGalleryIdx ? 'true' : 'false');
    });
  }

  function buildGalleryMedia() {
    const items = buildGalleryItems();
    const wrap = document.createElement('div');
    wrap.className = 'decision-media decision-media--gallery';
    wrap.dataset.noGesture = '';

    const stage = document.createElement('button');
    stage.type = 'button';
    stage.className = 'decision-gallery-stage';
    stage.setAttribute('aria-label', strings.zoomImage);
    stage.addEventListener(
      'click',
      () => {
        openLightbox(buildGalleryItems(), activeGalleryIdx, false);
      },
      { signal },
    );

    galleryImgEl = document.createElement('img');
    galleryImgEl.className = 'decision-img';
    const fallback = document.createElement('span');
    fallback.className = 'decision-img-fallback';
    fallback.hidden = true;
    fallback.append(icon('image', 22));
    const failText = document.createElement('span');
    failText.textContent = strings.imageFailed;
    fallback.append(failText);
    stage.append(galleryImgEl, fallback);
    wrap.append(stage);

    const hud = document.createElement('div');
    hud.className = 'decision-gallery-hud';

    galleryCaptionEl = document.createElement('span');
    galleryCaptionEl.className = 'decision-pane-label';
    galleryCaptionEl.hidden = true;

    const rightHud = document.createElement('div');
    rightHud.className = 'decision-gallery-hud-right';

    if (items.length > 1) {
      galleryCounterEl = document.createElement('span');
      galleryCounterEl.className = 'decision-gallery-counter';
      rightHud.append(galleryCounterEl);
    }

    galleryZoomBtn = document.createElement('button');
    galleryZoomBtn.type = 'button';
    galleryZoomBtn.className = 'decision-gallery-zoom-btn';
    galleryZoomBtn.setAttribute('aria-label', strings.zoomImage);
    galleryZoomBtn.append(icon('zoom-in', 16));
    galleryZoomBtn.addEventListener(
      'click',
      () => {
        openLightbox(buildGalleryItems(), activeGalleryIdx, false);
      },
      { signal },
    );
    rightHud.append(galleryZoomBtn);
    hud.append(galleryCaptionEl, rightHud);
    wrap.append(hud);

    if (items.length > 1) {
      galleryPrevBtn = document.createElement('button');
      galleryPrevBtn.type = 'button';
      galleryPrevBtn.className = 'decision-gallery-nav decision-gallery-nav--prev';
      galleryPrevBtn.setAttribute('aria-label', strings.prevImage);
      galleryPrevBtn.append(icon('chevron-left', 20));
      galleryPrevBtn.addEventListener(
        'click',
        () => {
          if (activeGalleryIdx > 0) {
            activeGalleryIdx -= 1;
            renderGallerySlide();
          }
        },
        { signal },
      );

      galleryNextBtn = document.createElement('button');
      galleryNextBtn.type = 'button';
      galleryNextBtn.className = 'decision-gallery-nav decision-gallery-nav--next';
      galleryNextBtn.setAttribute('aria-label', strings.nextImage);
      galleryNextBtn.append(icon('chevron-right', 20));
      galleryNextBtn.addEventListener(
        'click',
        () => {
          if (activeGalleryIdx < items.length - 1) {
            activeGalleryIdx += 1;
            renderGallerySlide();
          }
        },
        { signal },
      );

      wrap.append(galleryPrevBtn, galleryNextBtn);

      if (items.length <= 8) {
        const dots = document.createElement('div');
        dots.className = 'decision-gallery-dots';
        dots.setAttribute('role', 'tablist');
        dots.setAttribute('aria-label', strings.galleryLabel);
        galleryDots = items.map((item, idx) => {
          const dot = document.createElement('button');
          dot.type = 'button';
          dot.className = 'decision-gallery-dot';
          dot.setAttribute('role', 'tab');
          dot.setAttribute('aria-label', `${idx + 1} / ${items.length}: ${item.label}`);
          dot.addEventListener(
            'click',
            () => {
              activeGalleryIdx = idx;
              renderGallerySlide();
            },
            { signal },
          );
          dots.append(dot);
          return dot;
        });
        wrap.append(dots);
      }
    }

    mediaContainer = trackNode(wrap);
    ref.mediaWrap.append(wrap);
    renderGallerySlide();
  }

  /* ---------- Per-card option controls inside ref.contentEl ---------- */

  function insertPanelIntoContent(panel) {
    // Place right after summaryEl if present, otherwise prepend to contentEl
    const anchor = ref.summaryEl && ref.summaryEl.parentElement === ref.contentEl ? ref.summaryEl : null;
    if (anchor && anchor.nextSibling) {
      ref.contentEl.insertBefore(panel, anchor.nextSibling);
    } else if (anchor) {
      ref.contentEl.append(panel);
    } else {
      ref.contentEl.append(panel);
    }
    cardPanel = trackNode(panel);
  }

  function buildCardBinaryPanel() {
    const q = model.questions[0];
    const panel = document.createElement('div');
    panel.className = 'decision-card-panel decision-card-panel--binary';
    panel.dataset.noGesture = '';

    const hasDistinctQuestion = q.question && q.question !== asText(event?.title);
    if (hasDistinctQuestion || q.header) {
      const promptRow = document.createElement('div');
      promptRow.className = 'decision-prompt-row';
      if (q.header) {
        const headerEl = document.createElement('span');
        headerEl.className = 'decision-header-chip';
        headerEl.textContent = q.header;
        promptRow.append(headerEl);
      }
      if (hasDistinctQuestion) {
        const promptText = document.createElement('p');
        promptText.className = 'decision-card-question';
        promptText.textContent = q.question;
        promptRow.append(promptText);
      }
      panel.append(promptRow);
    }

    const grid = document.createElement('div');
    grid.className = 'decision-binary-grid';
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', q.question || strings.options);

    q.options.forEach((opt, idx) => {
      const side = idx === 0 ? 'left' : 'right';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'decision-binary-btn';
      btn.dataset.side = side;
      btn.dataset.optionIndex = String(idx);
      btn.setAttribute('aria-pressed', 'false');

      const hint = document.createElement('span');
      hint.className = 'decision-swipe-hint';
      const arrow = icon(side === 'left' ? 'arrow-left' : 'arrow-right', 13);
      const hintLabel = document.createElement('span');
      hintLabel.textContent = side === 'left' ? strings.swipeLeft : strings.swipeRight;
      if (side === 'left') {
        hint.append(arrow, hintLabel);
      } else {
        hint.append(hintLabel, arrow);
      }

      const labelEl = document.createElement('span');
      labelEl.className = 'decision-binary-label';
      labelEl.textContent = opt.label;

      btn.append(hint, labelEl);

      if (opt.description) {
        const descEl = document.createElement('span');
        descEl.className = 'decision-binary-desc';
        descEl.textContent = opt.description;
        btn.append(descEl);
      }

      btn.addEventListener(
        'click',
        () => {
          choose(idx);
        },
        { signal },
      );

      optionButtons.push({ button: btn, optionIndex: idx });
      grid.append(btn);
    });

    panel.append(grid);

    cardErrorEl = document.createElement('p');
    cardErrorEl.className = 'decision-inline-error';
    cardErrorEl.setAttribute('role', 'alert');
    cardErrorEl.hidden = true;
    panel.append(cardErrorEl);

    // Subtle secondary link to open dialog when custom answer or MCP comment is supported
    if (q.allowCustomAnswer || model.source === 'mcp') {
      const extraRow = document.createElement('div');
      extraRow.className = 'decision-extra-row';

      cardOpenBtn = document.createElement('button');
      cardOpenBtn.type = 'button';
      cardOpenBtn.className = 'decision-link-btn';
      cardOpenBtn.textContent = strings.openDetails;
      cardOpenBtn.addEventListener(
        'click',
        () => {
          open();
        },
        { signal },
      );
      extraRow.append(cardOpenBtn);
      panel.append(extraRow);
    }

    insertPanelIntoContent(panel);
  }

  function buildCardMultiPanel() {
    const panel = document.createElement('div');
    panel.className = 'decision-card-panel decision-card-panel--multi';
    panel.dataset.noGesture = '';

    const firstQ = model.questions[0];

    if (model.questions.length === 1 && firstQ) {
      const hasDistinctQuestion = firstQ.question && firstQ.question !== asText(event?.title);
      if (hasDistinctQuestion || firstQ.header || firstQ.multiSelect) {
        const promptRow = document.createElement('div');
        promptRow.className = 'decision-prompt-row';
        if (firstQ.header) {
          const headerEl = document.createElement('span');
          headerEl.className = 'decision-header-chip';
          headerEl.textContent = firstQ.header;
          promptRow.append(headerEl);
        }
        if (hasDistinctQuestion) {
          const promptText = document.createElement('p');
          promptText.className = 'decision-card-question';
          promptText.textContent = firstQ.question;
          promptRow.append(promptText);
        }
        if (firstQ.multiSelect) {
          const hint = document.createElement('span');
          hint.className = 'decision-meta-note';
          hint.textContent = strings.multiHint;
          promptRow.append(hint);
        }
        panel.append(promptRow);
      }

      if (firstQ.options.length > 0 && !firstQ.multiSelect && model.type!=='review') {
        const previewLimit = 4;
        const visibleOpts = firstQ.options.slice(0, previewLimit);
        const list = document.createElement('div');
        list.className = 'decision-option-list';
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', firstQ.question || strings.options);

        visibleOpts.forEach((opt, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'decision-option-card-btn';
          btn.dataset.optionIndex = String(idx);
          btn.setAttribute('aria-pressed', 'false');

          const body = document.createElement('span');
          body.className = 'decision-option-card-text';
          const label = document.createElement('span');
          label.className = 'decision-option-card-label';
          label.textContent = opt.label;
          body.append(label);
          if (opt.description) {
            const desc = document.createElement('span');
            desc.className = 'decision-option-card-desc';
            desc.textContent = opt.description;
            body.append(desc);
          }

          btn.append(body, icon('chevron-right', 16));
          btn.addEventListener(
            'click',
            () => {
              choose(idx);
            },
            { signal },
          );
          optionButtons.push({ button: btn, optionIndex: idx });
          list.append(btn);
        });
        panel.append(list);

        if (firstQ.options.length > previewLimit || firstQ.allowCustomAnswer || model.source === 'mcp') {
          cardOpenBtn = document.createElement('button');
          cardOpenBtn.type = 'button';
          cardOpenBtn.className = 'decision-open-btn';
          cardOpenBtn.textContent =
            firstQ.options.length > previewLimit
              ? `${strings.chooseOption} (${strings.moreOptions(firstQ.options.length - previewLimit)})`
              : strings.openDetails;
          cardOpenBtn.addEventListener('click', () => open(), { signal });
          panel.append(cardOpenBtn);
        }
      } else {
        cardOpenBtn = document.createElement('button');
        cardOpenBtn.type = 'button';
        cardOpenBtn.className = 'decision-open-btn decision-open-btn--primary';
        cardOpenBtn.append(icon('list', 17));
        const label = document.createElement('span');
        label.textContent =
          firstQ.options.length > 0 ? strings.chooseOption : strings.answerQuestions;
        cardOpenBtn.append(label);
        cardOpenBtn.addEventListener('click', () => open(), { signal });
        panel.append(cardOpenBtn);
      }
    } else if (model.questions.length > 1) {
      const summaryRow = document.createElement('div');
      summaryRow.className = 'decision-multi-summary';

      const countEl = document.createElement('span');
      countEl.className = 'decision-multi-count';
      countEl.textContent = strings.questionsCount(model.questions.length);
      summaryRow.append(countEl);

      if (model.source === 'mcp') {
        const badge = document.createElement('span');
        badge.className = 'decision-source-tag';
        badge.textContent = strings.sourceMcp;
        summaryRow.append(badge);
      }

      const headers = model.questions
        .map((q) => q.header || q.question)
        .filter(Boolean)
        .slice(0, 3);
      if (headers.length > 0) {
        const preview = document.createElement('p');
        preview.className = 'decision-multi-preview';
        preview.textContent = headers.join(', ');
        summaryRow.append(preview);
      }

      panel.append(summaryRow);

      cardOpenBtn = document.createElement('button');
      cardOpenBtn.type = 'button';
      cardOpenBtn.className = 'decision-open-btn decision-open-btn--primary';
      cardOpenBtn.append(icon('list', 17));
      const label = document.createElement('span');
      label.textContent = strings.answerQuestions;
      cardOpenBtn.append(label);
      cardOpenBtn.addEventListener('click', () => open(), { signal });
      panel.append(cardOpenBtn);
    } else if (model.gallery.length > 0) {
      cardOpenBtn = document.createElement('button');
      cardOpenBtn.type = 'button';
      cardOpenBtn.className = 'decision-open-btn';
      cardOpenBtn.append(icon('zoom-in', 17));
      const label = document.createElement('span');
      label.textContent = strings.viewGallery;
      cardOpenBtn.append(label);
      cardOpenBtn.addEventListener('click', () => open(), { signal });
      panel.append(cardOpenBtn);
    }

    cardErrorEl = document.createElement('p');
    cardErrorEl.className = 'decision-inline-error';
    cardErrorEl.setAttribute('role', 'alert');
    cardErrorEl.hidden = true;
    panel.append(cardErrorEl);

    if (typeof onLater === 'function' && !model.isBinary && model.questions.length > 0) {
      // Optional compact defer action only if caller explicitly provided onLater and we didn't clutter binary
      const metaActions = document.createElement('div');
      metaActions.className = 'decision-extra-row';
      cardLaterBtn = document.createElement('button');
      cardLaterBtn.type = 'button';
      cardLaterBtn.className = 'decision-link-btn';
      cardLaterBtn.textContent = strings.later;
      cardLaterBtn.addEventListener(
        'click',
        () => {
          if (!locked && !busy) onLater();
        },
        { signal },
      );
      metaActions.append(cardLaterBtn);
      panel.append(metaActions);
    }

    insertPanelIntoContent(panel);
  }

  /* ---------- Full Answer Dialog (<dialog>) ---------- */

  function ensureDialog() {
    if (dialogEl) return dialogEl;

    const dlg = document.createElement('dialog');
    dlg.className = 'bottom-sheet decision-dialog';
    dlg.setAttribute('closedby', 'any');
    const titleId = `${instanceId}-title`;
    dlg.setAttribute('aria-labelledby', titleId);

    const header = document.createElement('div');
    header.className = 'sheet-header decision-dialog-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'decision-dialog-title-wrap';

    const title = document.createElement('h1');
    title.className = 'sheet-title decision-dialog-title';
    title.id = titleId;
    title.textContent = asText(event?.title) || (model.type === 'review' ? strings.reviewTitle : strings.dialogTitle);
    titleWrap.append(title);

    if (model.source === 'mcp') {
      const tag = document.createElement('span');
      tag.className = 'decision-source-tag';
      tag.textContent = strings.sourceMcp;
      titleWrap.append(tag);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sheet-close';
    closeBtn.setAttribute('aria-label', strings.close);
    closeBtn.append(icon('close', 20));
    closeBtn.addEventListener('click', () => closeDialogSafely(dlg), { signal });

    header.append(titleWrap, closeBtn);

    const form = document.createElement('form');
    form.className = 'sheet-body decision-dialog-form';
    form.noValidate = true;

    const summaryText = model.source==='native' ? '' : asText(event?.summary);
    if (summaryText) {
      const sum = document.createElement('p');
      sum.className = 'decision-dialog-summary';
      sum.textContent = summaryText;
      form.append(sum);
    }

    dialogQuestionRefs = [];

    model.questions.forEach((q, qIdx) => {
      const draft = drafts[qIdx];
      const fieldset = document.createElement('fieldset');
      fieldset.className = 'decision-fieldset';

      const legend = document.createElement('legend');
      legend.className = 'decision-legend';

      const legendTop = document.createElement('span');
      legendTop.className = 'decision-legend-top';

      if (q.header) {
        const chip = document.createElement('span');
        chip.className = 'decision-header-chip';
        chip.textContent = q.header;
        legendTop.append(chip);
      }

      if (!q.required) {
        const optBadge = document.createElement('span');
        optBadge.className = 'decision-meta-note';
        optBadge.textContent = strings.optional;
        legendTop.append(optBadge);
      } else if (q.multiSelect) {
        const hint = document.createElement('span');
        hint.className = 'decision-meta-note';
        hint.textContent = strings.multiHint;
        legendTop.append(hint);
      }

      if (legendTop.childNodes.length > 0) {
        legend.append(legendTop);
      }

      const legendText = document.createElement('span');
      legendText.className = 'decision-legend-question';
      legendText.textContent = q.question || strings.dialogTitle;
      legend.append(legendText);
      fieldset.append(legend);

      const inputs = [];
      let customRadio = null;
      let customInput = null;
      const inputName = `${instanceId}-q-${qIdx}`;

      if (q.options.length > 0) {
        const optList = document.createElement('div');
        optList.className = 'decision-dialog-options';

        q.options.forEach((opt, oIdx) => {
          const itemWrap = document.createElement('div');
          itemWrap.className = 'decision-option-item';

          const row = document.createElement('label');
          row.className = 'decision-option-row';

          const input = document.createElement('input');
          input.type = q.multiSelect ? 'checkbox' : 'radio';
          input.className = 'decision-native-input';
          input.name = inputName;
          input.value = String(oIdx);
          input.checked = draft.indices.has(oIdx);

          const indicator = document.createElement('span');
          indicator.className = q.multiSelect ? 'decision-check-box' : 'decision-radio-dot';
          indicator.setAttribute('aria-hidden', 'true');
          if (q.multiSelect) {
            indicator.append(icon('check', 13));
          }

          const body = document.createElement('span');
          body.className = 'decision-option-row-body';
          const label = document.createElement('span');
          label.className = 'decision-option-row-label';
          label.textContent = opt.label;
          body.append(label);
          if (opt.description) {
            const desc = document.createElement('span');
            desc.className = 'decision-option-row-desc';
            desc.textContent = opt.description;
            body.append(desc);
          }

          row.append(input, indicator, body);
          itemWrap.append(row);

          if (opt.mediaIndex !== null) {
            const thumbBtn = document.createElement('button');
            thumbBtn.type = 'button';
            thumbBtn.className = 'decision-option-thumb-btn';
            thumbBtn.setAttribute('aria-label', `${strings.zoomImage}: ${opt.label}`);
            const thumb = document.createElement('img');
            thumb.className = 'decision-option-thumb';
            thumb.dataset.mediaIndex = String(opt.mediaIndex);
            thumbBtn.append(thumb);
            populateImage(thumb, opt.mediaIndex, { alt: strings.imageAlt(opt.label, oIdx) });
            thumbBtn.addEventListener(
              'click',
              () => {
                const allMedia = q.options
                  .filter((o) => o.mediaIndex !== null)
                  .map((o) => ({ mediaIndex: o.mediaIndex, label: o.label, description: o.description }));
                const startIdx = Math.max(
                  0,
                  allMedia.findIndex((m) => m.mediaIndex === opt.mediaIndex),
                );
                openLightbox(allMedia, startIdx, false);
              },
              { signal },
            );
            itemWrap.append(thumbBtn);
          }

          input.addEventListener(
            'change',
            () => {
              showDialogError('');
              if (q.multiSelect) {
                if (input.checked) {
                  draft.indices.add(oIdx);
                  if (model.source==='native') {
                    draft.custom='';
                    if (customInput) customInput.value='';
                  }
                }
                else draft.indices.delete(oIdx);
              } else {
                draft.indices.clear();
                if (input.checked) {
                  draft.indices.add(oIdx);
                  if (customRadio) customRadio.checked = false;
                  draft.custom = '';
                  if (customInput) customInput.value = '';
                }
              }
            },
            { signal },
          );

          inputs.push(input);
          optList.append(itemWrap);
        });

        fieldset.append(optList);
      }

      if (q.allowCustomAnswer || q.options.length === 0) {
        const customWrap = document.createElement('div');
        customWrap.className = 'decision-custom-wrap';

        const customId = `${instanceId}-custom-${qIdx}`;
        if (!q.multiSelect && q.options.length > 0) {
          const customRow = document.createElement('label');
          customRow.className = 'decision-option-row decision-option-row--custom';
          customRadio = document.createElement('input');
          customRadio.type = 'radio';
          customRadio.className = 'decision-native-input';
          customRadio.name = inputName;
          customRadio.value = '__custom__';
          customRadio.checked = draft.indices.size === 0 && draft.custom.length > 0;

          const indicator = document.createElement('span');
          indicator.className = 'decision-radio-dot';
          indicator.setAttribute('aria-hidden', 'true');

          const body = document.createElement('span');
          body.className = 'decision-option-row-body';
          const lbl = document.createElement('span');
          lbl.className = 'decision-option-row-label';
          lbl.textContent = strings.customLabel;
          body.append(lbl);

          customRow.append(customRadio, indicator, body);
          customRow.addEventListener(
            'click',
            () => {
              if (customInput && !customInput.disabled) {
                queueMicrotask(() => customInput.focus());
              }
            },
            { signal },
          );
          customRadio.addEventListener(
            'change',
            () => {
              if (customRadio.checked) {
                draft.indices.clear();
                for (const inp of inputs) inp.checked = false;
                showDialogError('');
                if (customInput) customInput.focus();
              }
            },
            { signal },
          );
          customWrap.append(customRow);
        } else {
          const lbl = document.createElement('label');
          lbl.className = 'decision-field-label';
          lbl.htmlFor = customId;
          lbl.textContent = q.options.length > 0 ? strings.customOrLabel : strings.customLabel;
          customWrap.append(lbl);
        }

        customInput = document.createElement('input');
        customInput.type = 'text';
        customInput.id = customId;
        customInput.className = 'text-input decision-custom-input';
        customInput.placeholder = strings.customPlaceholder;
        customInput.maxLength = 1000;
        customInput.value = draft.custom;
        if (!q.multiSelect && q.options.length > 0) {
          customInput.setAttribute('aria-label', strings.customLabel);
        }
        customInput.addEventListener(
          'input',
          () => {
            showDialogError('');
            draft.custom = customInput.value;
            if ((!q.multiSelect || model.source==='native') && q.options.length > 0 && customInput.value.trim().length > 0) {
              draft.indices.clear();
              for (const inp of inputs) inp.checked = false;
              if (customRadio) customRadio.checked = true;
            }
          },
          { signal },
        );
        customWrap.append(customInput);
        fieldset.append(customWrap);
      }

      dialogQuestionRefs.push({ q, fieldset, inputs, customRadio, customInput });
      form.append(fieldset);
    });

    // Optional comment ONLY for MCP source
    if (model.source === 'mcp') {
      const commentWrap = document.createElement('div');
      commentWrap.className = 'decision-comment-wrap';

      const commentId = `${instanceId}-comment`;
      const commentLabel = document.createElement('label');
      commentLabel.className = 'decision-field-label';
      commentLabel.htmlFor = commentId;
      commentLabel.textContent = strings.commentLabel;

      dialogCommentEl = document.createElement('textarea');
      dialogCommentEl.id = commentId;
      dialogCommentEl.className = 'comment-textarea decision-comment-input';
      dialogCommentEl.rows = 3;
      dialogCommentEl.maxLength = 2000;
      dialogCommentEl.placeholder = strings.commentPlaceholder;
      dialogCommentEl.value = commentDraft;
      dialogCommentEl.addEventListener(
        'input',
        () => {
          commentDraft = dialogCommentEl.value;
        },
        { signal },
      );
      dialogCommentEl.addEventListener(
        'keydown',
        (e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            submitDialogForm();
          }
        },
        { signal },
      );

      commentWrap.append(commentLabel, dialogCommentEl);
      form.append(commentWrap);
    }

    dialogErrorEl = document.createElement('p');
    dialogErrorEl.className = 'decision-inline-error';
    dialogErrorEl.setAttribute('role', 'alert');
    dialogErrorEl.hidden = true;
    form.append(dialogErrorEl);

    const footer = document.createElement('div');
    footer.className = 'sheet-footer decision-dialog-footer';

    dialogCancelBtn = document.createElement('button');
    dialogCancelBtn.type = 'button';
    dialogCancelBtn.className = 'secondary-button';
    dialogCancelBtn.textContent = strings.cancel;
    dialogCancelBtn.addEventListener('click', () => closeDialogSafely(dlg), { signal });

    dialogSubmitBtn = document.createElement('button');
    dialogSubmitBtn.type = 'submit';
    dialogSubmitBtn.className = 'primary-button';
    dialogSubmitBtn.textContent = strings.sendAnswer;

    footer.append(dialogCancelBtn, dialogSubmitBtn);
    form.append(footer);

    form.addEventListener(
      'submit',
      (e) => {
        e.preventDefault();
        submitDialogForm();
      },
      { signal },
    );

    dlg.addEventListener(
      'close',
      () => {
        dlg.returnValue = '';
      },
      { signal },
    );

    attachLightDismissFallback(dlg, signal);

    dlg.append(header, form);
    document.body.append(dlg);
    dialogEl = trackNode(dlg);
    return dlg;
  }

  function syncDraftsToDialog() {
    if (!dialogEl) return;
    dialogQuestionRefs.forEach((qRef, qIdx) => {
      const draft = drafts[qIdx];
      qRef.inputs.forEach((inp, oIdx) => {
        inp.checked = draft.indices.has(oIdx);
      });
      if (qRef.customInput) {
        qRef.customInput.value = draft.custom;
      }
      if (qRef.customRadio) {
        qRef.customRadio.checked = draft.indices.size === 0 && draft.custom.trim().length > 0;
      }
    });
    if (dialogCommentEl) {
      dialogCommentEl.value = commentDraft;
    }
    showDialogError('');
  }

  async function submitPayload(payload, { fromDialog = false } = {}) {
    if (destroyed || locked || busy) return false;
    if (typeof onAnswer !== 'function') return false;

    busy = true;
    showCardError('');
    showDialogError('');
    syncInteractiveState();

    let accepted = false;
    try {
      accepted = Boolean(await onAnswer(payload));
    } catch {
      accepted = false;
    }

    if (destroyed) return accepted;

    busy = false;
    if (accepted) {
      if (payload.answers.length === 1 && payload.answers[0].indices.length === 1 && !payload.answers[0].custom) {
        chosenOptionIndex = payload.answers[0].indices[0];
      }
      locked = true;
      syncInteractiveState();
      if (fromDialog && dialogEl && dialogEl.open) {
        closeDialogSafely(dialogEl);
      }
      return true;
    }

    syncInteractiveState();
    if (fromDialog) {
      showDialogError(strings.sendFailed);
    } else {
      showCardError(strings.sendFailed);
    }
    return false;
  }

  async function submitDialogForm() {
    if (destroyed || locked || busy) return false;

    for (let i = 0; i < model.questions.length; i += 1) {
      const q = model.questions[i];
      const draft = drafts[i];
      const customTrimmed = draft.custom.trim();
      const hasAnswer = draft.indices.size > 0 || customTrimmed.length > 0;
      if (q.required && !hasAnswer) {
        const label = q.header || q.question;
        showDialogError(label ? strings.missingRequired(label) : strings.missingAny);
        const qRef = dialogQuestionRefs[i];
        const focusTarget = qRef?.inputs[0] || qRef?.customInput;
        if (focusTarget && !focusTarget.disabled) focusTarget.focus();
        return false;
      }
    }

    const answers = model.questions.map((_, i) => ({
      indices: Array.from(drafts[i].indices).sort((a, b) => a - b),
      custom: drafts[i].custom.trim(),
    }));

    if(model.source==='native' && !answers.some(a=>a.indices.length || a.custom)) {
      showDialogError(strings.missingAny);
      return false;
    }
    const payload = {
      answers,
      comment: model.source === 'mcp' ? commentDraft.trim() : '',
    };

    return submitPayload(payload, { fromDialog: true });
  }

  /* ---------- Fullscreen Lightbox / Zoom / Compare Dialog ---------- */

  function ensureLightbox() {
    if (lightboxEl) return lightboxEl;

    const dlg = document.createElement('dialog');
    dlg.className = 'decision-lightbox';
    dlg.setAttribute('closedby', 'any');
    dlg.setAttribute('aria-label', model.comparePair ? strings.compareLabel : strings.galleryLabel);

    const topbar = document.createElement('div');
    topbar.className = 'decision-lightbox-bar';

    lightboxCounter = document.createElement('span');
    lightboxCounter.className = 'decision-lightbox-counter';

    const tools = document.createElement('div');
    tools.className = 'decision-lightbox-tools';

    lightboxSplitBtn = document.createElement('button');
    lightboxSplitBtn.type = 'button';
    lightboxSplitBtn.className = 'decision-lightbox-icon-btn';
    lightboxSplitBtn.setAttribute('aria-label', strings.sideBySide);
    lightboxSplitBtn.title = strings.sideBySide;
    lightboxSplitBtn.addEventListener(
      'click',
      () => {
        lightboxState.split = !lightboxState.split;
        lightboxState.zoomed = false;
        renderLightbox();
      },
      { signal },
    );

    lightboxZoomBtn = document.createElement('button');
    lightboxZoomBtn.type = 'button';
    lightboxZoomBtn.className = 'decision-lightbox-icon-btn';
    lightboxZoomBtn.addEventListener(
      'click',
      () => {
        if (lightboxState.split) {
          lightboxState.split = false;
        }
        lightboxState.zoomed = !lightboxState.zoomed;
        renderLightbox();
      },
      { signal },
    );

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'decision-lightbox-icon-btn';
    closeBtn.setAttribute('aria-label', strings.close);
    closeBtn.append(icon('close', 22));
    closeBtn.addEventListener('click', () => closeDialogSafely(dlg), { signal });

    tools.append(lightboxSplitBtn, lightboxZoomBtn, closeBtn);
    topbar.append(lightboxCounter, tools);

    lightboxStage = document.createElement('div');
    lightboxStage.className = 'decision-lightbox-stage';

    lightboxPrevBtn = document.createElement('button');
    lightboxPrevBtn.type = 'button';
    lightboxPrevBtn.className = 'decision-lightbox-nav decision-lightbox-nav--prev';
    lightboxPrevBtn.setAttribute('aria-label', strings.prevImage);
    lightboxPrevBtn.append(icon('chevron-left', 24));
    lightboxPrevBtn.addEventListener(
      'click',
      () => {
        if (lightboxState.index > 0) {
          lightboxState.index -= 1;
          lightboxState.zoomed = false;
          renderLightbox();
        }
      },
      { signal },
    );

    lightboxNextBtn = document.createElement('button');
    lightboxNextBtn.type = 'button';
    lightboxNextBtn.className = 'decision-lightbox-nav decision-lightbox-nav--next';
    lightboxNextBtn.setAttribute('aria-label', strings.nextImage);
    lightboxNextBtn.append(icon('chevron-right', 24));
    lightboxNextBtn.addEventListener(
      'click',
      () => {
        if (lightboxState.index < lightboxState.items.length - 1) {
          lightboxState.index += 1;
          lightboxState.zoomed = false;
          renderLightbox();
        }
      },
      { signal },
    );

    const footer = document.createElement('div');
    footer.className = 'decision-lightbox-footer';

    lightboxCaption = document.createElement('div');
    lightboxCaption.className = 'decision-lightbox-caption';

    lightboxThumbs = document.createElement('div');
    lightboxThumbs.className = 'decision-lightbox-thumbs';

    footer.append(lightboxCaption, lightboxThumbs);

    dlg.addEventListener(
      'keydown',
      (e) => {
        if (lightboxState.items.length > 1 && !lightboxState.split) {
          if (e.key === 'ArrowLeft' && lightboxState.index > 0) {
            e.preventDefault();
            lightboxState.index -= 1;
            lightboxState.zoomed = false;
            renderLightbox();
          } else if (e.key === 'ArrowRight' && lightboxState.index < lightboxState.items.length - 1) {
            e.preventDefault();
            lightboxState.index += 1;
            lightboxState.zoomed = false;
            renderLightbox();
          }
        }
      },
      { signal },
    );

    dlg.addEventListener(
      'close',
      () => {
        dlg.returnValue = '';
        lightboxState.open = false;
        lightboxState.zoomed = false;
      },
      { signal },
    );

    attachLightDismissFallback(dlg, signal);

    dlg.append(topbar, lightboxStage, lightboxPrevBtn, lightboxNextBtn, footer);
    document.body.append(dlg);
    lightboxEl = trackNode(dlg);
    return dlg;
  }

  function renderLightbox() {
    if (!lightboxEl) return;
    const { items, index, zoomed, split } = lightboxState;
    if (items.length === 0) return;

    const current = items[index];
    const canSplit = items.length === 2;
    lightboxSplitBtn.hidden = !canSplit;
    lightboxSplitBtn.replaceChildren(icon(split ? 'square' : 'columns', 20));
    lightboxSplitBtn.setAttribute('aria-label', split ? strings.singleView : strings.sideBySide);
    lightboxSplitBtn.setAttribute('aria-pressed', String(split));

    lightboxZoomBtn.replaceChildren(icon(zoomed ? 'zoom-out' : 'zoom-in', 20));
    lightboxZoomBtn.setAttribute('aria-label', zoomed ? strings.zoomOut : strings.zoomIn);
    lightboxZoomBtn.setAttribute('aria-pressed', String(zoomed));

    lightboxCounter.textContent = split
      ? strings.compareLabel
      : strings.imageCounter(index + 1, items.length);

    lightboxStage.classList.toggle('is-zoomed', zoomed && !split);
    lightboxStage.classList.toggle('is-split', split && canSplit);
    lightboxStage.replaceChildren();

    const makeImgPane = (item, i) => {
      const pane = document.createElement('div');
      pane.className = 'decision-lightbox-pane';
      const img = document.createElement('img');
      img.className = 'decision-lightbox-img';
      img.dataset.mediaIndex = String(item.mediaIndex);
      img.addEventListener(
        'click',
        () => {
          if (split && canSplit) {
            lightboxState.split = false;
            lightboxState.index = i;
            lightboxState.zoomed = true;
          } else {
            lightboxState.zoomed = !lightboxState.zoomed;
          }
          renderLightbox();
        },
        { signal },
      );

      const fallback = document.createElement('span');
      fallback.className = 'decision-img-fallback';
      fallback.hidden = true;
      fallback.append(icon('image', 24));
      const failText = document.createElement('span');
      failText.textContent = strings.imageFailed;
      fallback.append(failText);

      pane.append(img, fallback);
      if (split && item.label) {
        const lbl = document.createElement('span');
        lbl.className = 'decision-lightbox-pane-label';
        lbl.textContent = item.label;
        pane.append(lbl);
      }

      populateImage(img, item.mediaIndex, {
        alt: strings.imageAlt(item.label, i),
        onFail: () => {
          fallback.hidden = false;
        },
      });
      return pane;
    };

    if (split && canSplit) {
      lightboxStage.append(makeImgPane(items[0], 0), makeImgPane(items[1], 1));
    } else {
      lightboxStage.append(makeImgPane(current, index));
    }

    const showNav = items.length > 1 && !split;
    lightboxPrevBtn.hidden = !showNav;
    lightboxNextBtn.hidden = !showNav;
    lightboxPrevBtn.disabled = index === 0;
    lightboxNextBtn.disabled = index === items.length - 1;

    lightboxCaption.replaceChildren();
    if (!split) {
      const capTitle = document.createElement('span');
      capTitle.className = 'decision-lightbox-caption-title';
      capTitle.textContent = current.label || '';
      lightboxCaption.append(capTitle);
      if (current.description) {
        const capDesc = document.createElement('span');
        capDesc.className = 'decision-lightbox-caption-desc';
        capDesc.textContent = current.description;
        lightboxCaption.append(capDesc);
      }
    }

    lightboxThumbs.replaceChildren();
    if (items.length > 1) {
      items.forEach((item, i) => {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'decision-lightbox-pill';
        if (item.side) pill.dataset.side = item.side;
        pill.classList.toggle('is-active', !split && i === index);
        pill.setAttribute('aria-pressed', String(!split && i === index));
        pill.textContent = item.label || String(i + 1);
        pill.addEventListener(
          'click',
          () => {
            lightboxState.split = false;
            lightboxState.index = i;
            lightboxState.zoomed = false;
            renderLightbox();
          },
          { signal },
        );
        lightboxThumbs.append(pill);
      });
    }
  }

  function openLightbox(items, startIndex = 0, split = false) {
    if (destroyed || !items || items.length === 0) return;
    const dlg = ensureLightbox();
    lightboxState = {
      open: true,
      items,
      index: Math.max(0, Math.min(items.length - 1, startIndex)),
      zoomed: false,
      split: Boolean(split && items.length === 2),
    };
    renderLightbox();
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  /* ---------- Public API ---------- */

  function open() {
    if (destroyed || locked) return;
    if (model.questions.length === 0 && model.gallery.length > 0) {
      openLightbox(buildGalleryItems(), activeGalleryIdx, false);
      return;
    }
    if (model.questions.length === 0) return;
    const dlg = ensureDialog();
    syncDraftsToDialog();
    syncInteractiveState();
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  async function choose(index) {
    if (destroyed || locked || busy) return false;
    if (model.questions.length === 0) return false;
    const firstQ = model.questions[0];
    if (!Number.isInteger(index) || index < 0 || index >= firstQ.options.length) {
      return false;
    }

    if (model.questions.length > 1 || firstQ.multiSelect) {
      drafts[0].indices.add(index);
      open();
      return false;
    }

    drafts[0].indices.clear();
    drafts[0].indices.add(index);
    drafts[0].custom = '';

    const payload = {
      answers: [{ indices: [index], custom: '' }],
      comment: '',
    };
    return submitPayload(payload, { fromDialog: false });
  }

  function setLocked(nextLocked) {
    if (destroyed) return;
    locked = Boolean(nextLocked);
    if (locked && dialogEl && dialogEl.open) {
      closeDialogSafely(dialogEl);
    }
    syncInteractiveState();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    ac.abort();

    closeDialogSafely(dialogEl);
    closeDialogSafely(lightboxEl);

    for (const node of createdNodes) {
      node.remove();
    }
    createdNodes.length = 0;

    for (const [name, prev] of savedAttrs.entries()) {
      if (prev === null) ref.root.removeAttribute(name);
      else ref.root.setAttribute(name, prev);
    }

    for (const objectUrl of blobUrls.values()) {
      URL.revokeObjectURL(objectUrl);
    }
    blobUrls.clear();
    blobPromises.clear();
  }

  /* ---------- Initial mount ---------- */

  setRootData();
  if (model.comparePair) {
    buildCompareMedia();
  } else if (model.gallery.length > 0) {
    buildGalleryMedia();
  }

  if (model.isBinary) {
    if (!model.hasCardMedia) {
      const art=trackNode(document.createElement('div'));
      art.className='decision-directions';
      art.setAttribute('aria-hidden','true');
      model.questions[0].options.forEach(({label},i)=>{
        const side=document.createElement('div');
        const text=document.createElement('span');
        text.textContent=label;
        side.append(symbolFor(label,i),text);
        art.append(side);
      });
      ref.mediaWrap.append(art);
    }
    buildCardBinaryPanel();
  } else {
    buildCardMultiPanel();
  }

  syncInteractiveState();

  return { open, choose, setLocked, destroy };
}
