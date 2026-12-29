// Business rules of Control de tarjetas: categories, refund linking, monthly metrics and alerts.
// Pure functions over the stored state, shared by the app and the Node tests.
import { SPEND_TYPES, FINANCE_TYPES, parseInstallment, reconcile, signed } from "./parser.js";

export const HIDDEN_CATEGORY = "efectivo/transferencias";   // payments to the card: not listed as spending
export const UNCATEGORIZED = "sin clasificar";
export const BASE_CATEGORIES = ["combustible", "supermercado", "conveniencia", "restaurantes/delivery", "transporte",
  "servicios", "suscripciones", "salud/farmacia", "educación", "hogar", "ropa", "vehiculos", "inmuebles", "viajes",
  "entretenimiento", "compras/retail", "efectivo/transferencias", "costo financiero", "otros"];

// Generic rules for common Paraguayan merchants. Personal rules arrive with the user's backup.
// First match wins, so specific prefixes go above general ones (SHELL SELEC above SHELL).
export const DEFAULT_RULES = [
  ["BIGGIE FARMA", "salud/farmacia"], ["SHELL SELEC", "conveniencia"], ["SPACIO 1", "conveniencia"],
  ["UPA-", "conveniencia"], ["BARATOTE", "conveniencia"],
  ["ENEX", "combustible"], ["PETROBRAS", "combustible"], ["PETROPAR", "combustible"], ["PETROCHACO", "combustible"],
  ["SHELL", "combustible"], ["COPETROL", "combustible"], ["PUMA", "combustible"],
  ["BIGGIE", "supermercado"], ["SUP.", "supermercado"], ["STOCK", "supermercado"], ["S6 ", "supermercado"],
  ["SUPERSEIS", "supermercado"], ["FORTIS", "supermercado"], ["SALEMMA", "supermercado"], ["CASA RICA", "supermercado"],
  ["BOX-", "supermercado"], ["DTO. ITAU SUPERMERCADO", "supermercado"],
  ["FARMATOTAL", "salud/farmacia"], ["FCIA.", "salud/farmacia"], ["PUNTO FARMA", "salud/farmacia"],
  ["FARMACENTER", "salud/farmacia"], ["WEPA", "servicios"], ["BOLT", "transporte"], ["UBER", "transporte"],
].map(([pattern, category]) => ({ pattern, category, recurring: false, scope: "", amount: null }));

const RATE_MIN = 0.05, RATE_MAX = 0.30, MAX_DAYS = 3, DUP_DAYS = 3, GROWTH_ALERT = 0.25, LIMIT_ALERT = 0.5;
const GATEWAYS = /^(?:WEPA|MP\*|MERCADOPAGO|PAGOPAR|BANCARD|AQUI PAGO|PAGO EXPRESS)/;
const SUBS = "suscripciones";
const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function periodLabel(p) { const [y, m] = p.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; }
export function nextMonthName(p) { const m = Number(p.split("-")[1]); return MONTHS[m % 12]; }
export function prevPeriods(p, n) {
  const [y, m] = p.split("-").map(Number); const out = [];
  for (let i = 1; i <= n; i++) { const d = new Date(Date.UTC(y, m - 1 - i, 1)); out.push(d.toISOString().slice(0, 7)); }
  return out;
}

// Stable movement keys: last4-date-amount-occurrence, as in the dashboard.
export function assignKeys(rows) {
  const seen = new Map();
  for (const r of rows) {
    const base = `${String(r.card_id).split("-").pop()}-${r.date}-${Math.round(r.amount)}`;
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    r.key = `${base}-${n}`;
  }
  return rows;
}

export function matchRule(rules, merchant, amount) {
  const m = String(merchant || "").toUpperCase();
  for (const rule of rules) {
    if (rule.amount !== null && rule.amount !== undefined && rule.amount !== "" &&
        Math.abs(Number(rule.amount) - Math.abs(Number(amount))) > 0.5) continue;
    if (m.startsWith(String(rule.pattern).toUpperCase())) return rule;
  }
  return null;
}

// Link each refund to the one purchase it offsets, and each digital-services VAT line to its
// foreign purchase. A refund looks at purchases on the same card in the previous 0-3 days whose
// amount (or same-day total at one merchant) it covers by 5-30%, preferring a round percentage;
// each purchase takes at most one refund. Sets row.parent (a key) and row.rate.
export function linkRows(rows) {
  const buys = rows.filter(r => r.type === "purchase" || r.type === "installment");
  const used = new Set();
  for (const r of rows) {
    if (r.merchant === "IVA SERVICIOS DIGITALES") {
      const src = rows.find(x => x.card_id === r.card_id && x.date === r.date && x.amount_orig && x !== r);
      if (src) r.parent = src.key;
      continue;
    }
    if (r.type !== "refund") continue;
    const refund = Math.abs(r.amount);
    const win = buys.filter(b => b.card_id === r.card_id && b.date <= r.date && days(r.date, b.date) <= MAX_DAYS);
    const cands = win.map(b => ({ amt: b.amount, merchant: b.merchant, date: b.date }));
    const groups = new Map();
    for (const b of win) { const k = b.merchant + "|" + b.date; groups.set(k, (groups.get(k) || []).concat(b)); }
    for (const g of groups.values()) if (g.length > 1) cands.push({ amt: g.reduce((a, b) => a + b.amount, 0), merchant: g[0].merchant, date: g[0].date });
    let best = null;
    for (const c of cands) {
      const rate = c.amt ? refund / c.amt : 0;
      if (rate < RATE_MIN || rate > RATE_MAX) continue;
      const score = Math.abs(rate * 100 - Math.round(rate * 100)) + 0.01 * days(r.date, c.date);
      if (!best || score < best.score) best = { ...c, score, rate };
    }
    if (!best) continue;
    const pool = buys.filter(b => b.card_id === r.card_id && b.merchant === best.merchant && b.date === best.date && !used.has(b.key))
      .sort((a, b) => Math.abs(refund / a.amount * 100 - Math.round(best.rate * 100)) - Math.abs(refund / b.amount * 100 - Math.round(best.rate * 100)));
    if (pool.length) { r.parent = pool[0].key; r.rate = Math.round(refund / pool[0].amount * 100); used.add(pool[0].key); }
  }
  return rows;
}

// Effective category and scope: manual edit, then the linked purchase, then the type, then a rule.
export function makeClassifier(state) {
  const byKey = new Map(state.tx.map(t => [t.key, t]));
  const rules = state.rules;
  const ov = state.overrides || {};
  const cat = t => {
    if (ov[t.key]?.category) return ov[t.key].category;
    if (t.parent && byKey.has(t.parent)) return cat(byKey.get(t.parent));
    if (t.type === "payment") return HIDDEN_CATEGORY;
    if (FINANCE_TYPES.has(t.type)) return "costo financiero";
    const rule = matchRule(rules, t.merchant, t.amount);
    return rule ? rule.category : (t.category || UNCATEGORIZED);
  };
  const scope = t => {
    if (ov[t.key]?.scope) return ov[t.key].scope;
    if (t.parent && byKey.has(t.parent)) return scope(byKey.get(t.parent));
    const rule = matchRule(rules, t.merchant, t.amount);
    return (rule && rule.scope) || "personal";
  };
  return { cat, scope, byKey };
}

export function periods(state) {
  return [...new Set([...state.statements.map(s => s.period), ...state.tx.map(t => t.period)])].filter(Boolean).sort();
}

// Everything the dashboard shows for one month.
export function monthView(state, period) {
  const cls = makeClassifier(state);
  const all = state.tx.map(t => ({ ...t, cat: cls.cat(t), scope: cls.scope(t) }));
  const tx = all.filter(t => t.period === period);
  const sts = state.statements.filter(s => s.period === period);
  const cardIds = [...new Set([...sts.map(s => s.card_id), ...tx.map(t => t.card_id)])];
  const cards = cardIds.map(id => {
    const c = state.cards[id] || { id, bankName: id.split("-")[0], brandFull: "", last4: id.slice(-4) };
    const s = sts.find(x => x.card_id === id) || {};
    return { ...c, id, balance: s.balance || 0, due: s.due_date || "", autodebit: s.auto_debit || null,
             provisional: s.reconciled === "provisional", reconciled: s.reconciled || "", reconcileDiff: s.reconcile_diff || 0,
             limit: validLimit(s.credit_line) || validLimit(c.credit_limit) || 0, available: s.available ?? null };
  }).sort((a, b) => cardOrder(state, a.id) - cardOrder(state, b.id));

  const rules = state.rules;
  const committed = [], alerts = [];
  for (const c of cards) {
    const ct = tx.filter(t => t.card_id === c.id);
    const hist = all.filter(t => t.card_id === c.id && prevPeriods(period, 3).includes(t.period));
    const spendRows = ct.filter(t => SPEND_TYPES.has(t.type));
    const spend = spendRows.reduce((a, t) => a + t.amount, 0);
    // committed next month: pending installments, recurring merchants, subscriptions
    for (const t of ct) {
      const inst = parseInstallment(t.installment);
      if (inst && inst[0] < inst[1]) {
        committed.push({ card: c.id, item: t.merchant, detail: `cuota ${inst[0] + 1}/${inst[1]}${inst[0] + 1 === inst[1] ? ", última" : ""}`, amt: t.amount, scope: t.scope });
        if (inst[0] === 1 && (t.type === "purchase" || t.type === "installment"))
          alerts.push(alert(c, "info", "Compra nueva en cuotas", `${t.merchant}: Gs. ${gs(t.amount)} por mes durante ${inst[1]} meses.`, t.amount * inst[1]));
      }
    }
    const seen = new Set();
    for (const t of spendRows.filter(t => t.amount > 0 && t.cat !== SUBS)) {
      const k = t.merchant + "|" + t.scope;
      const rule = rules.find(r => r.recurring && String(t.merchant).toUpperCase().startsWith(String(r.pattern).toUpperCase()));
      if (!rule || seen.has(k)) continue;
      seen.add(k);
      const last = spendRows.filter(x => x.merchant === t.merchant && x.scope === t.scope).sort((a, b) => a.date.localeCompare(b.date)).pop();
      committed.push({ card: c.id, item: t.merchant, detail: "recurrente", amt: last.amount, scope: t.scope });
    }
    const histSubs = hist.filter(t => t.cat === SUBS && SPEND_TYPES.has(t.type));
    const histPeriods = new Set(hist.map(t => t.period));
    for (const t of spendRows.filter(t => t.cat === SUBS)) {
      committed.push({ card: c.id, item: t.merchant, detail: "suscripción", amt: t.amount, scope: t.scope });
      const before = histSubs.filter(x => x.merchant === t.merchant).sort((a, b) => a.period.localeCompare(b.period));
      if (!before.length && histPeriods.size) alerts.push(alert(c, "info", "Suscripción nueva", `${t.merchant}: Gs. ${gs(t.amount)}.`, t.amount));
      else if (before.length) {
        const prev = before[before.length - 1].amount;
        if (Math.abs(t.amount - prev) > 0.01 * Math.abs(prev))
          alerts.push(alert(c, "warn", "Suscripción con cambio de precio", `${t.merchant}: de Gs. ${gs(prev)} a Gs. ${gs(t.amount)}.`, t.amount - prev));
      }
    }
    // category growth vs 3-month average
    if (histPeriods.size) {
      const now = sumBy(spendRows, t => t.cat), avg = sumBy(hist.filter(t => SPEND_TYPES.has(t.type)), t => t.cat);
      for (const [k, v] of Object.entries(now)) {
        const a = (avg[k] || 0) / histPeriods.size;
        if (a > 0 && v / a - 1 > GROWTH_ALERT)
          alerts.push(alert(c, "warn", "Categoría en alza", `${k}: Gs. ${gs(v)} frente a un promedio de Gs. ${gs(a)} en los últimos meses (+${Math.round((v / a - 1) * 100)}%).`, v - a));
      }
    }
    // budget (personal spend only)
    const budget = Number(state.cards[c.id]?.monthly_budget) || 0;
    const personal = spendRows.filter(t => t.scope === "personal").reduce((a, t) => a + t.amount, 0);
    c.budget = budget || null; c.personalSpend = personal; c.spend = spend;
    if (budget && personal > budget)
      alerts.push(alert(c, "crit", "Por encima del presupuesto", `Gasto personal Gs. ${gs(personal)} frente a un presupuesto de Gs. ${gs(budget)}.`, personal - budget));
    // possible duplicates (payment gateways excluded: each charge is a different bill)
    const dupBase = spendRows.filter(t => t.amount > 0 && !GATEWAYS.test(String(t.merchant).toUpperCase()));
    const groups = new Map();
    for (const t of dupBase) { const k = t.merchant + "|" + t.amount; groups.set(k, (groups.get(k) || []).concat(t)); }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => a.date.localeCompare(b.date));
      if (g.some((t, i) => i > 0 && days(t.date, g[i - 1].date) <= DUP_DAYS))
        alerts.push(alert(c, "warn", "Posible cargo duplicado", `${g[0].merchant} x${g.length}, Gs. ${gs(g[0].amount)}: ${g.map(t => fmtDate(t.date)).join(", ")}.`, g[0].amount));
    }
    // interest
    const ints = ct.filter(t => t.type === "interest");
    const interest = ints.reduce((a, t) => a + t.amount, 0);
    if (interest > 0) {
      const onInst = ints.filter(t => t.installment).reduce((a, t) => a + t.amount, 0);
      const src = onInst >= interest - 0.5 ? "compras en cuotas con interés" : onInst === 0 ? "saldo financiado" : "saldo financiado y cuotas con interés";
      alerts.push(alert(c, "warn", "Intereses cobrados", `Gs. ${gs(interest)} más IVA por ${src}.`, interest * 1.1));
    }
    // statement-level checks
    if (c.autodebit === "minimo" && c.balance > 0)
      alerts.push(alert(c, "crit", "Débito automático en el pago mínimo", `Deuda del período Gs. ${gs(c.balance)}, vence ${fmtDate(c.due)}. Si solo se debita el mínimo, el resto genera interés: pagá el total o cambiá el débito al total.`, c.balance));
    if (c.reconciled === "no")
      alerts.push(alert(c, "crit", "El extracto no concilia", `Diferencia de Gs. ${gs(c.reconcileDiff)} entre los movimientos leídos y el saldo del extracto. Revisá el PDF antes de confiar en los totales.`, Math.abs(c.reconcileDiff)));
    if (c.provisional)
      alerts.push(alert(c, "info", "Datos provisorios", "Cargado desde la app del banco antes del cierre. Se reemplaza al cargar el extracto.", 0));
    if (c.limit > 0 && c.balance / c.limit > LIMIT_ALERT)
      alerts.push(alert(c, "warn", "Uso alto del límite", `${Math.round(c.balance / c.limit * 100)}% del límite.`, c.balance));
    const prevSt = state.statements.find(s => s.card_id === c.id && s.period === prevPeriods(period, 1)[0]);
    const nowSt = sts.find(s => s.card_id === c.id);
    if (prevSt && nowSt && interest > 0 && Math.abs(nowSt.payments || 0) >= (prevSt.balance || 0) - 1 && (prevSt.balance || 0) > 0)
      alerts.push(alert(c, "crit", "Intereses aunque se pagó el total", "Se cobró interés y el saldo anterior se había pagado completo. Reclamalo al banco.", interest));
  }
  for (const n of (state.notes || []).filter(n => n.period === period && cardIds.includes(n.card)))
    alerts.push({ id: n.id, card: n.card, level: n.level, title: n.title, text: n.text, amount: 0, note: true });
  const dismissed = new Set(state.dismissed || []);
  const order = { crit: 0, warn: 1, info: 2 };
  const visible = alerts.filter(a => !dismissed.has(a.id)).sort((a, b) => order[a.level] - order[b.level] || Math.abs(b.amount) - Math.abs(a.amount));
  return { period, label: periodLabel(period), next: nextMonthName(period), cards, tx, committed, alerts: visible,
           dismissedIds: alerts.filter(a => dismissed.has(a.id)).map(a => a.id) };
}

// A credit line under Gs. 100.000 is a misread (a calendar day, a count), never a real limit.
const validLimit = v => (Number(v) >= 100000 ? Number(v) : 0);
function cardOrder(state, id) { const i = Object.keys(state.cards).indexOf(id); return i < 0 ? 99 : i; }
function sumBy(rows, f) { const o = {}; for (const r of rows) o[f(r)] = (o[f(r)] || 0) + r.amount; return o; }
function alert(c, level, title, text, amount) {
  return { id: `${c.id}|${title}|${text}`.slice(0, 200), card: c.id, level, title, text, amount: amount || 0 };
}
export function gs(n) { return String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
export function fmtDate(iso) { return iso ? iso.split("-").reverse().slice(0, 2).join("/") : ""; }

// Save one parsed statement: it replaces whatever that card had for that month (a provisional
// load from the bank's app, or the same PDF loaded twice). Edits keyed to movements that still
// exist survive; the card keeps its budget.
export function applyStatement(state, header, rows) {
  const rec = reconcile(header, rows);
  const id = header.card_id, period = header.statement_period;
  const prev = state.cards[id] || {};
  if (!state.cards[id]) state.cards[id] = {};
  Object.assign(state.cards[id], { id, bank: header.bank, bankName: header.bankName, brandFull: header.brandFull,
    last4: header.last4, credit_limit: validLimit(header.credit_line) || prev.credit_limit || 0 });
  state.statements = state.statements.filter(s => !(s.card_id === id && s.period === period));
  state.tx = state.tx.filter(t => !(t.card_id === id && t.period === period));
  state.statements.push({ card_id: id, period, closing_date: header.closing_date, due_date: header.due_date,
    prev_balance: header.balances.PYG.prev_balance, balance: header.balances.PYG.balance,
    payments: header.summary.payments, min_payment: header.min_payment ?? null, auto_debit: header.auto_debit,
    credit_line: header.credit_line, available: header.available, tan: header.tan,
    reconciled: rec.ok ? "sí" : "no", reconcile_diff: rec.difference, source: "pdf", importedAt: new Date().toISOString() });
  const txs = assignKeys(rows.map(r => ({ card_id: id, period, date: r.date, description: r.description,
    merchant: r.merchant, type: r.type, amount: signed(r.amount, r.type), amount_orig: r.amount_orig ?? null,
    fx_rate: r.fx_rate ?? null, installment: r.installment || "", category: r.category || "" })));
  linkRows(txs);
  state.tx.push(...txs);
  return rec;
}
