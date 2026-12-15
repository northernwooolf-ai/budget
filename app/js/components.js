// Мелкие общие элементы интерфейса.
import { ref, watch, watchEffect, onMounted, onBeforeUnmount } from 'vue';
import Sortable from 'sortablejs';
import { state, shiftMonth } from './store.js?v=2612151440';
import { monthLabel } from './utils.js?v=2612151440';

const ICONS = {
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  camera: 'M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8',
  coin: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM10 17V7h3a3 3 0 0 1 0 6H8M8 15.5h5',
  chat: 'M21 12a8 8 0 0 1-8 8H4l2.5-3A8 8 0 1 1 21 12z',
  ring: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v5M21 12h-5',
  bars: 'M3 5h9M3 12h18M3 19h13',
  swap: 'M7 20V5M7 5L3 9M7 5l4 4M17 4v15M17 19l4-4M17 19l-4-4',
  wallet: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14.5h.01',
  chart: 'M3 3v18h18M7 16v-4M12 16V8M17 16v-7',
  settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  plus: 'M12 5v14M5 12h14',
  close: 'M18 6 6 18M6 6l12 12',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  home: 'M3 11l9-8 9 8M5 9.5V20h5v-6h4v6h5V9.5',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6',
  grip: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01',
  down: 'M6 9l6 6 6-6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 7.6-1.8',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  rotateBack: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  card: 'M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20M6 15h4',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
};

export const Icon = {
  props: { name: String, size: { type: Number, default: 20 } },
  computed: { d() { return ICONS[this.name]; } },
  template: `<svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="d"/></svg>`,
};

// v-long-press="fn" — нажатие с удержанием на телефоне, правая кнопка мыши на компьютере.
// Прокрутка пальцем удержанием не считается, а обычное нажатие работает как раньше.
const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE = 10;
export const vLongPress = {
  mounted(el, binding) {
    el._longPress = binding.value;
    let timer = null, start = null, fired = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    const fire = () => {
      cancel();
      if (fired) return;
      fired = true;
      navigator.vibrate?.(30);
      el._longPress();
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      fired = false;
      start = [e.clientX, e.clientY];
      cancel();
      timer = setTimeout(fire, LONG_PRESS_MS);
    });
    el.addEventListener('pointermove', (e) => {
      if (timer && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > MOVE_TOLERANCE) cancel();
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(type, cancel);
    // Телефон сам сообщает об удержании этим событием, его системное меню здесь не нужно.
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); fire(); });
    // Отпускание пальца после удержания не должно считаться ещё и обычным нажатием.
    el.addEventListener('click', (e) => {
      if (!fired) return;
      fired = false;
      e.stopImmediatePropagation();
      e.preventDefault();
    }, true);
  },
  updated(el, binding) { el._longPress = binding.value; },
};

// Длинный свайп влево: строка едет за пальцем, из-под неё появляется подсказка, а отпускание за порогом вызывает
// переданную функцию. Значение null — свайпа у строки нет. Удержание пальца на месте остаётся за vLongPress.
const SWIPE_START = 12;     // с какого сдвига жест считается свайпом
const SWIPE_RATIO = 0.45;   // какая доля ширины строки нужна, чтобы сработало
const SWIPE_MIN = 120;      // но не меньше стольких пикселей

export const vSwipeLeft = {
  mounted(el, binding) {
    el._swipeLeft = binding.value;
    el.classList.toggle('swipeable', !!binding.value);
    let start = null, active = false, armed = false, swiped = false;
    const reset = () => {
      start = null;
      active = false;
      armed = false;
      el.classList.remove('swipe-moving', 'swipe-armed');
      el.style.transform = '';
    };
    el.addEventListener('pointerdown', (e) => {
      swiped = false;
      if (e.button || !el._swipeLeft) return;
      start = { x: e.clientX, y: e.clientY, at: e.timeStamp };
    });
    el.addEventListener('pointermove', (e) => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!active) {
        if (Math.abs(dx) < SWIPE_START && Math.abs(dy) < SWIPE_START) return;
        // Другой жест: вертикальная прокрутка, движение вправо или палец уже долго стоял.
        if (dx > -SWIPE_START || Math.abs(dy) * 1.5 > Math.abs(dx) || e.timeStamp - start.at > LONG_PRESS_MS) return reset();
        active = true;
        el.classList.add('swipe-moving');
        el.setPointerCapture?.(e.pointerId);
      }
      const shift = Math.min(0, dx), reached = -shift >= Math.max(SWIPE_MIN, el.offsetWidth * SWIPE_RATIO);
      if (reached && !armed) navigator.vibrate?.(30);
      armed = reached;
      el.classList.toggle('swipe-armed', armed);
      el.style.transform = `translateX(${shift}px)`;
    });
    el.addEventListener('pointerup', () => {
      const run = armed && el._swipeLeft;
      swiped = active;
      reset();
      if (run) run();
    });
    el.addEventListener('pointercancel', reset);
    // Отпускание пальца после свайпа не должно считаться ещё и обычным нажатием.
    el.addEventListener('click', (e) => {
      if (!swiped) return;
      swiped = false;
      e.stopImmediatePropagation();
      e.preventDefault();
    }, true);
  },
  updated(el, binding) {
    el._swipeLeft = binding.value;
    el.classList.toggle('swipeable', !!binding.value);
  },
};

// Кнопка с подтверждением: первое нажатие спрашивает, второе выполняет.
// Через 3 секунды без второго нажатия возвращается в исходный вид.
export const ConfirmButton = {
  components: { Icon },
  props: { icon: { type: String, default: 'trash' }, label: String, confirmText: String },
  emits: ['confirm'],
  setup(props, { emit }) {
    const armed = ref(false);
    let timer;
    function click() {
      clearTimeout(timer);
      if (armed.value) {
        armed.value = false;
        emit('confirm');
      } else {
        armed.value = true;
        timer = setTimeout(() => { armed.value = false; }, 3000);
      }
    }
    onBeforeUnmount(() => clearTimeout(timer));
    return { armed, click };
  },
  template: `
    <button type="button" :class="['confirm-btn', { armed }]" :title="label"
      :aria-label="armed ? confirmText : label" @click.stop="click">
      <span v-if="armed">{{ confirmText }}</span><icon v-else :name="icon" :size="18"/>
    </button>`,
};

// Перетаскивание строк (.s-item) за значок-ручку.
//   v-sortable="(from, to, toEl) => …"
//   v-sortable="{ onMove, handle: '.group-handle', group: 'cats' }" — group позволяет
//   переносить строки между списками с одинаковым group; toEl — список, куда бросили.
// Порядок в данных меняет обработчик, а Vue перерисовывает список сам.
const sortableOptions = (value) => (typeof value === 'function' ? { onMove: value } : value);

// Общий замок перетаскивания: при запуске всё заперто, чтобы на телефоне не менять порядок
// случайно при прокрутке. Пока заперто, ручки для перетаскивания спрятаны.
export const dragLocked = ref(true);
watchEffect(() => document.documentElement.classList.toggle('drag-locked', dragLocked.value));

export const DragLockButton = {
  components: { Icon },
  setup: () => ({ dragLocked }),
  template: `
    <button type="button" :class="['icon-btn', 'lock-btn', { open: !dragLocked }]" :aria-pressed="!dragLocked"
      :title="dragLocked ? 'Разрешить менять порядок' : 'Запретить менять порядок'"
      :aria-label="dragLocked ? 'Разрешить менять порядок' : 'Запретить менять порядок'"
      @click="dragLocked = !dragLocked">
      <icon :name="dragLocked ? 'lock' : 'unlock'" :size="18"/>
    </button>`,
};

const applyDisabled = (el) => el._sortable.option('disabled',
  !!sortableOptions(el._sortableValue).disabled || dragLocked.value);

export const vSortable = {
  mounted(el, binding) {
    el._sortableValue = binding.value;
    const { handle = '.drag-handle', group } = sortableOptions(binding.value);
    let nextSibling = null;
    el._sortable = Sortable.create(el, {
      handle,
      group,
      draggable: '.s-item',
      animation: 150,
      forceFallback: true, // одинаково на телефоне и компьютере
      onStart(e) { nextSibling = e.item.nextSibling; },
      onEnd(e) {
        // Вернуть строку на прежнее место в DOM — иначе Vue запутается.
        e.from.insertBefore(e.item, nextSibling);
        if (e.from !== e.to || e.oldDraggableIndex !== e.newDraggableIndex) {
          sortableOptions(el._sortableValue).onMove(e.oldDraggableIndex, e.newDraggableIndex, e.to);
        }
      },
    });
    applyDisabled(el);
    el._stopLockWatch = watch(dragLocked, () => applyDisabled(el));
  },
  updated(el, binding) {
    el._sortableValue = binding.value;
    applyDisabled(el);
  },
  unmounted(el) { el._stopLockWatch(); el._sortable.destroy(); },
};

const openModals = [];

// panel — то же окно, но без затемнения: выезжает сбоку от другого окна (его слот aside).
export const Modal = {
  components: { Icon },
  props: { title: String, panel: Boolean, paired: Boolean },
  emits: ['close'],
  setup(props, { emit }) {
    // Окна могут открываться поверх друг друга — Esc закрывает только верхнее.
    const onKey = (e) => { if (e.key === 'Escape' && openModals.at(-1) === onKey) emit('close'); };
    // Пока открыто хотя бы одно окно, страница под ним не прокручивается.
    const lockPage = () => document.documentElement.classList.toggle('modal-open', openModals.length > 0);
    onMounted(() => { openModals.push(onKey); lockPage(); document.addEventListener('keydown', onKey); });
    onBeforeUnmount(() => {
      openModals.splice(openModals.indexOf(onKey), 1);
      lockPage();
      document.removeEventListener('keydown', onKey);
    });
  },
  template: `
    <div :class="panel ? 'panel-slot' : ['modal-backdrop', { paired }]" @mousedown.self="!panel && $emit('close')">
      <div :class="['modal', { 'side-panel': panel }]" :role="panel ? 'region' : 'dialog'" :aria-modal="panel ? null : 'true'" :aria-label="title">
        <header class="modal-head">
          <h2>{{ title }}</h2>
          <button class="icon-btn" @click="$emit('close')" aria-label="Закрыть"><icon name="close"/></button>
        </header>
        <div class="modal-body"><slot/></div>
        <footer v-if="$slots.footer" class="modal-foot"><slot name="footer"/></footer>
      </div>
      <slot name="aside"/>
    </div>`,
};

export const MonthSwitcher = {
  components: { Icon },
  setup: () => ({ state, shiftMonth, monthLabel }),
  template: `
    <div class="month-switch">
      <button class="icon-btn" @click="shiftMonth(-1)" aria-label="Предыдущий месяц"><icon name="left"/></button>
      <span class="month-label">{{ monthLabel(state.month) }}</span>
      <button class="icon-btn" @click="shiftMonth(1)" aria-label="Следующий месяц"><icon name="right"/></button>
    </div>`,
};

const EMOJI = ['🛒', '🥪', '🍫', '🍽️', '☕', '🧴', '🚕', '🚌', '⛽', '🚗', '🏠', '💡', '📱', '💊', '🏥', '👕', '👟', '🧸', '🎓',
  '📚', '🎬', '🎮', '🎁', '💇', '🐶', '✈️', '🏖️', '🏋️', '🔁', '🧾', '🛠️', '📦', '💼', '🧰', '💰',
  '💵', '💳', '🏦', '🐷', '📈', '🤝', '➕', '❤️'];

export const EmojiPicker = {
  props: { modelValue: String },
  emits: ['update:modelValue'],
  setup: () => ({ EMOJI }),
  template: `
    <div class="emoji-grid" role="radiogroup" aria-label="Значок">
      <button v-for="e in EMOJI" :key="e" type="button" role="radio" :aria-checked="modelValue === e"
        :class="['emoji-opt', { selected: modelValue === e }]" @click="$emit('update:modelValue', e)">{{ e }}</button>
    </div>`,
};
