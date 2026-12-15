// Кэшбэки: раз в месяц выбираете по картам («Супермаркеты 7%»), привязываете к своим категориям,
// а приложение подсказывает, какой картой что выгоднее покупать.
import { ref, computed, watch, nextTick } from 'vue';
import { api } from '../api.js?v=2612141930';
import { state, saveCashbackMonth, currentMonthIso, toast } from '../store.js?v=2612141930';
import { monthLabel, isoDate, addMonths, parseIso, parseAmount, bySort, localGet, localSet } from '../utils.js?v=2612141930';
import { categoryTree, groupLabel, categoryLabel } from '../categories.js?v=2612141930';
import { Icon, Modal } from '../components.js?v=2612141930';
import { toggleIn } from '../ui-state.js?v=2612141930';
import { CardChip, AccountSelect, cardLook } from '../cards.js?v=2612141930';
import { ACCOUNT_TYPES, typeOf } from '../account-types.js?v=2612141930';

// Карты, по которым бывает кэшбэк: наличные и вклады не нужны.
const cardAccounts = () => state.accounts
  .filter((a) => !a.archived && (a.type === 'debit' || a.type === 'credit')).sort(bySort);

const accountName = (id) => state.accounts.find((a) => a.id === id)?.name ?? '?';
const formatPercent = (p) => `${String(Number(p)).replace('.', ',')}%`;

// Лучшие кэшбэки этого месяца для категории (пустой список категорий — «на все покупки»).
export function cashbacksFor(categoryId) {
  const active = new Set(state.accounts.filter((a) => !a.archived).map((a) => a.id));
  return state.cashbacks
    .filter((c) => active.has(c.account_id) && (!c.category_ids?.length || c.category_ids.includes(categoryId)))
    .sort((a, b) => Number(b.percent) - Number(a.percent));
}

// Подсказка для окна операции: выгоднее другой картой или эта карта уже лучшая.
export function cashbackHint(categoryId, accountId) {
  const list = cashbacksFor(categoryId);
  if (!list.length) return null;
  const best = list[0];
  const here = list.find((c) => c.account_id === accountId);
  if (here && Number(here.percent) >= Number(best.percent)) return { kind: 'ok', percent: here.percent, label: here.label };
  return { kind: 'better', percent: best.percent, label: best.label, accountId: best.account_id, accountName: accountName(best.account_id) };
}

// Каждая категория кэшбэка («Супермаркеты») — одной строкой, рядом все карты с ней: выгоднейшая первой.
function groupByLabel(cashbacks) {
  const order = new Map(ACCOUNT_TYPES
    .flatMap((t) => state.accounts.filter((a) => typeOf(a).id === t.id).sort(bySort))
    .map((a, i) => [a.id, i]));
  const pos = (c) => order.get(c.account_id) ?? Infinity;
  const byPercent = (a, b) => Number(b.percent) - Number(a.percent) || pos(a) - pos(b);
  const map = new Map();
  for (const c of cashbacks) {
    const key = c.label.trim().toLowerCase();
    if (!map.has(key)) map.set(key, { key, label: c.label.trim(), items: [] });
    map.get(key).items.push(c);
  }
  const list = [...map.values()];
  list.forEach((g) => g.items.sort(byPercent));
  // Порядок строк — как у карт на главной (по лучшей карте строки), у одной карты — по проценту.
  return list.sort((a, b) => pos(a.items[0]) - pos(b.items[0]) || byPercent(a.items[0], b.items[0]));
}

const LABELS = ['Супермаркеты', 'Рестораны и кафе', 'Фастфуд', 'АЗС', 'Такси', 'Транспорт', 'Аптеки', 'Красота',
  'Одежда и обувь', 'Маркетплейсы', 'Дом и ремонт', 'Детские товары', 'Животные', 'Цветы', 'Кино', 'Развлечения',
  'Электроника', 'Путешествия', 'Все покупки'];

// Окно выбора категорий кэшбэка: галочки по одной, целым разделом или сразу все.
const CategoryChecklist = {
  components: { Modal, Icon },
  props: { tree: Object, modelValue: Array },
  emits: ['update:modelValue', 'close'],
  setup(props, { emit }) {
    const open = ref(new Set());
    const allIds = computed(() => [...props.tree.sections.flatMap((s) => s.items), ...props.tree.loose].map((c) => c.id));
    const picked = computed(() => new Set(props.modelValue));
    const countIn = (ids) => ids.filter((id) => picked.value.has(id)).length;
    // Состояние галочки для набора: 'all' | 'some' | 'none'.
    const stateOf = (ids) => { const n = countIn(ids); return n && n === ids.length ? 'all' : n ? 'some' : 'none'; };
    const sectionIds = (s) => s.items.map((c) => c.id);
    function setMany(ids, on) {
      const next = new Set(props.modelValue);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      emit('update:modelValue', [...next]);
    }
    const toggleOpen = (id) => { const s = new Set(open.value); toggleIn(s, id); open.value = s; };
    return { open, allIds, picked, stateOf, sectionIds, setMany, toggleOpen, countIn, groupLabel };
  },
  template: `
    <modal title="Категории кэшбэка" @close="$emit('close')">
      <div class="checklist">
        <label class="check-row strong">
          <input type="checkbox" :checked="stateOf(allIds) === 'all'" :indeterminate="stateOf(allIds) === 'some'"
            @change="setMany(allIds, $event.target.checked)">
          <span>Все категории</span>
        </label>
        <div v-for="s in tree.sections" :key="s.group.id" class="check-section">
          <div class="check-row check-head">
            <input type="checkbox" :aria-label="'Весь раздел ' + s.group.name" :disabled="!s.items.length"
              :checked="s.items.length && stateOf(sectionIds(s)) === 'all'" :indeterminate="stateOf(sectionIds(s)) === 'some'"
              @change="setMany(sectionIds(s), $event.target.checked)">
            <button type="button" class="check-toggle" :aria-expanded="open.has(s.group.id)" @click="toggleOpen(s.group.id)">
              <span>{{ groupLabel(tree, s.group) }}</span>
              <span class="hint">{{ countIn(sectionIds(s)) }}/{{ s.items.length }}</span>
              <icon name="down" :class="['chev', { closed: !open.has(s.group.id) }]" :size="18"/>
            </button>
          </div>
          <div v-show="open.has(s.group.id)" class="check-items">
            <label v-for="c in s.items" :key="c.id" class="check-row">
              <input type="checkbox" :checked="picked.has(c.id)" @change="setMany([c.id], $event.target.checked)">
              <span>{{ tree.nums[c.id] }} {{ c.icon }} {{ c.name }}</span>
            </label>
          </div>
        </div>
        <label v-for="c in tree.loose" :key="c.id" class="check-row">
          <input type="checkbox" :checked="picked.has(c.id)" @change="setMany([c.id], $event.target.checked)">
          <span>{{ c.icon }} {{ c.name }}</span>
        </label>
      </div>
      <template #footer>
        <span class="spacer"></span>
        <button type="button" class="btn primary" @click="$emit('close')">Готово</button>
      </template>
    </modal>`,
};

// Одна строка кэшбэка: название в банке, процент, привязанные категории.
const CashbackRow = {
  components: { Icon },
  props: { row: Object, chips: Array },
  emits: ['remove', 'pick', 'unpick'],
  template: `
    <div class="cb-row">
      <div class="cb-row-top">
        <input v-model="row.label" :data-cb-key="row._key" list="cb-labels" placeholder="Категория в банке" aria-label="Категория в банке">
        <input v-model="row.percent" inputmode="decimal" class="cb-percent" placeholder="0" aria-label="Процент"><span>%</span>
        <button type="button" class="icon-btn" aria-label="Удалить кэшбэк" @click="$emit('remove')"><icon name="trash" :size="18"/></button>
      </div>
      <div class="cb-cats">
        <span v-for="ch in chips" :key="ch.key" class="chip small">
          {{ ch.text }}
          <button type="button" class="chip-x" aria-label="Убрать" @click="$emit('unpick', ch.ids)">×</button>
        </span>
        <span v-if="!row.category_ids.length" class="hint">на все покупки</span>
        <button type="button" class="btn small" @click="$emit('pick')">+ категории</button>
      </div>
    </div>`,
};

const CashbackEditor = {
  components: { Modal, Icon, CardChip, AccountSelect, CategoryChecklist, CashbackRow },
  props: { initialMonth: String }, // 'ГГГГ-ММ-01'; по умолчанию текущий месяц
  emits: ['close'],
  setup(props, { emit }) {
    const month = ref(parseIso(props.initialMonth ?? currentMonthIso()));
    const rows = ref([]);
    const removed = ref([]);
    const loading = ref(true);
    const busy = ref(false);
    const error = ref('');
    const badKey = ref(null); // строка, которую надо дозаполнить
    const cards = computed(cardAccounts);
    const tree = computed(() => categoryTree('expense'));
    // Выбранная карта: «Добавить» добавляет на неё ещё одну пустую строку кэшбэка.
    const cardId = ref(cards.value[0]?.id ?? null);
    let nextKey = 0;
    const withKey = (r) => ({ ...r, _key: `k${nextKey++}` });

    async function load() {
      loading.value = true;
      removed.value = [];
      try {
        rows.value = (await api.listCashbacks(isoDate(month.value))).map((c) => withKey({ ...c, percent: String(c.percent).replace('.', ',') }));
      } catch (e) { toast(e.message, 'error'); rows.value = []; }
      loading.value = false;
    }
    watch(month, load, { immediate: true });

    async function copyPrevious() {
      const prev = await api.listCashbacks(isoDate(addMonths(month.value, -1)));
      if (!prev.length) return toast('В прошлом месяце кэшбэков нет', 'error');
      rows.value = prev.map(({ account_id, label, percent, category_ids }) => withKey({
        account_id, label, percent: String(percent).replace('.', ','), category_ids: [...category_ids],
      }));
    }

    // Список кэшбэков текстом: GigaChat раскладывает его по картам, а строки встают в блоки своих карт.
    // В базу они попадут после «Сохранить кэшбэк», до этого их можно поправить.
    const pasting = ref(false);
    const pasteText = ref('');
    const parsing = ref(false);
    const pasteResult = ref(null); // { added, updated, unknown }
    const pastePlaceholder = computed(() => [
      `${cards.value[0]?.name ?? 'Название карты'}: Супермаркеты 5%, АЗС 3%`,
      cards.value[1]?.name ?? 'Другая карта', 'Рестораны 7%', 'Все покупки 1,5%',
    ].join('\n'));
    watch(month, () => { pasteResult.value = null; });

    // Как этот кэшбэк уже привязывали к категориям в прошлые месяцы: такая привязка надёжнее догадки.
    async function knownBindings() {
      const known = new Map();
      try {
        for (const c of await api.listCashbackHistory()) { // сначала новые
          const key = c.label.trim().toLowerCase();
          if (c.category_ids?.length && !known.has(key)) known.set(key, c.category_ids);
        }
      } catch { /* обойдёмся предложением GigaChat */ }
      return known;
    }

    async function parseList() {
      if (!pasteText.value.trim()) return toast('Вставьте список кэшбэков', 'error');
      parsing.value = true;
      try {
        const categories = [...tree.value.sections.flatMap((s) => s.items.map((c) => ({ id: c.id, name: `${s.group.name} / ${c.name}` }))),
          ...tree.value.loose.map((c) => ({ id: c.id, name: c.name }))];
        const [{ cashbacks, unknown }, known] = await Promise.all([
          api.parseCashbacks({ cashback_list: pasteText.value, accounts: cards.value.map((a) => ({ id: a.id, name: a.name })), categories }),
          knownBindings(),
        ]);
        if (!cashbacks.length) {
          pasteResult.value = { added: 0, updated: 0, unknown };
          return toast('Не удалось разобрать список', 'error');
        }
        let added = 0, updated = 0;
        for (const c of cashbacks) {
          const key = c.label.toLowerCase();
          const percent = String(c.percent).replace('.', ',');
          const category_ids = known.get(key) ?? c.category_ids;
          const same = rows.value.find((r) => r.account_id === c.account_id && r.label.trim().toLowerCase() === key);
          if (same) {
            same.percent = percent;
            if (!same.category_ids.length) same.category_ids = [...category_ids];
            updated++;
          } else {
            rows.value.push(withKey({ account_id: c.account_id, label: c.label, percent, category_ids: [...category_ids] }));
            added++;
          }
        }
        pasteResult.value = { added, updated, unknown };
        pasting.value = false;
        pasteText.value = '';
      } catch (e) {
        toast(e.message, 'error');
      } finally { parsing.value = false; }
    }

    // Новая строка появляется над кнопкой «Добавить кэшбэк», у выбранной карты;
    // в общий список по картам она уходит после сохранения.
    async function addRow() {
      error.value = '';
      if (!cardId.value) return (error.value = 'Выберите карту');
      const row = withKey({ account_id: cardId.value, label: '', percent: '', category_ids: [], _new: true });
      rows.value.push(row);
      await nextTick();
      const input = document.querySelector(`[data-cb-key="${row._key}"]`);
      input?.focus();
      input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    function removeRow(r) {
      if (r.id) removed.value.push(r.id);
      rows.value = rows.value.filter((x) => x !== r);
    }

    const catName = (id) => {
      const c = state.categories.find((x) => x.id === id);
      return c ? `${c.icon} ${categoryLabel(tree.value, c)}` : '?';
    };
    // Выбранные категории для показа: целиком выбранный раздел (или всё сразу) — одним значком.
    function chipsOf(r) {
      const picked = new Set(r.category_ids);
      const has = (ids) => ids.length && ids.every((id) => picked.has(id));
      const all = [...tree.value.sections.flatMap((s) => s.items), ...tree.value.loose].map((c) => c.id);
      if (has(all)) return [{ key: 'all', text: '✅ Все категории', ids: r.category_ids }];
      const chips = [];
      const covered = new Set();
      for (const s of tree.value.sections) {
        const ids = s.items.map((c) => c.id);
        if (!has(ids)) continue;
        chips.push({ key: s.group.id, text: `📂 ${groupLabel(tree.value, s.group)}`, ids });
        ids.forEach((id) => covered.add(id));
      }
      for (const id of r.category_ids) if (!covered.has(id)) chips.push({ key: id, text: catName(id), ids: [id] });
      return chips;
    }
    const unpick = (r, ids) => { r.category_ids = r.category_ids.filter((x) => !ids.includes(x)); };
    const pickingFor = ref(null);
    const cardGroups = computed(() => ACCOUNT_TYPES
      .map((g) => ({ label: g.label, items: cards.value.filter((a) => typeOf(a).id === g.id) }))
      .filter((g) => g.items.length));

    const isDraft = (r) => r._new && r.account_id === cardId.value;
    const drafts = computed(() => rows.value.filter(isDraft));
    const currentCard = computed(() => state.accounts.find((a) => a.id === cardId.value));

    // Группы по картам в порядке карт; счета не из списка карт (например, ушедшие в архив) тоже показываем,
    // чтобы такие кэшбэки можно было увидеть и удалить.
    const byCard = computed(() => {
      const ids = [...new Set([...cards.value.map((a) => a.id), ...rows.value.map((r) => r.account_id)])];
      return ids.map((id) => ({
        account: state.accounts.find((a) => a.id === id) ?? { id, name: 'Удалённый счёт', icon: '❔' },
        rows: rows.value.filter((r) => r.account_id === id && !isDraft(r)),
      })).filter((g) => g.rows.length);
    });

    async function save() {
      error.value = '';
      badKey.value = null;
      // Показать, что не так: окно длинное, поэтому сообщение всплывает, а строка подсвечивается и видна на экране.
      const complain = (r, text) => {
        error.value = text;
        badKey.value = r._key;
        toast(text, 'error');
        nextTick(() => document.querySelector(`[data-cb-key="${r._key}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      };
      // Совсем пустые новые строки (добавили и не заполнили) просто пропускаем.
      const filled = rows.value.filter((r) => r.id || r.label.trim() || String(r.percent).trim());
      const out = [];
      for (const r of filled) {
        const percent = parseAmount(r.percent);
        if (!r.label.trim()) return complain(r, `«${accountName(r.account_id)}»: напишите категорию кэшбэка, как в банке`);
        if (!(percent > 0 && percent <= 100)) return complain(r, `«${r.label}»: укажите процент от 0 до 100`);
        out.push({ id: r.id, month: isoDate(month.value), account_id: r.account_id, label: r.label.trim(), percent, category_ids: [...r.category_ids] });
      }
      busy.value = true;
      try {
        await saveCashbackMonth(out, removed.value);
        // Окно остаётся открытым: новые строки уходят в список по картам.
        rows.value = filled.map((r, i) => ({ ...r, id: out[i].id, label: out[i].label, _new: false }));
        removed.value = [];
      } catch {
        // Часть уже сохранилась: запоминаем полученные номера, чтобы не создать их повторно.
        out.forEach((o, i) => { if (o.id) filled[i].id = o.id; });
      } finally { busy.value = false; }
    }

    return {
      month, rows, loading, busy, error, badKey, cards, tree, cardId, byCard, drafts, currentCard, LABELS,
      shift: (n) => { month.value = addMonths(month.value, n); },
      state, pasting, pasteText, parsing, pasteResult, pastePlaceholder, parseList,
      copyPrevious, addRow, removeRow, chipsOf, unpick, pickingFor, cardGroups, save, monthLabel, groupLabel, categoryLabel,
    };
  },
  template: `
    <modal title="Кэшбэки" class="wide" @close="$emit('close')">
      <div class="stack">
        <div class="month-switch center-row">
          <button class="icon-btn" aria-label="Предыдущий месяц" @click="shift(-1)"><icon name="left"/></button>
          <span class="month-label">{{ monthLabel(month) }}</span>
          <button class="icon-btn" aria-label="Следующий месяц" @click="shift(1)"><icon name="right"/></button>
        </div>
        <p class="hint">Впишите категории кэшбэка, которые выбрали в банках, и привяжите их к своим категориям —
          тогда при вводе траты приложение подскажет, какой картой выгоднее. Без привязки кэшбэк считается «на все покупки».</p>

        <button v-if="!pasting" type="button" class="btn" :disabled="!!state.offline" @click="pasting = true; pasteResult = null">Вставить списком через GigaChat</button>
        <div v-else class="cb-new stack">
          <label class="field"><span>Список кэшбэков на {{ monthLabel(month) }}</span>
            <textarea v-model="pasteText" rows="6" maxlength="4000" :disabled="parsing"
              :placeholder="pastePlaceholder"></textarea>
            <small class="hint">Названия карт пишите как в приложении. Порядок и оформление любые.</small>
          </label>
          <div class="btn-row">
            <button type="button" class="btn ghost" :disabled="parsing" @click="pasting = false">Отмена</button>
            <button type="button" class="btn primary" :disabled="parsing" @click="parseList">{{ parsing ? 'GigaChat разбирает…' : 'Разобрать' }}</button>
          </div>
        </div>
        <div v-if="pasteResult" class="cb-hint" role="status">
          <span v-if="pasteResult.added || pasteResult.updated">
            Добавлено: {{ pasteResult.added }}, обновлено: {{ pasteResult.updated }}. Проверьте строки и категории, затем нажмите «Сохранить кэшбэк».
          </span>
        </div>
        <div v-if="pasteResult?.unknown.length" class="warn-box" role="alert">
          <b>Не удалось разобрать, добавьте вручную:</b>
          <span v-for="(u, i) in pasteResult.unknown" :key="i">{{ u }}</span>
        </div>

        <!-- Карта, под ней новые (ещё не сохранённые) строки, под ними кнопка — она съезжает вниз с каждой строкой. -->
        <div class="cb-new stack">
          <account-select v-model="cardId" :groups="cardGroups" label="Карта"/>
          <cashback-row v-for="r in drafts" :key="r._key" :row="r" :chips="chipsOf(r)" :class="{ invalid: badKey === r._key }"
            @remove="removeRow(r)" @pick="pickingFor = r" @unpick="(ids) => unpick(r, ids)"/>
          <button type="button" class="btn" @click="addRow"><icon name="plus"/> Добавить кэшбэк{{ currentCard ? ' на «' + currentCard.name + '»' : '' }}</button>
          <datalist id="cb-labels"><option v-for="l in LABELS" :key="l" :value="l"></option></datalist>
        </div>

        <p v-if="loading" class="empty">Загрузка…</p>
        <div v-else-if="!byCard.length && !drafts.length" class="empty">
          <p>На этот месяц кэшбэки не выбраны.</p>
          <button class="btn" @click="copyPrevious">Скопировать с прошлого месяца</button>
        </div>

        <div v-for="g in byCard" :key="g.account.id" class="cb-card">
          <div class="field-label cb-card-head"><card-chip :account="g.account" size="sm"/> {{ g.account.name }}</div>
          <cashback-row v-for="r in g.rows" :key="r._key" :row="r" :chips="chipsOf(r)" :class="{ invalid: badKey === r._key }"
            @remove="removeRow(r)" @pick="pickingFor = r" @unpick="(ids) => unpick(r, ids)"/>
        </div>
        <category-checklist v-if="pickingFor" :tree="tree" v-model="pickingFor.category_ids" @close="pickingFor = null"/>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      </div>
      <template #footer>
        <span class="spacer"></span>
        <button type="button" class="btn ghost" @click="$emit('close')">Закрыть</button>
        <button type="button" class="btn primary" :disabled="busy || loading" @click="save">Сохранить кэшбэк</button>
      </template>
    </modal>`,
};

// Отчёт: какие кэшбэки были в прошлые месяцы. Загружается при первом раскрытии.
const HISTORY_PAGE = 6; // сколько месяцев показывать, пока не попросят ещё

export const CashbackHistory = {
  components: { Icon, CardChip },
  setup() {
    const open = ref(false);
    const rows = ref(null);
    const error = ref('');
    const cardFilter = ref('');
    const query = ref('');
    const shown = ref(HISTORY_PAGE);

    async function load() {
      try {
        rows.value = await api.listCashbackHistory();
        error.value = '';
      } catch (e) {
        error.value = state.offline ? 'История кэшбэков появится, когда будет связь' : e.message;
      }
    }
    function toggle() {
      open.value = !open.value;
      if (open.value && !rows.value) load();
    }
    // Изменения в кэшбэках сразу попадают в открытую историю.
    watch(() => state.cashbacks, () => { if (open.value) load(); });

    const accountOf = (id) => state.accounts.find((a) => a.id === id);
    // Счета в фильтре: только те, по которым кэшбэки были, включая ушедшие в архив.
    const cards = computed(() => [...new Set((rows.value ?? []).map((c) => c.account_id))]
      .map(accountOf).filter(Boolean).sort(bySort));
    const months = computed(() => {
      const q = query.value.trim().toLowerCase();
      const map = new Map();
      for (const c of rows.value ?? []) {
        if (!accountOf(c.account_id)) continue;
        if (cardFilter.value && c.account_id !== cardFilter.value) continue;
        if (q && !c.label.toLowerCase().includes(q)) continue;
        if (!map.has(c.month)) map.set(c.month, []);
        map.get(c.month).push(c);
      }
      return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
        .map(([month, list]) => ({ month, title: monthLabel(parseIso(month)), groups: groupByLabel(list) }));
    });
    return { open, rows, error, cardFilter, query, shown, months, cards, toggle, accountOf, accountName, formatPercent, HISTORY_PAGE };
  },
  template: `
    <div class="card pad cb-history">
      <button type="button" class="group-head" :aria-expanded="open" @click="toggle">
        <icon name="down" :class="['chev', { closed: !open }]" :size="18"/>
        <h2>История кэшбэков</h2>
      </button>
      <template v-if="open">
        <p v-if="error" class="form-error">{{ error }}</p>
        <p v-else-if="!rows" class="hint">Загрузка…</p>
        <p v-else-if="!rows.length" class="empty">Кэшбэков пока нет. Они появятся здесь, когда вы выберете их на главной.</p>
        <template v-else>
          <div class="trend-controls cb-history-filters">
            <select v-model="cardFilter" aria-label="Карта">
              <option value="">Все карты</option>
              <option v-for="a in cards" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select>
            <input v-model="query" type="search" placeholder="Поиск: супермаркеты" aria-label="Поиск по категории кэшбэка">
          </div>
          <p v-if="!months.length" class="hint">Ничего не найдено.</p>
          <div v-for="m in months.slice(0, shown)" :key="m.month" class="cb-history-month">
            <div class="section-title">{{ m.title }}</div>
            <ul class="cb-best">
              <li v-for="g in m.groups" :key="g.key" class="cb-line">
                <span class="cb-label">{{ g.label }}</span>
                <span class="cb-cards">
                  <span v-for="c in g.items" :key="c.id" class="cb-card-btn" role="img"
                    :aria-label="accountName(c.account_id) + ', кэшбэк ' + formatPercent(c.percent)" :title="accountName(c.account_id)">
                    <card-chip :account="accountOf(c.account_id)" size="cb" :percent="formatPercent(c.percent)"/>
                  </span>
                </span>
              </li>
            </ul>
          </div>
          <button v-if="months.length > shown" type="button" class="btn small" @click="shown += HISTORY_PAGE">Показать ещё</button>
        </template>
      </template>
    </div>`,
};

// Окно «Оплатить»: какой картой платить. Открыть Mir Pay из веб-приложения нельзя:
// браузер запускает только приложения с открытыми ссылками, а у Mir Pay их нет.
const PaySheet = {
  components: { Modal, CardChip },
  props: { cashback: Object },
  emits: ['close'],
  setup(props) {
    const account = computed(() => state.accounts.find((a) => a.id === props.cashback.account_id));
    return { account, formatPercent };
  },
  template: `
    <modal :title="cashback.label + ' — ' + formatPercent(cashback.percent)" @close="$emit('close')">
      <div class="pay-sheet">
        <card-chip v-if="account" :account="account" size="xl"/>
        <b class="pay-card-name">{{ account?.name ?? 'Удалённый счёт' }}<template v-if="account?.card_last4"> •• {{ account.card_last4 }}</template></b>
        <p class="hint">Платите этой картой: откройте Mir Pay, пролистайте до неё и приложите телефон к терминалу.</p>
      </div>
    </modal>`,
};

// Плитка карты для вида «по картам»: сама карта в цветах банка, на ней — её кэшбэки.
const CashbackTile = {
  props: { account: Object, items: Array },
  emits: ['pay'],
  setup(props) {
    const look = computed(() => cardLook(props.account));
    const bg = computed(() => (look.value.image
      ? { backgroundImage: `url(${look.value.image})`, color: look.value.light ? '#111' : '#fff' }
      : { background: look.value.bg, color: look.value.fg }));
    return { look, bg, formatPercent };
  },
  template: `
    <div :class="['cb-tile', look.light ? 'on-light' : 'on-dark']" :style="bg">
      <div class="cb-tile-head">
        <span v-if="look.badge" class="cb-tile-badge" :style="{ background: look.badge }">{{ look.brand }}</span>
        <span v-else-if="look.brand" class="cb-tile-brand">{{ look.brand }}</span>
        <span class="cb-tile-name">{{ account.name }}</span>
      </div>
      <ul class="cb-tile-list">
        <li v-for="c in items" :key="c.id">
          <button type="button" class="cb-tile-line" :aria-label="c.label + ', кэшбэк ' + formatPercent(c.percent)" @click="$emit('pay', c)">
            <b>{{ formatPercent(c.percent) }}</b><span>{{ c.label }}</span>
          </button>
        </li>
      </ul>
      <div class="cb-tile-foot">
        <span v-if="account.card_last4">•• {{ account.card_last4 }}</span>
        <span class="spacer"></span>
        <span class="cb-tile-mir">МИР</span>
      </div>
    </div>`,
};

const IN_MONTH = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
const VIEW_KEY = 'cashback-view';

// Карточка на главной: какой картой что покупать в выбранном месяце (по умолчанию — в текущем).
// Два вида: по категориям (строка категории, рядом карты) и по картам (плитки карт с их кэшбэками).
export const CashbackCard = {
  components: { Icon, CashbackEditor, PaySheet, CardChip, CashbackTile },
  props: { month: Date },
  setup(props) {
    const editing = ref(false);
    const paying = ref(null);
    const view = ref(localGet(VIEW_KEY) === 'cards' ? 'cards' : 'labels');
    watch(view, (v) => localSet(VIEW_KEY, v));

    // Кэшбэки текущего месяца уже загружены вместе с бюджетом, другие месяцы подгружаем.
    const monthIso = computed(() => (props.month ? isoDate(props.month) : currentMonthIso()));
    const isCurrent = computed(() => monthIso.value === currentMonthIso());
    const other = ref(null); // кэшбэки другого месяца; null — загружаются
    let request = 0, loadedIso = null;
    async function loadOther() {
      if (isCurrent.value) return;
      const req = ++request;
      if (loadedIso !== monthIso.value) other.value = null; // при перечитывании того же месяца старое не прячем
      loadedIso = monthIso.value;
      try {
        const rows = await api.listCashbacks(monthIso.value);
        if (req === request) other.value = rows;
      } catch {
        if (req === request) other.value = [];
      }
    }
    // state.cashbacks меняется и после сохранения в окне кэшбэков — тогда перечитываем и другой месяц.
    watch([monthIso, () => state.cashbacks], loadOther, { immediate: true });
    const source = computed(() => (isCurrent.value ? state.cashbacks : other.value ?? []));
    const loading = computed(() => !isCurrent.value && other.value === null);

    const accountOf = (id) => state.accounts.find((a) => a.id === id);
    const visible = computed(() => source.value.filter((c) => {
      const account = accountOf(c.account_id);
      return account && !account.archived;
    }));
    // На главной строки идут по алфавиту, чтобы нужную категорию было легко найти глазами.
    const groups = computed(() => groupByLabel(visible.value)
      .sort((a, b) => a.label.localeCompare(b.label, 'ru', { sensitivity: 'base', numeric: true })));
    // По картам: в порядке карт на главной, на карте — от большего процента к меньшему.
    const tiles = computed(() => {
      const order = ACCOUNT_TYPES.flatMap((t) => state.accounts.filter((a) => typeOf(a).id === t.id).sort(bySort));
      return order.map((account) => ({
        account,
        items: visible.value.filter((c) => c.account_id === account.id)
          .sort((a, b) => Number(b.percent) - Number(a.percent) || a.label.localeCompare(b.label, 'ru')),
      })).filter((t) => t.items.length);
    });
    const inMonth = computed(() => {
      const d = parseIso(monthIso.value);
      return IN_MONTH[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : '');
    });
    return { editing, paying, view, groups, tiles, loading, isCurrent, monthIso, accountName, accountOf, formatPercent, inMonth };
  },
  template: `
    <div class="card pad cashback-card">
      <div class="card-head nowrap-head">
        <h2>💳 Кэшбэк в {{ inMonth }}</h2>
        <button class="btn small" @click="editing = true">{{ groups.length ? 'Изменить' : 'Выбрать' }}</button>
      </div>
      <p v-if="loading" class="hint">Загрузка…</p>
      <p v-else-if="!groups.length" class="hint">{{ isCurrent
        ? 'Отметьте, какие кэшбэки вы выбрали в банках в этом месяце, — здесь будет видно, какой картой что выгоднее покупать.'
        : 'В этом месяце кэшбэки не отмечены.' }}</p>
      <template v-else>
        <div class="segmented mini cb-view" role="tablist" aria-label="Как показать кэшбэки">
          <button type="button" role="tab" :aria-selected="view === 'labels'" :class="{ active: view === 'labels' }" @click="view = 'labels'">По категориям</button>
          <button type="button" role="tab" :aria-selected="view === 'cards'" :class="{ active: view === 'cards' }" @click="view = 'cards'">По картам</button>
        </div>
        <ul v-if="view === 'labels'" class="cb-best">
          <li v-for="g in groups" :key="g.key" class="cb-line">
            <span class="cb-label">{{ g.label }}</span>
            <span class="cb-cards">
              <button v-for="c in g.items" :key="c.id" type="button" class="cb-card-btn"
                :aria-label="accountName(c.account_id) + ', кэшбэк ' + formatPercent(c.percent)" :title="accountName(c.account_id)" @click="paying = c">
                <card-chip :account="accountOf(c.account_id)" size="cb" :percent="formatPercent(c.percent)"/>
              </button>
            </span>
          </li>
        </ul>
        <div v-else class="cb-carousel" aria-label="Кэшбэки по картам">
          <cashback-tile v-for="t in tiles" :key="t.account.id" :account="t.account" :items="t.items" @pay="paying = $event"/>
        </div>
      </template>
      <cashback-editor v-if="editing" :initial-month="monthIso" @close="editing = false"/>
      <pay-sheet v-if="paying" :cashback="paying" @close="paying = null"/>
    </div>`,
};
