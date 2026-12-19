const copy = {
  action_answer: { en: 'Reply needed', ru: 'Нужен ваш ответ' },
  action_review: { en: 'Review needed', ru: 'Нужна проверка' },
  action_fix: { en: 'Action needed', ru: 'Нужно вмешаться' },
  action_wait: { en: 'Work in progress', ru: 'Агент работает' },
  action_none: { en: 'No action needed', ru: 'Действий не нужно' },
  action_info: { en: 'For your information', ru: 'К сведению' },
  action_unknown: { en: 'Check the result', ru: 'Проверить итог' },
  action_error: { en: 'Check the error', ru: 'Проверить ошибку' },
  action_reply: { en: 'Reply in thread', ru: 'Ответить в треде' },
  action_conflict: { en: 'Resolve conflict', ru: 'Устранить конфликт' },
  action_changes: { en: 'Changes requested', ru: 'Нужны правки' },
  action_ciFailed: { en: 'Check failed CI', ru: 'Проверить сбой CI' },
  action_ciRunning: { en: 'Waiting for CI', ru: 'Ожидаем CI' },
  pr_merged: { en: 'merged', ru: 'влит' },
  pr_closed: { en: 'closed', ru: 'закрыт' },
  pr_open: { en: 'open', ru: 'открыт' },
  pr_unknown: { en: 'status unknown', ru: 'статус неизвестен' },
  pr_draft: { en: 'draft', ru: 'черновик' },
  mergeConflict: { en: 'Merge conflict', ru: 'Конфликт слияния' },
  details: { en: 'Details', ru: 'Подробнее' },
  rules: { en: 'Status rules', ru: 'По статусу' },
  settleFailed: { en: 'Thread was not settled', ru: 'Не удалось завершить тред' },
  messageFailed: { en: 'Message was not sent', ru: 'Сообщение не отправлено' },
  answerFailed: { en: 'Answer was not sent', ru: 'Ответ не отправлен' },
  retrySettle: { en: 'Retry Settle', ru: 'Повторить Settle' },
  retryMessage: { en: 'Resend message', ru: 'Отправить снова' },
  retryAnswer: { en: 'Resend answer', ru: 'Повторить ответ' },
  hideCard: { en: 'Dismiss', ru: 'Убрать' },
  hidden: { en: 'Dismissed', ru: 'Убрано' },
  checkInT3: { en: 'Check in T3', ru: 'Проверить в T3' },
  help_stale: {
    en: 'The thread has changed. Check the latest update in T3.',
    ru: 'Тред изменился. Проверьте последнее обновление в T3.',
  },
  help_failed: {
    en: 'You can retry this action or dismiss the card.',
    ru: 'Можно повторить действие или убрать карточку.',
  },
  help_uncertain: {
    en: 'Check T3 before sending again. Delivery was not confirmed.',
    ru: 'Сначала проверьте тред в T3. Доставка не подтверждена.',
  },
  recoveryFailed: {
    en: 'Could not update this card. Refresh the feed.',
    ru: 'Не удалось обновить карточку. Обновите ленту.',
  },

  decisions: { en: 'Needs a decision', ru: 'Требуют решения' },
  noPending: { en: 'No pending decisions.', ru: 'Открытых вопросов нет.' },
  notification: { en: 'Update', ru: 'Уведомление' },
  review: { en: 'Review', ru: 'На проверку' },
  dismiss: { en: 'Mark as read', ru: 'Прочитано' },
  unresolved: { en: 'Unresolved', ru: 'Не решено' },
  later: { en: 'Move to end', ru: 'Отложить в конец' },
  deferred: { en: 'Moved to the end of the feed', ru: 'Карточка отложена в конец ленты' },
  done: { en: 'Completed', ru: 'Готово' },
  question: { en: 'Needs a reply', ru: 'Нужен ответ' },
  pr: { en: 'PR ready', ru: 'PR готов' },
  error: { en: 'Error', ru: 'Ошибка' },
  queued: { en: 'Queued', ru: 'В очереди' },
  waiting: { en: 'Waiting for T3', ru: 'Ожидает доставки в тред' },
  delivered: { en: 'Delivered', ru: 'Доставлено' },
  sent: { en: 'Sent to the thread', ru: 'Отправлено в тред' },
  dryRun: { en: 'Dry run', ru: 'Тестовый прогон' },
  dryDetail: { en: 'Recorded without changing T3', ru: 'Действие записано без отправки' },
  skipped: { en: 'Skipped', ru: 'Пропущено' },
  skipDetail: { en: 'Hidden on the next refresh', ru: 'Скрыто из очереди при обновлении' },
  failed: { en: 'Delivery failed', ru: 'Ошибка доставки' },
  checkThread: {
    en: 'Check your connection and the thread status',
    ru: 'Проверьте связь и статус треда',
  },
  uncertain: { en: 'Unconfirmed', ru: 'Статус неясен' },
  uncertainDetail: { en: 'Check the thread before trying again', ru: 'Не удалось подтвердить доставку' },
  continue: { en: 'Continue', ru: 'Продолжай' },
  diff: { en: 'Show the diff', ru: 'Покажи diff' },
  test: { en: 'Write tests', ru: 'Сделай тесты' },
  stop: { en: 'Stop', ru: 'Стоп' },
  now: { en: 'just now', ru: 'только что' },
  yesterday: { en: 'yesterday', ru: 'вчера' },
  untitled: { en: 'Untitled event', ru: 'Событие без заголовка' },
  project: { en: 'Project', ru: 'Проект' },
  noMatches: { en: 'No matching events', ru: 'Нет событий по фильтру' },
  clearToSee: {
    en: 'Clear your filters to see other cards.',
    ru: 'Сбросьте фильтр, чтобы увидеть остальные карточки.',
  },
  resetFilters: { en: 'Clear filters', ru: 'Сбросить фильтры' },
  showCompleted: { en: 'Show completed', ru: 'Показать завершённые' },
  caughtUp: { en: "You're all caught up", ru: 'Всё разобрано' },
  refresh: { en: 'Refresh', ru: 'Обновить' },
  emptyFeed: { en: 'No events yet', ru: 'Лента пуста' },
  emptyHint: {
    en: 'Cards appear when an agent finishes a turn or asks a question.',
    ru: 'Когда агенты завершат шаг или зададут вопрос, карточки появятся здесь.',
  },
  reply: { en: 'Reply', ru: 'Ответить' },
  settle: { en: 'Settle', ru: 'Принять' },
  sending: { en: 'Sending\u2026', ru: 'Отправляется...' },
  skip: { en: 'Skip', ru: 'Пропустить' },
  thread: { en: 'Open thread', ru: 'Открыть тред' },
  readMore: { en: 'Read more', ru: 'Читать дальше' },
  comment: { en: 'Comment', ru: 'Комментарий' },
  expired: {
    en: 'Session expired. Enter your passcode again.',
    ru: 'Сессия истекла. Введите код доступа снова.',
  },
  conflict: { en: 'This card already has a decision', ru: 'По этому событию решение уже принято' },
  sendFailed: {
    en: 'Could not send your decision. Try again.',
    ru: 'Не удалось отправить действие. Попробуйте ещё раз.',
  },
  refreshed: { en: 'Feed refreshed', ru: 'Лента обновлена' },
  invalidCode: { en: 'Incorrect passcode. Try again.', ru: 'Неверный код доступа. Попробуйте ещё раз.' },
  refreshFailed: {
    en: 'Refresh failed. Showing the last available cards.',
    ru: 'Не удалось обновить. Показываем текущую ленту.',
  },
  invalidResponse: {
    en: 'Unexpected response from the server.',
    ru: 'Сервер вернул неожиданный формат данных.',
  },
  tryAgain: {
    en: 'Check your connection and try again.',
    ru: 'Проверьте соединение и попробуйте снова.',
  },
  allProjects: { en: 'All projects', ru: 'Все проекты' },
  allEvents: { en: 'All events', ru: 'Все события' },
  noEvents: { en: 'No events', ru: 'Нет событий' },
  answerQuestion: { en: 'Answer the question', ru: 'Ответ на вопрос' },
  yourAnswer: { en: 'Your answer', ru: 'Ваш ответ' },
  message: { en: 'Message', ru: 'Сообщение' },
  answerInput: { en: 'Type your answer\u2026', ru: 'Введите явный ответ для агента...' },
  commentInput: {
    en: 'Write a message or choose a quick reply\u2026',
    ru: 'Напишите инструкцию или выберите быстрый ответ...',
  },
  sendAnswer: { en: 'Send answer', ru: 'Отправить ответ' },
  send: { en: 'Send', ru: 'Отправить' },
  limitNote: {
    en: '40\u2013700 characters. The API key stays on the computer running T3.',
    ru: 'От 40 до 700 символов. Ключ API хранится на компьютере с T3.',
  },
  configure: {
    en: 'Set SUMMARY_API_URLS in the bridge configuration and restart the bridge.',
    ru: 'Укажите SUMMARY_API_URLS в конфигурации бриджа и перезапустите его.',
  },
  settingsFailed: {
    en: 'Could not load settings. Refresh and try again.',
    ru: 'Не удалось загрузить настройки. Обновите страницу и попробуйте снова.',
  },
  chooseUrl: {
    en: 'Choose an allowed URL or add it to SUMMARY_API_URLS on the computer running T3.',
    ru: 'Выберите разрешённый адрес или добавьте его в SUMMARY_API_URLS на компьютере с T3.',
  },
  saved: { en: 'Settings saved', ru: 'Настройки сохранены' },
  saveFailed: {
    en: 'Could not save. Check the URL and model name.',
    ru: 'Не удалось сохранить. Проверьте адрес и название модели.',
  },
  enterPasscode: { en: 'Enter your passcode.', ru: 'Введите код доступа.' },
  enterReply: { en: 'Enter a reply before sending.', ru: 'Введите текст ответа перед отправкой.' },
  description: {
    en: 'Review T3 Code events and reply from your phone',
    ru: 'Быстрый мобильный обзор и ответы по событиям T3 Code',
  },
  shortcuts: { en: 'Keyboard shortcuts', ru: 'Горячие клавиши' },
  caption: { en: 'Thread updates and replies', ru: 'Лента событий и ответов' },
  navigate: { en: 'Browse cards', ru: 'Следующая карточка' },
  settleOrReply: { en: 'Settle or reply', ru: 'Принять или ответить' },
  filters: { en: 'Filters', ru: 'Фильтры' },
  refreshFeed: { en: 'Refresh feed', ru: 'Обновить ленту' },
  settings: { en: 'Settings', ru: 'Настройки' },
  feed: { en: 'Event feed', ru: 'Лента событий' },
  loading: { en: 'Loading', ru: 'Загрузка' },
  loadingFeed: { en: 'Loading feed', ru: 'Загрузка ленты' },
  fetching: {
    en: 'Checking for new events and delivery updates.',
    ru: 'Подтягиваем свежие события и статусы доставки.',
  },
  passcodeLogin: { en: 'Passcode sign-in', ru: 'Вход по коду доступа' },
  passcode: { en: 'Passcode', ru: 'Код доступа' },
  passcodeHint: {
    en: 'Enter your passcode to open the feed. It stays in this tab.',
    ru: 'Сервер запросил авторизацию. Код хранится только в этой вкладке.',
  },
  enterCode: { en: 'Enter passcode', ru: 'Введите код' },
  signIn: { en: 'Sign in', ru: 'Войти' },
  noNew: {
    en: 'No new events. Refresh the feed later.',
    ru: 'Новых событий пока нет. Обновите ленту чуть позже.',
  },
  loadError: { en: 'Loading error', ru: 'Ошибка загрузки' },
  cannotLoad: { en: 'Could not load the feed', ru: 'Не удалось загрузить ленту' },
  retry: { en: 'Retry', ru: 'Повторить' },
  reset: { en: 'Reset', ru: 'Сбросить' },
  closeFilters: { en: 'Close filters', ru: 'Закрыть фильтры' },
  status: { en: 'Status', ru: 'Статус' },
  showReviewed: { en: 'Show reviewed', ru: 'Показать обработанные' },
  closeSettings: { en: 'Close settings', ru: 'Закрыть настройки' },
  ai: { en: 'Summarize with AI', ru: 'Сжимать описания с ИИ' },
  aiHint: {
    en: 'The model receives new replies. Questions stay unchanged.',
    ru: 'Модель получит текст новых ответов. Вопросы останутся без изменений.',
  },
  apiUrl: { en: 'API base URL', ru: 'Адрес API' },
  model: { en: 'Model', ru: 'Модель' },
  limit: { en: 'Character limit', ru: 'Лимит символов' },
  apiHint: {
    en: 'Configure URLs and keys on the computer running T3.',
    ru: 'Адреса и ключи задаются на компьютере с T3.',
  },
  save: { en: 'Save', ru: 'Сохранить' },
  forgetCode: { en: 'Forget passcode', ru: 'Сбросить код доступа' },
  closeReader: { en: 'Close reader', ru: 'Закрыть текст' },
  closeReply: { en: 'Close reply', ru: 'Закрыть окно ответа' },
  questionHint: {
    en: 'Write a reply to answer this question.',
    ru: 'Для этого события нужен явный ответ вместо быстрого подтверждения.',
  },
  quickReplies: { en: 'Quick replies', ru: 'Быстрые ответы' },
  instruction: { en: 'Write a message or reply\u2026', ru: 'Напишите инструкцию или ответ...' },
  cancel: { en: 'Cancel', ru: 'Отмена' },
  language: { en: 'Language', ru: 'Язык' },
  settled: { en: 'Thread settled', ru: 'Тред завершён' },
  settledDetail: {
    en: 'Settled in T3 without a new message',
    ru: 'Завершено в T3 без нового сообщения',
  },
  alreadyReviewed: { en: 'Already reviewed', ru: 'Уже обработано' },
  summaryOptions: { en: 'Options', ru: 'Параметры' },
  summaryInstructions: { en: 'Summary instructions', ru: 'Инструкции для пересказа' },
  summaryInstructionsPlaceholder: {
    en: 'Focus on what changed and next steps\u2026',
    ru: 'Например: кратко суть и следующий шаг\u2026',
  },
  summaryOn: { en: 'On', ru: 'Вкл' },
  summaryOff: { en: 'Off', ru: 'Выкл' },
  grouping: { en: 'Smart grouping', ru: 'Умная группировка' },
  groupingHint: {
    en: 'Combine repeated updates from the same thread.',
    ru: 'Объединять повторные обновления из одного треда.',
  },
  priority: { en: 'Smart priority', ru: 'Умный приоритет' },
  priorityHint: {
    en: 'Rank cards by urgency and project boosts.',
    ru: 'Сортировать карточки по важности и приоритету проектов.',
  },
  priorityOptions: { en: 'Criteria & boosts', ru: 'Критерии и проекты' },
  priorityUrl: { en: 'Priority API URL', ru: 'Адрес API приоритета' },
  priorityModel: { en: 'Priority model', ru: 'Модель приоритета' },
  priorityInstructions: { en: 'Priority criteria', ru: 'Критерии приоритета' },
  priorityInstructionsPlaceholder: {
    en: 'Boost blocking bugs and open questions\u2026',
    ru: 'Например: повышать блокеры и открытые вопросы\u2026',
  },
  priorityProjects: {
    en: 'Project boosts (\u221220 to +20)',
    ru: 'Приоритет проектов (\u221220\u2026+20)',
  },
  noProjectsYet: {
    en: 'Load events to adjust project boosts.',
    ru: 'Загрузите ленту, чтобы настроить проекты.',
  },
  noPriorityProvider: {
    en: 'No priority provider configured on the bridge.',
    ru: 'Провайдер приоритета не настроен на бридже.',
  },
  priorityApiHint: {
    en: 'Choose an approved provider. API keys stay on the computer running T3.',
    ru: 'Выберите разрешённый провайдер. Ключи API остаются на компьютере с T3.',
  },
  priorityChooseUrl: {
    en: 'Choose an approved priority provider URL.',
    ru: 'Выберите разрешённый адрес провайдера приоритета.',
  },
  priorityModelRequired: {
    en: 'Enter a valid priority model name.',
    ru: 'Укажите корректное название модели приоритета.',
  },
  priorityBoostRange: {
    en: 'Project boosts must be integers from \u221220 to 20.',
    ru: 'Приоритет проекта \u2014 целое число от \u221220 до 20.',
  },
  providerDecisions: { en: 'Decisions API', ru: 'Decisions API' },
  providerChat: { en: 'Chat API', ru: 'Chat API' },
  unavailable: { en: 'Unavailable', ru: 'Недоступно' },
  decreaseBoost: { en: 'Decrease boost', ru: 'Уменьшить приоритет' },
  increaseBoost: { en: 'Increase boost', ru: 'Увеличить приоритет' },
  boostFor: { en: 'Boost for', ru: 'Приоритет для' },
  boostsCount: { en: 'boosts', ru: 'настр.' },
  reasonUrgent: { en: 'Urgent', ru: 'Срочно' },
  reasonBlocked: { en: 'Blocked', ru: 'Блокер' },
  reasonRisk: { en: 'Risk', ru: 'Риск' },
  reasonReview: { en: 'Review', ru: 'Ревью' },
  reasonRoutine: { en: 'Routine', ru: 'Обычное' },
  reasonQuestion: { en: 'Question', ru: 'Вопрос' },
  reasonError: { en: 'Error', ru: 'Ошибка' },
  priorityScore: { en: 'Priority', ru: 'Приоритет' },
  history: { en: 'History', ru: 'История' },
  historyLoading: { en: 'Loading history\u2026', ru: 'Загрузка истории\u2026' },
  historyEmpty: {
    en: 'No earlier updates for this thread.',
    ru: 'Более ранних обновлений нет.',
  },
  historyFailed: {
    en: 'Could not load history.',
    ru: 'Не удалось загрузить историю.',
  },
  closeHistory: { en: 'Close history', ru: 'Закрыть историю' },
};

const storageKey = 't3-swipe-language';
function preference() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
  return /^ru(?:-|$)/i.test(navigator.language) ? 'ru' : 'en';
}

export const language = preference();
export const t = (key) => copy[key][language];

export function localize() {
  document.documentElement.lang = language;
  document.querySelector('link[rel=manifest]').href =
    language === 'ru' ? '/manifest.ru.webmanifest' : '/manifest.webmanifest';
  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const attr of ['title', 'aria-label', 'placeholder', 'content']) {
    for (const node of document.querySelectorAll('[data-i18n-' + attr + ']')) {
      node.setAttribute(attr, t(node.getAttribute('data-i18n-' + attr)));
    }
  }
  const select = document.querySelector('#language');
  select.value = language;
  select.addEventListener('change', () => {
    if (select.value === language) return;
    try {
      localStorage.setItem(storageKey, select.value);
      location.reload();
    } catch {
      select.value = language;
    }
  });
}
