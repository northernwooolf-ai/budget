// Распознавание операций со скриншота банковского приложения через GigaChat.
// Ключ GigaChat хранится в секретах Supabase (GIGACHAT_AUTH_KEY) и в приложение не попадает.
// Вызывать могут только вошедшие пользователи (проверка JWT включена по умолчанию).
//
// Запрос:  { image: "<base64>", mime: "image/png", today: "2026-10-28", categories: [{ id, name, kind }], accounts: [{ id, name, type, last4 }] }
//          { text: "купил еды на 392 рубля…", today, categories, accounts: [{ id, name, type }] } — надиктованные операции
//          { chat: [{ role, content }], context: "данные бюджета", today } — вопрос помощнику
//          { advise: [{ id, name, months: [числа], average }], income, months: ["2026-07", …] } — рекомендованные лимиты
//          { cashback_list: "текст", accounts: [{ id, name }], categories: [{ id, name }] } — список выбранных кэшбэков
//          { check: true } — проверить подключение и список доступных моделей
// Ответ:   { bank, operations: [{ date, time, amount, direction, description, category_id, account_id, card }], rejected }
//          для чата — { answer: "текст" }; для лимитов — { limits: [{ id, limit, reason }] }
//          для кэшбэков — { cashbacks: [{ account_id, label, percent, category_ids }], unknown: ["строка"] }

const OAUTH_URL = 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth';
const API_URL = 'https://gigachat.devices.sberbank.ru/api/v1';
// Сертификаты Минцифры, которыми подписаны серверы GigaChat (ссылка из документации Сбера).
const CA_URLS = [
  'https://gu-st.ru/content/lending/russian_trusted_root_ca_pem.crt',
  'https://gu-st.ru/content/lending/russian_trusted_sub_ca_pem.crt',
];
const MODEL = Deno.env.get('GIGACHAT_MODEL') ?? 'GigaChat-2-Max';
// Физлицам — GIGACHAT_API_PERS, ИП и юрлицам — GIGACHAT_API_B2B или GIGACHAT_API_CORP.
const SCOPE = Deno.env.get('GIGACHAT_SCOPE')?.trim() || 'GIGACHAT_API_PERS';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

class UserError extends Error {}

// ---------- Подключение к GigaChat ----------

let httpClient: Deno.HttpClient | null = null;
async function client(): Promise<Deno.HttpClient> {
  if (httpClient) return httpClient;
  if (typeof Deno.createHttpClient !== 'function') {
    throw new UserError('Сервер Supabase не позволяет подключить сертификат Минцифры для GigaChat');
  }
  const caCerts = await Promise.all(CA_URLS.map(async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new UserError('Не удалось скачать сертификат Минцифры для GigaChat');
    return await res.text();
  }));
  httpClient = Deno.createHttpClient({ caCerts });
  return httpClient;
}

let token: { value: string; expiresAt: number } | null = null;
async function accessToken(): Promise<string> {
  if (token && token.expiresAt - Date.now() > 60_000) return token.value;
  // В секрет часто попадают лишние пробелы, перенос строки или слово «Basic» — убираем их.
  const key = (Deno.env.get('GIGACHAT_AUTH_KEY') ?? '').trim().replace(/^Basic\s+/i, '').replace(/\s+/g, '');
  if (!key) throw new UserError('В секретах Supabase не задан GIGACHAT_AUTH_KEY');
  const res = await fetch(OAUTH_URL, {
    method: 'POST',
    client: await client(),
    headers: {
      Authorization: `Basic ${key}`,
      RqUID: crypto.randomUUID(),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: `scope=${SCOPE}`,
  });
  if (res.status === 401 || res.status === 400) {
    // Показываем, что именно ответил GigaChat: по этому тексту видно, ключ неверный, отозван или не тот scope.
    const reason = (await res.text()).slice(0, 200);
    console.error('GigaChat OAuth', res.status, reason);
    throw new UserError(`Ключ GigaChat не подошёл (код ${res.status}, scope ${SCOPE}): ${reason}. Проверьте GIGACHAT_AUTH_KEY`);
  }
  if (!res.ok) throw new UserError(`GigaChat не выдал доступ (код ${res.status})`);
  const data = await res.json();
  token = { value: data.access_token, expiresAt: Number(data.expires_at) };
  return token.value;
}

async function gigachat(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    client: await client(),
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await accessToken()}`, Accept: 'application/json' },
  });
  if (res.ok) return res;
  // Токен отозвали раньше срока — получить новый и повторить один раз.
  if (res.status === 401 && !retried) {
    token = null;
    return gigachat(path, init, true);
  }
  const text = await res.text();
  if (res.status === 402) throw new UserError('Закончился бесплатный лимит GigaChat или эта модель недоступна в бесплатном режиме');
  if (res.status === 429) throw new UserError('Слишком много запросов к GigaChat. Подождите минуту');
  throw new UserError(`GigaChat ответил ошибкой ${res.status}: ${text.slice(0, 200)}`);
}

// ---------- Распознавание ----------

function prompt(
  today: string,
  categories: { id: string; name: string; kind: string }[],
  accounts: { id: string; name: string; type: string; last4?: string | null }[],
) {
  const list = categories.map((c) => `${c.id} | ${c.kind === 'income' ? 'доход' : 'расход'} | ${c.name}`).join('\n');
  const cards = accounts.map((a) => `${a.id} | ${ACCOUNT_KINDS[a.type] ?? 'счёт'} | ${a.name} | ${a.last4 ?? 'цифры неизвестны'}`).join('\n');
  return `На изображении — скриншот из банковского приложения (Сбербанк, ОТП, Т-Банк, Озон Банк, МКБ, Wildberries Банк или другого).
Найди на нём все операции: покупки, оплаты, переводы, пополнения, зачисления.
Каждая строка операции на скриншоте — отдельный элемент ответа. Если несколько строк одинаковы (та же сумма и то же описание, например несколько поездок в автобусе подряд), верни КАЖДУЮ из них: не объединяй и не убирай повторы. Количество элементов в operations должно совпадать с количеством строк операций на скриншоте.
Сегодня ${today}. «Сегодня» и «Вчера» переведи в даты; если год не указан — считай, что это ближайшая прошедшая дата.
Для каждой операции подбери категорию из списка (формат: id | вид | название) или null, если ни одна не подходит:
${list}

Счета пользователя (формат: id | вид | название | последние 4 цифры карты):
${cards}
Если на скриншоте видно, с какой карты операция (последние 4 цифры, название карты, слова «кредитная» или «дебетовая»), укажи account_id этого счёта и цифры в card. Если этого не видно, пиши null: не угадывай.

Ответь ТОЛЬКО JSON без пояснений и без markdown, строго в таком виде:
{"bank":"название банка или null","operations":[{"date":"ГГГГ-ММ-ДД или null","time":"ЧЧ:ММ или null","amount":123.45,"direction":"expense или income","description":"магазин или описание","category_id":"id из списка или null","account_id":"id из списка счетов или null","card":"последние 4 цифры карты со скриншота или null"}]}
Сумму пиши положительным числом без знака и валюты. Списания и покупки — expense, зачисления и пополнения — income.`;
}

// «1 874,50», «1.874,50», «1,874.50», 1874.5 → 1874.5. Последний из знаков «,» или «.» — дробный.
function parseAmount(value: unknown): number {
  if (typeof value === 'number') return Math.abs(value);
  const s = String(value ?? '').replace(/[^\d.,]/g, '');
  const last = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  const decimals = last >= 0 && s.length - last - 1 <= 2;
  const whole = (decimals ? s.slice(0, last) : s).replace(/[.,]/g, '');
  return Math.abs(Number(decimals ? `${whole}.${s.slice(last + 1)}` : whole));
}

function parseAnswer(text: string) {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  if (start < 0 || end < start) throw new UserError('GigaChat не нашёл операций');
  let data;
  try { data = JSON.parse(cleaned.slice(start, end + 1)); } catch { throw new UserError('GigaChat вернул ответ в неожиданном виде, попробуйте ещё раз'); }
  const all = (Array.isArray(data.operations) ? data.operations : [])
    .map((o: Record<string, unknown>) => ({
      date: typeof o.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null,
      time: typeof o.time === 'string' ? o.time : null,
      amount: parseAmount(o.amount),
      direction: o.direction === 'income' ? 'income' : 'expense',
      description: String(o.description ?? '').slice(0, 200),
      category_id: typeof o.category_id === 'string' ? o.category_id : null,
      account_id: typeof o.account_id === 'string' ? o.account_id : null,
      card: String(o.card ?? '').match(/\d{4}/)?.[0] ?? null,
    }));
  const operations = all.filter((o: { amount: number }) => o.amount > 0);
  return {
    bank: typeof data.bank === 'string' ? data.bank : null,
    operations,
    rejected: all.length - operations.length, // строки, где не удалось разобрать сумму
  };
}

async function recognize(body: { image: string; mime?: string; today?: string; categories?: []; accounts?: [] }) {
  if (body.image.length * 3 / 4 > MAX_IMAGE_BYTES) throw new UserError('Скриншот слишком большой (больше 8 МБ)');
  const bytes = Uint8Array.from(atob(body.image), (c) => c.charCodeAt(0));
  const mime = body.mime ?? 'image/png';

  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), `screenshot.${mime.split('/')[1] ?? 'png'}`);
  form.append('purpose', 'general');
  const file = await (await gigachat('/files', { method: 'POST', body: form })).json();

  try {
    const res = await gigachat('/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.1,
        messages: [{
          role: 'user',
          content: prompt(body.today ?? new Date().toISOString().slice(0, 10), body.categories ?? [], body.accounts ?? []),
          attachments: [file.id],
        }],
      }),
    });
    const answer = await res.json();
    return parseAnswer(answer.choices?.[0]?.message?.content ?? '');
  } finally {
    // Скриншот больше не нужен — удаляем его из хранилища GigaChat до ответа приложению.
    try { await gigachat(`/files/${file.id}/delete`, { method: 'POST' }); } catch { /* не мешаем ответу */ }
  }
}

async function complete(messages: { role: string; content: string }[], temperature: number): Promise<string> {
  const res = await gigachat('/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, temperature, messages }),
  });
  const answer = await res.json();
  return answer.choices?.[0]?.message?.content ?? '';
}

// ---------- Надиктованные операции ----------

const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const ACCOUNT_KINDS: Record<string, string> = {
  cash: 'наличные', debit: 'дебетовая карта', credit: 'кредитная карта', deposit: 'вклад',
  investment: 'инвестиции', lent: 'расчёты с человеком', borrowed: 'кредит',
};

// \b в JS не работает с кириллицей, поэтому границы слов заданы через (?<![а-яё]) и (?![а-яё]).
// Банки, как их пишут в названиях счетов и как их произносят (распознавание речи коверкает названия).
const BANKS: Record<string, RegExp> = {
  sber: /сбер/i,
  tbank: /т-?\s?банк|тбанк|тиньк|тиньф|тинек|тинёк|тинко|tinkoff|tbank/i,
  otp: /(?<![а-яё])отп(?![а-яё])|otp/i,
  ozon: /озон|ozon/i,
  mkb: /(?<![а-яё])мкб(?![а-яё])|московск\S* кредитн/i,
  wb: /(?<![а-яё])вб(?![а-яё])|wildberries|вайлдбер|вилдбер|валдбер|(?<![a-z])wb(?![a-z])/i,
  alfa: /альфа|alfa/i,
};
const bankOf = (text: string) => Object.keys(BANKS).find((k) => BANKS[k].test(text)) ?? null;

// Вид счёта по словам человека или по сокращению в названии счёта (КК, ДК).
function kindOf(text: string): string | null {
  const t = text.toLowerCase();
  if (/кредитк|кредитн|(?<![а-яё])кк(?![а-яё])/.test(t)) return 'credit';
  if (/дебетов|дебетк|зарплатн|(?<![а-яё])дк(?![а-яё])/.test(t)) return 'debit';
  if (/наличн|(?<![а-яё])налом(?![а-яё])|(?<![а-яё])нал(?![а-яё])|(?<![а-яё])(кэш|кеш)(?![а-яё])/.test(t)) return 'cash';
  return null;
}

type Acc = { id: string; name: string; type: string };

// GigaChat путает длинные id и похожие карты, поэтому счёт выбираем сами:
// по банку и виду карты, которые он выписал из текста. Его выбор берём, только если он с этим совпадает.
function resolveAccount(accounts: Acc[], picked: Acc | undefined, bankSaid: string, kindSaid: string): string | null {
  const bank = bankOf(bankSaid);
  const kind = kindOf(kindSaid) ?? (kindSaid === 'credit' || kindSaid === 'debit' || kindSaid === 'cash' ? kindSaid : null);
  if (!bank && !kind) return picked?.id ?? null;
  const fits = (a: Acc) => (!bank || bankOf(a.name) === bank) && (!kind || a.type === kind);
  const candidates = accounts.filter(fits);
  if (picked && fits(picked)) return picked.id;
  if (candidates.length === 1) return candidates[0].id;
  // Несколько подходящих (например, у двоих одинаковые карты) или ни одного: пусть человек выберет сам.
  return null;
}

async function dictation(body: { text: string; today?: string; categories?: []; accounts?: [] }) {
  const text = body.text.trim().slice(0, 2000);
  if (!text) throw new UserError('Ничего не надиктовано');
  const today = body.today ?? new Date().toISOString().slice(0, 10);
  const weekday = WEEKDAYS[new Date(`${today}T12:00:00Z`).getUTCDay()];
  const categories = (body.categories ?? []) as { id: string; name: string; kind: string }[];
  const accounts = (body.accounts ?? []) as Acc[];
  // Счета и категории пронумерованы: короткий номер GigaChat не перепутает, в отличие от длинного id.
  const content = `Пользователь надиктовал голосом одну или несколько операций семейного бюджета. Текст получен распознаванием речи, в нём бывают ошибки.
Сегодня ${today}, ${weekday}. «Сегодня», «вчера», «позавчера», дни недели переведи в даты; если дата не названа — сегодня.

Счета (формат: номер | вид | название). В названиях: КК — кредитная карта, ДК — дебетовая карта, ТБанк = Т-Банк = Тинькофф, ВБ = Wildberries Банк, последнее слово — чей счёт.
${accounts.map((a, i) => `${i + 1} | ${ACCOUNT_KINDS[a.type] ?? 'счёт'} | ${a.name}`).join('\n')}

Категории (формат: номер | вид | название):
${categories.map((c, i) => `${i + 1} | ${c.kind === 'income' ? 'доход' : 'расход'} | ${c.name}`).join('\n')}

Ответь ТОЛЬКО JSON без пояснений и без markdown, строго в таком виде:
{"operations":[{"date":"ГГГГ-ММ-ДД","amount":123.45,"direction":"expense или income","description":"кратко: что купили или откуда деньги","category":номер категории или null,"bank_said":"банк, как его назвали в тексте, или null","card_said":"кредитная, дебетовая, наличные или null — как сказано в тексте","account":номер счёта или null}]}
Сумму пиши положительным числом («полторы тысячи» — 1500, «392 рубля 50 копеек» — 392.5). Покупки и оплаты — expense, зарплата, возвраты и поступления — income.
Счёт выбирай строго по банку и виду карты из текста: «кредитка тинькофф» — счёт с ТБанк и КК, «дебетовая озон» — счёт с ОЗОН и ДК, «налом» — наличные. Банк в названии счёта должен совпадать с названным. Если счёт не назван — null.

Текст: «${text}»`;
  const answer = await complete([{ role: 'user', content }], 0.1);
  const result = parseAnswer(answer);
  // parseAnswer не знает про номера — достаём их из того же ответа.
  const cleaned = answer.replace(/```(?:json)?/gi, '').trim();
  const raw = JSON.parse(cleaned.slice(cleaned.indexOf('{'), cleaned.lastIndexOf('}') + 1));
  const ops = (Array.isArray(raw.operations) ? raw.operations : []).filter((o: Record<string, unknown>) => parseAmount(o.amount) > 0);
  // Если GigaChat не выписал банк или вид карты, а операция одна, ищем их прямо в тексте.
  const single = ops.length === 1;
  result.operations.forEach((op: Record<string, unknown>, i: number) => {
    const o = ops[i] ?? {};
    const cat = categories[Number(o.category) - 1];
    op.category_id = cat && cat.kind === op.direction ? cat.id : null;
    const said = (v: unknown) => (typeof v === 'string' && v.trim() && v !== 'null' ? v : single ? text : '');
    const bankSaid = said(o.bank_said), kindSaid = said(o.card_said);
    op.account_id = resolveAccount(accounts, accounts[Number(o.account) - 1], bankSaid, kindSaid);
  });
  return result;
}

// ---------- Помощник: вопросы о бюджете ----------

const MAX_CONTEXT = 60_000;

async function chat(body: { chat: { role: string; content: string }[]; context?: string; today?: string }) {
  const history = body.chat
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  if (!history.length || history[history.length - 1].role !== 'user') throw new UserError('Не передан вопрос');
  const system = `Ты — помощник в приложении «Семейный бюджет». Сегодня ${body.today ?? new Date().toISOString().slice(0, 10)}.
Отвечай по-русски, коротко и по делу: 1–5 предложений или короткий список. Без markdown-таблиц и заголовков.
Опирайся только на данные бюджета ниже. Если данных не хватает — честно скажи, чего не хватает. Не придумывай суммы.
Суммы пиши в рублях с пробелами между тысячами, например «12 345 ₽». Готовые итоги в данных уже посчитаны — бери их, а не складывай сам.
Вопрос «какой картой платить» решай по кэшбэкам этого месяца: подбери категорию кэшбэка по смыслу покупки (цветы — «Цветы», иначе «Все покупки»), назови карту и процент.

Данные бюджета:
${String(body.context ?? '').slice(0, MAX_CONTEXT)}`;
  return { answer: (await complete([{ role: 'system', content: system }, ...history], 0.3)).trim() };
}

// ---------- Рекомендованные лимиты по категориям ----------

type SpendRow = { id: string; name: string; months: number[]; average: number };

async function adviseLimits(body: { advise: SpendRow[]; income?: number; months?: string[] }) {
  const rows = body.advise.slice(0, 200);
  const lines = rows.map((r) => `${r.id} | ${String(r.name).slice(0, 80)} | ${r.months.join(', ')} | среднее ${r.average}`).join('\n');
  const content = `Ты помогаешь семье вести бюджет. Ниже расходы по категориям за месяцы: ${(body.months ?? []).join(', ')}.
Формат строки: id | категория | сумма за каждый месяц в рублях | среднее в месяц.
${lines}
${body.income ? `Средний доход семьи в месяц: ${body.income} ₽.` : ''}

Предложи месячный лимит для КАЖДОЙ категории из списка:
- за основу возьми среднее;
- разовый всплеск в одном месяце (крупная покупка) не закладывай целиком;
- обязательные и регулярные платежи (ЖКХ, связь, подписки, кредиты, лекарства) не занижай;
- для необязательных трат (кафе, развлечения, сладости, такси) предлагай на 5–10% ниже среднего, чтобы было на чём сэкономить;
${body.income ? '- сумма всех лимитов не должна превышать средний доход;\n' : ''}- округляй до 100 ₽.

Ответь ТОЛЬКО JSON без пояснений и без markdown, строго в таком виде:
{"limits":[{"id":"id из списка","limit":12300,"reason":"почему такой лимит, до 8 слов"}]}`;
  const text = await complete([{ role: 'user', content }], 0.2);
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  let data;
  try { data = JSON.parse(cleaned.slice(start, end + 1)); } catch { throw new UserError('GigaChat вернул ответ в неожиданном виде, попробуйте ещё раз'); }
  const known = new Set(rows.map((r) => r.id));
  const limits = (Array.isArray(data.limits) ? data.limits : [])
    .filter((l: Record<string, unknown>) => known.has(String(l.id)))
    .map((l: Record<string, unknown>) => ({
      id: String(l.id),
      limit: Math.max(100, Math.round(parseAmount(l.limit) / 100) * 100),
      reason: String(l.reason ?? '').slice(0, 80),
    }))
    .filter((l: { limit: number }) => Number.isFinite(l.limit));
  if (!limits.length) throw new UserError('GigaChat не предложил лимитов, попробуйте ещё раз');
  return { limits };
}

// ---------- Список выбранных кэшбэков ----------

type Named = { id: string; name: string };

// Карты и категории в запросе пронумерованы: короткий номер GigaChat не перепутает, в отличие от длинного id.
async function parseCashbacks(body: { cashback_list: string; accounts?: Named[]; categories?: Named[] }) {
  const cards = (body.accounts ?? []).slice(0, 50), categories = (body.categories ?? []).slice(0, 300);
  const numbered = (list: Named[]) => list.map((x, i) => `${i + 1} | ${String(x.name).slice(0, 80)}`).join('\n');
  const content = `Ниже список кэшбэков, которые человек выбрал в банках на месяц. Разбери его.

Карты (номер | название):
${numbered(cards)}

Категории расходов (номер | название):
${numbered(categories)}

Правила:
- одна запись на каждую пару «карта + категория кэшбэка»; карта может стоять заголовком над несколькими строками или повторяться в каждой строке;
- карта — номер из списка карт, название в тексте совпадает с ним, возможно с другим регистром или сокращено;
- label — название категории кэшбэка как в тексте, с большой буквы, без процента и названия карты;
- percent — процент числом;
- categories — номера категорий расходов, к которым относится этот кэшбэк, только действительно подходящие; для «Все покупки» и если подходящих нет — пустой список;
- строки, где не удалось понять карту или процент, выпиши в unknown как есть; ничего не придумывай.

Ответь ТОЛЬКО JSON без пояснений и без markdown, строго в таком виде:
{"cashbacks":[{"card":1,"label":"Супермаркеты","percent":5,"categories":[2,7]}],"unknown":["строка"]}

Список:
${String(body.cashback_list).slice(0, 4000)}`;
  const text = await complete([{ role: 'user', content }], 0.1);
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  let data;
  try { data = JSON.parse(cleaned.slice(start, end + 1)); } catch { throw new UserError('GigaChat вернул ответ в неожиданном виде, попробуйте ещё раз'); }
  const unknown = (Array.isArray(data.unknown) ? data.unknown : []).map((s: unknown) => String(s).slice(0, 200));
  const cashbacks = [];
  for (const c of Array.isArray(data.cashbacks) ? data.cashbacks : []) {
    const account = cards[Number(c.card) - 1];
    const label = String(c.label ?? '').trim().slice(0, 60);
    const percent = Number(String(c.percent ?? '').replace(',', '.').replace(/[^\d.]/g, ''));
    if (!account || !label || !(percent > 0 && percent <= 100)) {
      unknown.push(`${label || 'Без названия'} ${c.percent ?? ''}%`.trim());
      continue;
    }
    const category_ids = (Array.isArray(c.categories) ? c.categories : [])
      .map((n: unknown) => categories[Number(n) - 1]?.id).filter(Boolean);
    cashbacks.push({ account_id: account.id, label, percent, category_ids: [...new Set(category_ids)] });
  }
  return { cashbacks, unknown };
}

// Пользоваться распознаванием могут только участники семейного бюджета,
// а не любой, кто зарегистрировался в приложении.
async function requireMember(req: Request) {
  const url = Deno.env.get('SUPABASE_URL');
  const apikey = Deno.env.get('SUPABASE_ANON_KEY') ?? req.headers.get('apikey') ?? '';
  const res = await fetch(`${url}/rest/v1/rpc/my_household_id`, {
    method: 'POST',
    headers: { apikey, Authorization: req.headers.get('Authorization') ?? '', 'Content-Type': 'application/json' },
    body: '{}',
  });
  const household = res.ok ? await res.json() : null;
  if (!household) throw new UserError('Распознавание доступно только участникам семейного бюджета');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    await requireMember(req);
    const body = await req.json();
    if (body.check) {
      const models = await (await gigachat('/models')).json();
      return json({ ok: true, model: MODEL, models: (models.data ?? []).map((m: { id: string }) => m.id) });
    }
    if (Array.isArray(body.chat)) return json(await chat(body));
    if (Array.isArray(body.advise)) return json(await adviseLimits(body));
    if (typeof body.cashback_list === 'string') return json(await parseCashbacks(body));
    if (typeof body.text === 'string') return json(await dictation(body));
    if (typeof body.image !== 'string') return json({ error: 'Не передано изображение' }, 400);
    return json(await recognize(body));
  } catch (e) {
    const message = e instanceof UserError ? e.message : `Ошибка распознавания: ${(e as Error).message}`;
    return json({ error: message }, e instanceof UserError ? 400 : 500);
  }
});
