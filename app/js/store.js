// Состояние приложения и действия над ним. Экраны читают state и вызывают эти функции.
import { reactive } from 'vue';
import { api, isDemo } from './api.js?v=2612151440';
import { monthStart, addMonths, isoDate, parseIso, money } from './utils.js?v=2612151440';

export const state = reactive({
  isDemo,
  ready: false,
  session: null,
  me: null,          // запись members текущего пользователя
  profileLoading: false, // вошли, но ещё не знаем, есть ли у нас бюджет — не показываем экран создания
  profileError: '',  // не удалось узнать, есть ли у нас бюджет
  household: null,
  members: [],
  accounts: [],
  categoryGroups: [],
  categories: [],
  cashbacks: [],     // кэшбэки текущего календарного месяца
  balances: {},      // account_id → остаток
  month: monthStart(new Date()),
  transactions: [],  // операции выбранного месяца
  limitTx: [],       // траты за сроки лимитов: срок может выходить за выбранный месяц
  undoStack: [],     // последние действия с операциями, которые можно отменить
  txLoading: false,
  dataVersion: 0,    // растёт при каждом обновлении данных — чтобы отчёты пересчитывались
  offline: null,     // { savedAt } — нет интернета, показан последний сохранённый снимок
  toast: null,
});

// ---------- Снимок данных для работы без интернета ----------
// После каждой загрузки последние данные сохраняются на устройстве. Без сети приложение
// открывается с ними: можно посмотреть остатки, кэшбэки и историю, но не менять.
const SNAPSHOT_KEY = 'offline-snapshot-v1';
const SNAPSHOT_MONTHS = 6; // сколько последних просмотренных месяцев операций хранить

function readSnapshot() {
  try { return JSON.parse(localStorage.getItem(SNAPSHOT_KEY)); } catch { return null; }
}

function saveSnapshot() {
  if (isDemo || state.offline || !state.me || !state.session) return;
  try {
    const prev = readSnapshot();
    const userId = state.session.user.id;
    const months = { ...(prev?.user?.id === userId ? prev.months : {}), [isoDate(state.month)]: state.transactions };
    const keep = Object.keys(months).sort().slice(-SNAPSHOT_MONTHS);
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
      savedAt: Date.now(),
      user: { id: userId, email: state.session.user.email },
      me: state.me, household: state.household, members: state.members, accounts: state.accounts,
      categoryGroups: state.categoryGroups, categories: state.categories, cashbacks: state.cashbacks,
      balances: state.balances, limitTx: state.limitTx, months: Object.fromEntries(keep.map((k) => [k, months[k]])),
    }));
  } catch { /* места нет или хранилище недоступно — просто не сохраняем */ }
}

const BOOT_LIMIT_MS = 3500;  // дольше этого с начала запуска не ждём сеть, если есть снимок
const RECONNECT_MS = 20000;  // как часто проверять, вернулась ли связь
export const ADVICE_KEY = 'limit-advice-v1'; // предложение GigaChat по лимитам, пока его не применили или не отменили

export const OFFLINE_TEXT = 'Нет связи — изменения недоступны';
const isNetworkError = (e) => /связи с сервером|failed to fetch|networkerror|load failed/i.test(e?.message ?? '');

function goOffline(snap) {
  Object.assign(state, {
    session: { user: snap.user }, me: snap.me, household: snap.household, members: snap.members,
    accounts: snap.accounts, categoryGroups: snap.categoryGroups, categories: snap.categories,
    cashbacks: snap.cashbacks, balances: snap.balances, limitTx: snap.limitTx ?? [],
    transactions: snap.months[isoDate(state.month)] ?? [],
    offline: { savedAt: snap.savedAt },
  });
  state.dataVersion++;
}

// Сеть вернулась — загрузить свежие данные и снова разрешить изменения.
let reconnecting = false;
async function reconnect() {
  if (!state.offline || reconnecting) return;
  reconnecting = true;
  try {
    const session = await api.getSession();
    if (!session) return;
    // Снимок остаётся на экране, пока база не ответит.
    await api.getMe(session.user.id);
    state.session = session;
    state.offline = null;
    await loadProfile();
    listenAuth();
    toast('Связь восстановлена, данные обновлены');
  } catch {
    const snap = readSnapshot();
    if (snap) goOffline(snap);
  } finally {
    reconnecting = false;
  }
}
if (!isDemo) {
  window.addEventListener('online', () => setTimeout(reconnect, 1000));
  // Сеть бывает «есть, но не отвечает», и тогда браузер ни о чём не сообщает: проверяем сами.
  setInterval(reconnect, RECONNECT_MS);
}

let authListening = false;
function listenAuth() {
  if (authListening) return;
  authListening = true;
  api.onAuthChange((session) => {
    if (state.offline) return;
    const changed = session?.user?.id !== state.session?.user?.id;
    state.session = session;
    if (changed) loadProfile().catch((e) => toast(e.message, 'error'));
  });
}

let unsubscribe = null;
let refreshTimer = null;
let monthRequest = 0;
let toastTimer = null;

export function toast(text, type = 'ok') {
  state.toast = { text, type };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.toast = null; }, type === 'error' ? 5000 : 2500);
}

export async function init() {
  const snap = isDemo ? null : readSnapshot();
  // Без сети запросы могут молчать очень долго, а телефон при этом считает, что интернет есть.
  // Если сеть не ответила вовремя, показываем снимок, а она тем временем пусть догружается.
  const slowTimer = snap && setTimeout(() => {
    goOffline(snap);
    state.ready = true;
  }, Math.max(0, BOOT_LIMIT_MS - performance.now()));
  try {
    if (snap && navigator.onLine === false) {
      clearTimeout(slowTimer);
      return goOffline(snap);
    }
    const session = await api.getSession();
    if (!state.offline) state.session = session;
    listenAuth();
    if (!state.offline) await loadProfile();
    clearTimeout(slowTimer);
    reconnect(); // успели показать снимок — заменить его свежими данными
  } catch (e) {
    clearTimeout(slowTimer);
    if (state.offline) return;
    if (snap && isNetworkError(e)) goOffline(snap);
    else toast(e.message, 'error');
  } finally {
    state.ready = true;
  }
}

let profileRequest = 0;
export async function loadProfile() {
  const req = ++profileRequest;
  unsubscribe?.();
  unsubscribe = null;
  state.profileError = '';
  if (!state.session) {
    Object.assign(state, {
      me: null, household: null, members: [], accounts: [], categoryGroups: [], categories: [], cashbacks: [],
      transactions: [], limitTx: [], balances: {}, undoStack: [], profileLoading: false,
    });
    return;
  }
  // Пока база не ответила, есть ли у нас бюджет, показываем «Загрузка…», а не экран создания бюджета.
  state.profileLoading = true;
  let me;
  try {
    me = await api.getMe(state.session.user.id);
  } catch (e) {
    if (req === profileRequest) {
      state.profileLoading = false;
      if (!state.me) state.profileError = e.message;
    }
    throw e;
  }
  if (req !== profileRequest) return; // пока ждали, сменился аккаунт — этот ответ устарел
  state.me = me;
  state.household = me?.household ?? null;
  state.profileLoading = false;
  if (!me) return;
  state.undoStack = readUndo(me.user_id);
  await loadAll();
  unsubscribe = api.subscribe(scheduleRefresh);
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => loadAll().catch(() => {}), 400);
}

export async function loadAll() {
  const [me, members, accounts, categoryGroups, categories, cashbacks] = await Promise.all([
    api.getMe(state.session.user.id),
    api.listMembers(), api.listAccounts(), api.listCategoryGroups(), api.listCategories(),
    api.listCashbacks(currentMonthIso()), loadBalances(), loadMonth(),
  ]);
  if (!me) return loadProfile(); // нас удалили из семьи — вернуться на экран выбора
  const limitTx = await loadLimitTx(categories);
  Object.assign(state, { me, household: me.household, members, accounts, categoryGroups, categories, cashbacks, limitTx });
  saveSnapshot();
}

// Траты за все сроки лимитов. Если лимитов со сроком нет, лишний запрос не нужен.
async function loadLimitTx(categories) {
  const dated = categories.filter((c) => c.monthly_limit && c.limit_from && c.limit_until);
  if (!dated.length) return [];
  const from = dated.map((c) => c.limit_from).sort()[0], until = dated.map((c) => c.limit_until).sort().at(-1);
  const end = parseIso(until);
  end.setDate(end.getDate() + 1);
  return (await api.listTransactions(from, isoDate(end))).filter((t) => t.kind === 'expense');
}

export const currentMonthIso = () => isoDate(monthStart(new Date()));

// Кэшбэки месяца целиком: rows — что должно остаться, removedIds — что удалить.
export const saveCashbackMonth = (rows, removedIds) => act(async () => {
  // Удалённые и сохранённые сразу отмечаются, чтобы повторное нажатие после сбоя ничего не задвоило.
  while (removedIds.length) {
    await api.deleteCashback(removedIds[0]);
    removedIds.shift();
  }
  for (const row of rows) row.id = (await api.saveCashback(row)).id;
}, 'Кэшбэки сохранены');

// Администратор меняет счета, категории и любые операции.
export const isAdmin = () => state.me?.role === 'admin';
// Сумму, категорию, счета, дату и комментарий любой операции может поправить любой участник бюджета.
export const canEditTx = () => true;
// Удалить участник может только запись, которую внёс сам и которая по-прежнему его (её) трата.
export const canDeleteTx = (t) => isAdmin() || !t?.id
  || (t.created_by === state.me?.user_id && (t.spent_by ?? t.created_by) === state.me?.user_id);

async function loadBalances() {
  const rows = await api.listBalances();
  state.balances = Object.fromEntries(rows.map((r) => [r.account_id, Number(r.balance)]));
}

export async function loadMonth() {
  const req = ++monthRequest;
  if (state.offline) {
    // Без интернета — операции месяца из снимка, если этот месяц уже открывали.
    state.transactions = readSnapshot()?.months?.[isoDate(state.month)] ?? [];
    state.dataVersion++;
    return;
  }
  state.txLoading = true;
  try {
    const rows = await api.listTransactions(isoDate(state.month), isoDate(addMonths(state.month, 1)));
    if (req !== monthRequest) return; // пока грузили, пользователь переключил месяц
    state.transactions = rows;
    state.dataVersion++;
    saveSnapshot();
  } finally {
    if (req === monthRequest) state.txLoading = false;
  }
}

export function shiftMonth(n) {
  state.month = addMonths(state.month, n);
  loadMonth().catch((e) => toast(e.message, 'error'));
}

// Обёртка для действий: показывает ошибку и обновляет данные после успеха.
async function act(fn, okText) {
  if (state.offline) {
    toast(OFFLINE_TEXT, 'error');
    throw new Error(OFFLINE_TEXT);
  }
  try {
    const result = await fn();
    await loadAll();
    if (okText) toast(okText);
    return result;
  } catch (e) {
    toast(e.message, 'error');
    throw e;
  }
}

// ---------- Отмена последних действий с операциями ----------
// Список хранится на устройстве, поэтому отменить можно и после перезапуска приложения.
const UNDO_KEY = 'tx-undo-v1';
const UNDO_LIMIT = 5;

function readUndo(userId) {
  try {
    const saved = JSON.parse(localStorage.getItem(UNDO_KEY));
    return saved?.userId === userId ? saved.items : [];
  } catch { return []; }
}
function setUndo(items) {
  state.undoStack = items;
  try { localStorage.setItem(UNDO_KEY, JSON.stringify({ userId: state.me?.user_id, items })); } catch { /* останется до закрытия окна */ }
}
const remember = (entry) => setUndo([...state.undoStack, JSON.parse(JSON.stringify(entry))].slice(-UNDO_LIMIT));
const describeTx = (t) => `${t.kind === 'transfer' ? 'перевод' : `«${state.categories.find((c) => c.id === t.category_id)?.name ?? 'Без категории'}»`} ${money(t.amount)}`;

let undoing = false;
export async function undoLast() {
  const entry = state.undoStack.at(-1);
  if (!entry || undoing) return;
  undoing = true;
  try {
    await act(async () => {
      try {
        if (entry.action === 'add') for (const id of entry.ids) await api.deleteTransaction(id);
        if (entry.action === 'edit') await api.saveTransaction(entry.tx);
        if (entry.action === 'delete') await api.restoreTransaction(entry.tx);
      } catch (e) {
        if (isNetworkError(e)) throw e; // появится связь — можно будет повторить
        setUndo(state.undoStack.filter((x) => x !== entry));
        throw new Error('Не удалось отменить: эту операцию уже изменили или удалили');
      }
      setUndo(state.undoStack.filter((x) => x !== entry));
    }, `Отменено ${entry.text}`);
  } catch { /* показано */ } finally {
    undoing = false;
  }
}

export const saveTransaction = (t, before) => act(async () => {
  const saved = await api.saveTransaction(t);
  remember(t.id
    ? { action: 'edit', tx: before, text: `изменение: ${describeTx(before)}` }
    : { action: 'add', ids: [saved.id], text: `добавление: ${describeTx(t)}` });
}, t.id ? 'Изменения сохранены' : 'Операция добавлена');
// Несколько операций разом (из распознанного скриншота) одним запросом:
// при ошибке не сохраняется ни одна, и повторное нажатие не создаст дублей.
export const importTransactions = (list) =>
  act(async () => {
    const rows = await api.insertTransactions(list);
    remember({ action: 'add', ids: rows.map((r) => r.id), text: `добавление списком: ${rows.length} шт.` });
  }, `Добавлено операций: ${list.length}`);

export const deleteTransaction = (t) => act(async () => {
  await api.deleteTransaction(t.id);
  remember({ action: 'delete', tx: t, text: `удаление: ${describeTx(t)}` });
}, 'Операция удалена');
export const saveAccount = (a) => act(() => api.saveAccount(a), 'Счёт сохранён');

// Стартовые остатки сразу для нескольких счетов: [{ account, initial_balance }].
export const saveStartBalances = (changes) => act(async () => {
  for (const { account, initial_balance } of changes) await api.saveAccount({ ...account, initial_balance });
}, 'Стартовые остатки сохранены');
export const markReconciled = (a, clear = false) =>
  act(() => api.markReconciled(a.id, clear), clear ? 'Отметка сверки снята' : `«${a.name}»: сумма сверена`);
export const deleteAccount = (id) => act(() => api.deleteAccount(id), 'Счёт удалён');
export const saveCategory = (c) => act(() => api.saveCategory(c), 'Категория сохранена');
// Лимиты сразу для нескольких категорий: [{ category, monthly_limit, limit_from, limit_until }].
export const saveCategoryLimits = (changes) => act(async () => {
  for (const { category, ...limit } of changes) await api.saveCategory({ ...category, ...limit });
}, 'Лимиты сохранены');
export const deleteCategory = (id) => act(() => api.deleteCategory(id), 'Категория удалена');
export const saveCategoryGroup = (g) => act(() => api.saveCategoryGroup(g), 'Раздел сохранён');
export const deleteCategoryGroup = (id) =>
  act(() => api.deleteCategoryGroup(id), 'Раздел удалён, его категории перенесены в «Без раздела»');

// Перенос категории в другой раздел (groupId = null — «без раздела») на место index.
export async function moveCategory(category, groupId, targetItems, index) {
  if (state.offline) return toast(OFFLINE_TEXT, 'error');
  const list = targetItems.filter((c) => c.id !== category.id);
  list.splice(index, 0, category);
  category.group_id = groupId;
  list.forEach((c, i) => { c.sort = i + 1; });
  try {
    await api.saveCategory({ ...category });
    await api.reorder('categories', list.map((c) => c.id));
  } catch (e) {
    toast(e.message, 'error');
  }
  await loadAll().catch(() => {});
}

// Архив: запись пропадает из списков и выбора, но её история остаётся.
export function setArchived(table, item, archived) {
  const save = table === 'accounts' ? api.saveAccount : api.saveCategory;
  return act(() => save({ ...item, archived }), archived ? `«${item.name}» в архиве` : `«${item.name}» возвращён из архива`);
}

// Перетаскивание: items — записи одной группы в текущем порядке.
export async function reorder(table, items, from, to) {
  if (state.offline) return toast(OFFLINE_TEXT, 'error');
  const list = items.slice();
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  list.forEach((row, i) => { row.sort = i + 1; }); // сразу показать новый порядок
  try {
    await api.reorder(table, list.map((row) => row.id));
  } catch (e) {
    toast(e.message, 'error');
    await loadAll().catch(() => {});
  }
}

export const updateMyName = (name) =>
  act(() => api.updateMember(state.me.user_id, { display_name: name }), 'Имя сохранено');

export const updateHouseholdName = (name) =>
  act(() => api.updateHousehold(state.household.id, { name }), 'Название сохранено');

export async function setupHousehold(mode, { name, code, displayName }) {
  try {
    if (mode === 'create') await api.createHousehold(name, displayName);
    else await api.joinHousehold(code, displayName);
  } catch (e) {
    // Уже состоим в бюджете — не ошибка: просто открыть его.
    if (!(await api.getMe(state.session.user.id).catch(() => null))) throw e;
  }
  await loadProfile();
}

// При выходе снимок данных стирается: на устройстве не остаётся чужих денег.
export async function signOut() {
  try { localStorage.removeItem(SNAPSHOT_KEY); localStorage.removeItem(ADVICE_KEY); localStorage.removeItem(UNDO_KEY); } catch { /* хранилище недоступно */ }
  if (state.offline) {
    state.offline = null;
    state.session = null;
    await api.signOut().catch(() => {});
    return loadProfile();
  }
  return api.signOut();
}
