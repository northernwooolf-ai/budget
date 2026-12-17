// Долги в бюджете месяца.
// Возврат долга — не расход (это перевод на долговой счёт), но деньги на него нужно заложить в месяц.
// Поэтому у долгового счёта можно задать «Платёж в месяц» и «Платить до» (число месяца),
// а внесённое считается само по переводам на этот счёт за выбранный месяц.
import { state } from './store.js?v=2612151930';
import { isoDate, today, bySort } from './utils.js?v=2612151930';
import { typeOf, creditState } from './account-types.js?v=2612151930';

// Долговые счета: кредитки, кредиты и займы, расчёты с людьми. Остальные — наши деньги.
const DEBT_TYPES = new Set(['credit', 'borrowed', 'lent']);
export const isDebtType = (typeId) => DEBT_TYPES.has(typeId);
const isDebt = (account) => !!account && isDebtType(typeOf(account).id);
// Обязательные платежи — только кредиты, займы и люди. Покупки с кредитки уже учтены как расходы,
// поэтому её погашение платежом не считается, иначе одни и те же деньги посчитаются дважды.
const hasPayment = (a) => !a.archived && isDebt(a) && typeOf(a).id !== 'credit' && Number(a.monthly_payment) > 0;

const SOON_DAYS = 5; // за сколько дней до срока платёж подсвечивается

const balanceOf = (a) => state.balances[a.id] ?? Number(a.initial_balance);

// Сколько мы ещё должны по счёту сейчас.
function debtLeft(a) {
  const b = balanceOf(a);
  return typeOf(a).id === 'credit' ? creditState(a, b).debt : Math.max(-b, 0);
}

// Платежи выбранного месяца по счетам, где задан «Платёж в месяц».
// status: done — внесено полностью, closed — долг уже погашен, late — срок прошёл,
// soon — срок через несколько дней, wait — время ещё есть.
export function debtPayments(transactions = state.transactions, month = state.month) {
  const monthIso = isoDate(month), nowIso = today();
  const current = nowIso.slice(0, 7) === monthIso.slice(0, 7);
  const past = monthIso.slice(0, 7) < nowIso.slice(0, 7);
  const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return state.accounts
    .filter(hasPayment)
    .sort(bySort)
    .map((a) => {
      const planned = Number(a.monthly_payment);
      const paid = transactions
        .filter((t) => t.kind === 'transfer' && t.to_account_id === a.id)
        .reduce((s, t) => s + Number(t.amount), 0);
      const day = a.payment_day ? Math.min(Number(a.payment_day), lastDay) : null;
      let status;
      if (paid >= planned) status = 'done';
      else if (debtLeft(a) === 0) status = 'closed';
      else if (past) status = 'late';
      else if (!current || !day) status = 'wait';
      else {
        const daysLeft = day - Number(nowIso.slice(8, 10));
        status = daysLeft < 0 ? 'late' : daysLeft <= SOON_DAYS ? 'soon' : 'wait';
      }
      return { account: a, planned, paid, left: Math.max(planned - paid, 0), day, status };
    });
}

// Сумма плановых платежей по долгам в месяц.
export const plannedDebtTotal = () => state.accounts
  .filter(hasPayment)
  .reduce((s, a) => s + Number(a.monthly_payment), 0);

// Деньги за месяц: насколько изменились наши деньги (наличные, карты, вклады, инвестиции).
// Раскладка от итога месяца (доходы − расходы):
//   onDebt   — расходы, сделанные в долг (с кредитки, займа), минус доходы, пришедшие на долговые счета:
//              деньги на счетах от них не изменились;
//   paidOut  — переводы с наших денег на долговые счета: платежи по долгам и выданные займы;
//   received — переводы с долговых счетов на наши деньги: новые займы и возвраты долгов нам.
// cash = diff + onDebt − paidOut + received.
export function moneyFlow(transactions = state.transactions) {
  const byId = new Map(state.accounts.map((a) => [a.id, a]));
  let income = 0, expense = 0, onDebt = 0, paidOut = 0, received = 0;
  for (const t of transactions) {
    const amount = Number(t.amount), from = byId.get(t.account_id);
    if (t.kind === 'income') { income += amount; if (isDebt(from)) onDebt -= amount; }
    else if (t.kind === 'expense') { expense += amount; if (isDebt(from)) onDebt += amount; }
    else if (t.kind === 'transfer') {
      const fromDebt = isDebt(from), toDebt = isDebt(byId.get(t.to_account_id));
      if (!fromDebt && toDebt) paidOut += amount;
      else if (fromDebt && !toDebt) received += amount;
    }
  }
  const diff = income - expense;
  return { diff, onDebt, paidOut, received, cash: diff + onDebt - paidOut + received };
}
