// Серверная функция recognize для «Семейного бюджета» (Supabase Edge Function).
// Все обращения приложения к GigaChat идут через неё, ключ GigaChat хранится только в секретах Supabase.
//
// Что умеет (смотрит на поля запроса):
//   { check: true }                         → проверка ключа: { ok, model, models }
//   { image, mime, today, categories, accounts } → операции со скриншота банка
//   { text, today, categories, accounts }   → операции из надиктованного текста
//   { chat, context, today }                → ответ помощника: { answer }
//   { advise, income, months, today }       → рекомендуемые лимиты: { limits }
//   { cashback_list, accounts, categories } → кешбэки из вставленного списка: { cashbacks, unknown }
//
// Секреты (Edge Functions → Secrets):
//   GIGACHAT_AUTH_KEY  — «Ключ авторизации» из личного кабинета GigaChat (Base64 от client_id:secret).
//                        Подойдут и старые имена: GIGACHAT_KEY, GIGACHAT_API_KEY, GIGACHAT_CREDENTIALS, GIGACHAT_AUTHORIZATION_KEY.
//   GIGACHAT_SCOPE     — необязательно, по умолчанию GIGACHAT_API_PERS (для ИП/юрлиц: GIGACHAT_API_B2B или GIGACHAT_API_CORP).
//   GIGACHAT_MODEL     — необязательно, модель для скриншотов, по умолчанию GigaChat-2-Max.
//   GIGACHAT_TEXT_MODEL — необязательно, модель для текста, по умолчанию та же.
//   GIGACHAT_CA_CERT   — необязательно, корневой сертификат Минцифры (PEM), если без него не устанавливается связь.

const AUTH_URL = 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth';
const API_URL = 'https://gigachat.devices.sberbank.ru/api/v1';
const CA_URL = 'https://gu-st.ru/content/lending/russian_trusted_root_ca_pem.crt';

const env = (name: string) => Deno.env.get(name)?.trim() || '';
const AUTH_KEY = ['GIGACHAT_AUTH_KEY', 'GIGACHAT_KEY', 'GIGACHAT_API_KEY', 'GIGACHAT_CREDENTIALS', 'GIGACHAT_AUTHORIZATION_KEY']
  .map(env).find(Boolean)?.replace(/^Basic\s+/i, '') ?? '';
const SCOPE = env('GIGACHAT_SCOPE') || 'GIGACHAT_API_PERS';
const MODEL = env('GIGACHAT_MODEL') || 'GigaChat-2-Max';
const TEXT_MODEL = env('GIGACHAT_TEXT_MODEL') || MODEL;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

class UserError extends Error {}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

// ---------- Связь с GigaChat ----------

// Серверы GigaChat подписаны сертификатом Минцифры, которого может не быть в списке доверенных.
// Сначала пробуем обычный fetch, при ошибке сертификата — с сертификатом Минцифры.
// deno-lint-ignore no-explicit-any
let client: any = null;
let needCa = false;

async function loadCa(): Promise<string> {
  const pem = env('GIGACHAT_CA_CERT');
  if (pem) return pem.replace(/\\n/g, '\n');
  const res = await fetch(CA_URL);
  if (!res.ok) throw new Error(`сертификат Минцифры не скачался (${res.status})`);
  return await res.text();
}

async function gfetch(url: string, init: RequestInit): Promise<Response> {
  if (!needCa) {
    try {
      return await fetch(url, init);
    } catch (e) {
      if (!/certificate|tls|ssl|UnknownIssuer/i.test(String(e))) throw e;
      needCa = true;
    }
  }
  if (!client) {
    try {
      // deno-lint-ignore no-explicit-any
      client = (Deno as any).createHttpClient({ caCerts: [await loadCa()] });
    } catch (e) {
      throw new UserError(`Не удалось установить защищённую связь с GigaChat: ${e instanceof Error ? e.message : e}. Добавьте сертификат Минцифры в секрет GIGACHAT_CA_CERT`);
    }
  }
  // deno-lint-ignore no-explicit-any
  return await fetch(url, { ...init, client } as any);
}

let token = { value: '', expires: 0 };

async function accessToken(): Promise<string> {
  if (token.value && token.expires - Date.now() > 60_000) return token.value;
  if (!AUTH_KEY) throw new UserError('Не задан ключ GigaChat: добавьте секрет GIGACHAT_AUTH_KEY в настройках Edge Functions в Supabase');
  const res = await gfetch(AUTH_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${AUTH_KEY}`,
      RqUID: crypto.randomUUID(),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({ scope: SCOPE }),
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401 || res.status === 400) {
      throw new UserError(`GigaChat не принял ключ (${res.status}). Проверьте секрет GIGACHAT_AUTH_KEY и GIGACHAT_SCOPE (сейчас ${SCOPE}). ${text.slice(0, 200)}`);
    }
    throw new UserError(`GigaChat не выдал токен: ${res.status} ${text.slice(0, 200)}`);
  }
  const data = await res.json();
  token = { value: data.access_token, expires: Number(data.expires_at) || Date.now() + 25 * 60_000 };
  return token.value;
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await gfetch(`${API_URL}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await accessToken()}`, Accept: 'application/json', ...(init.headers ?? {}) },
  });
  if (res.status === 401) token = { value: '', expires: 0 };
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 402) throw new UserError('В GigaChat закончились токены: пополните пакет в личном кабинете');
    if (res.status === 429) throw new UserError('GigaChat просит подождать: слишком много запросов. Попробуйте через минуту');
    throw new UserError(`GigaChat ответил ошибкой ${res.status}: ${text.slice(0, 300)}`);
  }
  return res;
}

type Msg = { role: 'system' | 'user' | 'assistant'; content: string; attachments?: string[] };

async function chat(messages: Msg[], model = TEXT_MODEL, temperature = 0.1): Promise<string> {
  const res = await api('/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature, max_tokens: 4096 }),
  });
  const data = await res.json();
  return data.choices?.[0]?.message?.content ?? '';
}

async function upload(base64: string, mime: string): Promise<string> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), `screenshot.${mime.split('/')[1] || 'jpg'}`);
  form.append('purpose', 'general');
  const res = await api('/files', { method: 'POST', body: form });
  return (await res.json()).id;
}

async function removeFile(id: string) {
  try { await api(`/files/${id}/delete`, { method: 'POST' }); } catch { /* не страшно */ }
}

// Модель отвечает JSON, иногда внутри ```json … ``` или с пояснениями вокруг.
function parseJson(text: string): any {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text;
  const start = fenced.search(/[[{]/);
  const end = Math.max(fenced.lastIndexOf('}'), fenced.lastIndexOf(']'));
  if (start < 0 || end < start) throw new UserError('GigaChat ответил не в том формате, попробуйте ещё раз');
  try {
    return JSON.parse(fenced.slice(start, end + 1));
  } catch {
    throw new UserError('GigaChat ответил не в том формате, попробуйте ещё раз');
  }
}

// ---------- Операции: скриншоты и диктовка ----------

type Category = { id: string; name: string; kind: string };
type Account = { id: string; name: string; type?: string; last4?: string | null };

const listCategories = (cats: Category[] = []) =>
  cats.map((c) => `${c.id} | ${c.kind === 'income' ? 'доход' : 'расход'} | ${c.name}`).join('\n') || '(нет)';
const listAccounts = (accs: Account[] = []) =>
  accs.map((a) => `${a.id} | ${a.name}${a.type ? ` | ${a.type}` : ''}${a.last4 ? ` | *${a.last4}` : ''}`).join('\n') || '(нет)';

const OPS_FORMAT = `Ответь только JSON без пояснений:
{"bank": "название банка или null", "operations": [
  {"date": "ГГГГ-ММ-ДД", "time": "ЧЧ:ММ или null", "amount": число без знака, "direction": "expense" или "income",
   "description": "магазин или краткое описание", "category_id": "id из списка категорий или null",
   "account_id": "id из списка счетов или null", "card": "последние 4 цифры карты, если видны, иначе null"}
]}
Правила:
- direction: покупка, оплата, списание, снятие — expense; зачисление, зарплата, возврат, кешбэк, входящий перевод — income.
- category_id выбирай только из категорий того же вида (расход/доход). Если не подходит ни одна, ставь null.
- account_id ставь, только если карта или счёт явно названы или совпадают последние цифры. Иначе null.
- Сумма — число в рублях, копейки через точку. Пропускай операции без суммы.`;

function cleanOps(raw: any, body: any) {
  const cats = new Map((body.categories ?? []).map((c: Category) => [c.id, c]));
  const accs = new Set((body.accounts ?? []).map((a: Account) => a.id));
  const list = Array.isArray(raw?.operations) ? raw.operations : Array.isArray(raw) ? raw : [];
  let rejected = 0;
  const operations = [];
  for (const op of list) {
    const amount = Math.abs(Number(String(op?.amount ?? '').replace(/\s/g, '').replace(',', '.')));
    if (!amount || !Number.isFinite(amount)) { rejected++; continue; }
    const direction = op.direction === 'income' ? 'income' : 'expense';
    const cat = cats.get(op.category_id) as Category | undefined;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(op.date ?? '') ? op.date : body.today;
    operations.push({
      date,
      time: /^\d{1,2}:\d{2}$/.test(op.time ?? '') ? op.time : null,
      amount: Math.round(amount * 100) / 100,
      direction,
      description: String(op.description ?? '').trim().slice(0, 200),
      category_id: cat && cat.kind === direction ? cat.id : null,
      account_id: accs.has(op.account_id) ? op.account_id : null,
      card: /^\d{4}$/.test(String(op.card ?? '')) ? String(op.card) : null,
    });
  }
  return { bank: typeof raw?.bank === 'string' && raw.bank.trim() ? raw.bank.trim() : null, operations, rejected };
}

async function recognizeImage(body: any) {
  const fileId = await upload(body.image, body.mime || 'image/jpeg');
  try {
    const answer = await chat([
      { role: 'system', content: `Ты разбираешь скриншоты истории операций из банковских приложений. Сегодня ${body.today}. Если на скриншоте написано «Сегодня» или «Вчера», переведи в дату. Если год не указан, бери ближайший прошедший.\n${OPS_FORMAT}` },
      {
        role: 'user',
        content: `Категории (id | вид | название):\n${listCategories(body.categories)}\n\nСчета (id | название | тип | последние цифры):\n${listAccounts(body.accounts)}\n\nНайди на скриншоте все операции.`,
        attachments: [fileId],
      },
    ], MODEL);
    return cleanOps(parseJson(answer), body);
  } finally {
    await removeFile(fileId);
  }
}

async function recognizeText(body: any) {
  const answer = await chat([
    { role: 'system', content: `Ты разбираешь надиктованные голосом траты и доходы семьи. Сегодня ${body.today}. «Вчера», «позавчера», дни недели переводи в дату. Если дата не названа, ставь сегодняшнюю. Текст распознан из речи, поэтому в нём бывают ошибки: «тинек» — Тинькофф (Т-Банк), «сбер» — Сбербанк, числа могут быть словами («триста девяносто два» = 392, «полторы тысячи» = 1500). bank всегда null.\n${OPS_FORMAT}` },
    {
      role: 'user',
      content: `Категории (id | вид | название):\n${listCategories(body.categories)}\n\nСчета (id | название | тип | последние цифры):\n${listAccounts(body.accounts)}\n\nТекст: «${String(body.text).slice(0, 2000)}»`,
    },
  ]);
  const result = cleanOps(parseJson(answer), body);
  return { ...result, bank: null };
}

// ---------- Помощник, лимиты, кешбэки ----------

async function ask(body: any) {
  const history = (Array.isArray(body.chat) ? body.chat : []).slice(-12)
    .filter((m: any) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, 4000) }));
  const answer = await chat([
    { role: 'system', content: `Ты помощник по семейному бюджету. Сегодня ${body.today}. Отвечай по-русски, коротко и по делу, опираясь только на данные ниже. Суммы в рублях. Если данных не хватает, так и скажи.\n\nДанные бюджета:\n${String(body.context ?? '').slice(0, 60000)}` },
    ...history,
  ], TEXT_MODEL, 0.3);
  return { answer: answer.trim() };
}

async function adviseLimits(body: any) {
  const rows = (body.advise ?? []).map((r: any) =>
    `${r.id} | ${r.name} | по месяцам: ${(r.months ?? []).map((v: number) => Math.round(v)).join(', ')} | в среднем: ${Math.round(r.average)}`).join('\n');
  const answer = await chat([
    { role: 'system', content: `Ты финансовый помощник семьи. Предложи разумные лимиты трат по категориям на период, опираясь на траты прошлых месяцев и доход. Лимит — целое число рублей, округлённое до сотен. Где траты нерегулярные, не завышай лимит по разовым всплескам. Причина — одна короткая фраза.\nОтветь только JSON: {"limits": [{"id": "id категории", "limit": число, "reason": "почему"}]}` },
    { role: 'user', content: `Начало периода: ${body.today}. Месяцы: ${(body.months ?? []).join(', ')}. Доход за период: ${Math.round(body.income ?? 0)}.\nКатегории (id | название | траты по месяцам | среднее):\n${rows}` },
  ]);
  const ids = new Set((body.advise ?? []).map((r: any) => r.id));
  const limits = (parseJson(answer)?.limits ?? [])
    .filter((l: any) => ids.has(l.id) && Number(l.limit) > 0)
    .map((l: any) => ({ id: l.id, limit: Math.round(Number(l.limit)), reason: String(l.reason ?? '').slice(0, 200) }));
  return { limits };
}

async function parseCashbacks(body: any) {
  const answer = await chat([
    { role: 'system', content: `Ты разбираешь список кешбэков по банковским картам на месяц. Список вставлен из заметок или банка: карта может быть названа строкой перед её кешбэками. Для каждой категории кешбэка найди карту из списка карт и подходящие категории расходов (может быть несколько или ни одной, если кешбэк на все покупки). Строки, которые не удалось отнести к карте, верни в unknown.\nОтветь только JSON: {"cashbacks": [{"account_id": "id карты", "label": "название категории кешбэка как в списке", "percent": число, "category_ids": ["id категории"]}], "unknown": ["строка"]}` },
    { role: 'user', content: `Карты (id | название):\n${(body.accounts ?? []).map((a: Account) => `${a.id} | ${a.name}`).join('\n')}\n\nКатегории расходов (id | вид | название):\n${listCategories(body.categories)}\n\nСписок:\n${String(body.cashback_list ?? '').slice(0, 8000)}` },
  ]);
  const raw = parseJson(answer);
  const accs = new Set((body.accounts ?? []).map((a: Account) => a.id));
  const cats = new Set((body.categories ?? []).map((c: Category) => c.id));
  const unknown: string[] = (Array.isArray(raw?.unknown) ? raw.unknown : []).map(String);
  const cashbacks = [];
  for (const c of Array.isArray(raw?.cashbacks) ? raw.cashbacks : []) {
    const percent = Number(String(c?.percent ?? '').replace(',', '.').replace('%', ''));
    const label = String(c?.label ?? '').trim();
    if (!label || !percent) continue;
    if (!accs.has(c.account_id)) { unknown.push(`${label} ${percent}%`); continue; }
    cashbacks.push({
      account_id: c.account_id, label, percent,
      category_ids: (Array.isArray(c.category_ids) ? c.category_ids : []).filter((id: string) => cats.has(id)),
    });
  }
  return { cashbacks, unknown };
}

async function check() {
  const res = await api('/models');
  const data = await res.json();
  const models = (data.data ?? []).map((m: any) => m.id);
  return { ok: true, model: MODEL, models };
}

// ---------- Вход ----------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Нужен POST-запрос' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'Запрос не в формате JSON' }, 400); }
  try {
    if (body.check) return json(await check());
    if (typeof body.image === 'string' && body.image) return json(await recognizeImage(body));
    if (typeof body.text === 'string') {
      if (!body.text.trim()) return json({ error: 'Пустой текст' }, 400);
      return json(await recognizeText(body));
    }
    if (Array.isArray(body.chat)) return json(await ask(body));
    if (Array.isArray(body.advise)) return json(await adviseLimits(body));
    if (typeof body.cashback_list === 'string') return json(await parseCashbacks(body));
    return json({ error: 'Не передано изображение' }, 400);
  } catch (e) {
    console.error(e);
    const message = e instanceof UserError ? e.message : `Ошибка распознавания: ${e instanceof Error ? e.message : String(e)}`;
    return json({ error: message }, e instanceof UserError ? 422 : 500);
  }
});
