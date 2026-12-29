// Control de tarjetas: UI. All data stays in this device's IndexedDB.
import { parseStatement, reconcile, detectBank, looksLikeProcessorStatement, cardLast4, SPEND_TYPES, FINANCE_TYPES, BANK_NAMES } from "./parser.js";
import { pdfToText } from "./pdftext.js";
import { monthView, periods, periodLabel, applyStatement, matchRule, BASE_CATEGORIES, HIDDEN_CATEGORY,
         UNCATEGORIZED, prevPeriods } from "./model.js";
import { load, save, persist, emptyState, validateBackup, toBackup } from "./store.js";

export const APP_VERSION = "2026-12-29.4";
const TYPE_ES = { purchase: "compra", installment: "cuota", refund: "reintegro", payment: "pago", interest: "interés",
                  fee: "comisión", tax: "IVA", cash_advance: "adelanto" };
const el = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => (n < 0 ? "−" : "") + String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const fmtCR = n => n < 0 ? `${fmt(-n)} CR` : fmt(n);
const ddmm = iso => iso ? iso.split("-").reverse().slice(0, 2).join("/") : "";
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const title = s => String(s || "").toLowerCase().replace(/(^|\s)\S/g, m => m.toUpperCase());

let state = emptyState();
const ui = { period: null, card: null, scope: "all", sort: { k: "amt", dir: -1 }, editing: null, view: null };
try { const s = JSON.parse(localStorage.getItem("ctl-ui") || "{}"); if (s.scope) ui.scope = s.scope; } catch {}
const saveUi = () => { try { localStorage.setItem("ctl-ui", JSON.stringify({ scope: ui.scope, period: ui.period })); } catch {} };

// ---------- persistence
async function commit(msg) {
  try { await save(state); persist(); if (msg) toast(msg); }
  catch (e) { toast("No se pudo guardar en este dispositivo. Revisá que el navegador permita guardar datos del sitio."); console.error(e); }
  render();
}

// ---------- colors: one per card, stable across months
const cardIds = () => Object.keys(state.cards);
const cvar = id => `var(--c${(Math.max(cardIds().indexOf(id), 0) % 6) + 1})`;
const cardOf = id => ui.view?.cards.find(c => c.id === id) || state.cards[id] || { bankName: id, last4: "" };

// ---------- rendering
function inScope(x) { return (!ui.card || x.card_id === ui.card) && (ui.scope === "all" || x.scope === ui.scope); }

function render() {
  const ps = periods(state);
  const has = ps.length > 0;
  el("empty").hidden = has; el("dash").hidden = !has;
  if (!has) { ui.view = null; return; }
  if (!ps.includes(ui.period)) ui.period = ps[ps.length - 1];
  const v = ui.view = monthView(state, ui.period);
  if (ui.card && !v.cards.some(c => c.id === ui.card)) ui.card = null;
  el("month").innerHTML = ps.slice().reverse().map(p => `<option value="${p}">${cap(periodLabel(p))}</option>`).join("");
  el("month").value = ui.period;
  el("eyebrow").textContent = `Extractos de ${v.label} · ${v.cards.length} tarjeta${v.cards.length === 1 ? "" : "s"}`;
  el("commitTitle").textContent = `Comprometido para ${v.next}`;
  document.querySelectorAll("[data-scope]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scope === ui.scope)));
  renderKpis(v); renderCards(v); renderCats(v); renderCommit(v); renderAlerts(v); buildCatFilter(v); renderTable(v);
}

function spendPrev(v) {
  // previous loaded month, same cards only, so a month with fewer statements is not a fake drop
  const ps = periods(state); const i = ps.indexOf(v.period); if (i < 1) return null;
  const pp = ps[i - 1]; const ids = new Set(v.cards.map(c => c.id));
  const pv = monthView(state, pp);
  const s = pv.tx.filter(t => ids.has(t.card_id) && SPEND_TYPES.has(t.type) && inScope(t)).reduce((a, t) => a + t.amount, 0);
  return s ? { period: pp, spend: s } : null;
}

function renderKpis(v) {
  const t = v.tx.filter(inScope), cs = v.cards.filter(c => !ui.card || c.id === ui.card);
  const spend = t.filter(x => SPEND_TYPES.has(x.type)).reduce((a, x) => a + x.amount, 0);
  const refunds = -t.filter(x => x.type === "refund").reduce((a, x) => a + x.amount, 0);
  const cost = t.filter(x => FINANCE_TYPES.has(x.type)).reduce((a, x) => a + x.amount, 0);
  const com = v.committed.filter(c => (!ui.card || c.card === ui.card) && (ui.scope === "all" || c.scope === ui.scope)).reduce((a, c) => a + c.amt, 0);
  const debt = ui.scope === "all" ? cs.reduce((a, c) => a + c.balance, 0) : null;
  const prev = spendPrev(v);
  let delta = "";
  if (prev) {
    const d = spend / prev.spend - 1, pct = Math.round(d * 100);
    delta = ` <span class="delta ${d > 0 ? "up" : "down"}" title="Frente a ${periodLabel(prev.period)}, mismas tarjetas: ${fmt(prev.spend)}">${pct > 0 ? "+" : ""}${pct}% vs ${periodLabel(prev.period).slice(0, 3)}</span>`;
  }
  el("kpis").innerHTML = [
    ["Gasto neto", fmt(spend) + delta, refunds ? `después de ${fmt(refunds)} en reintegros` : "sin reintegros"],
    ["Deuda por pagar", debt === null ? "—" : fmt(debt), debt === null ? "solo con ámbito Todo" : `${cs.length} tarjeta${cs.length > 1 ? "s" : ""}, próximos vencimientos`],
    [`Comprometido ${v.next.slice(0, 3)}.`, fmt(com), "cuotas, recurrentes y suscripciones"],
    ["Costo financiero", fmt(cost), "interés, comisiones, seguro de deuda e IVA"],
  ].map(([l, val, s]) => `<div class="kpi"><span class="lbl">${l}</span><span class="v">${val}</span><span class="s">${s}</span></div>`).join("");
}

function renderCards(v) {
  el("cards").innerHTML = v.cards.map(c => {
    const t = v.tx.filter(x => x.card_id === c.id && (ui.scope === "all" || x.scope === ui.scope));
    const spend = t.filter(x => SPEND_TYPES.has(x.type)).reduce((a, x) => a + x.amount, 0);
    const cost = t.filter(x => FINANCE_TYPES.has(x.type)).reduce((a, x) => a + x.amount, 0);
    const use = c.limit ? c.balance / c.limit : 0;
    const pill = c.provisional ? `<span class="pill warn">Provisorio</span>`
      : c.reconciled === "no" ? `<span class="pill crit">No concilia</span>`
      : c.autodebit === "minimo" ? `<span class="pill crit">Débito: mínimo</span>`
      : c.autodebit === "total" ? `<span class="pill good">Débito: total</span>`
      : c.balance === 0 ? `<span class="pill good">Pagada</span>` : `<span class="pill info">Pago manual</span>`;
    const budget = c.budget ? `<span class="budget ${c.personalSpend > c.budget ? "over" : ""}">${Math.round(c.personalSpend / c.budget * 100)}% de ${fmt(c.budget)}</span>` : "";
    return `<div class="cardwrap"><button type="button" class="cardrow" data-card="${esc(c.id)}" aria-pressed="${ui.card === c.id}">
      <span class="cname"><span class="dot" style="background:${cvar(c.id)}"></span><span><b>${esc(c.bankName)}</b><small>${esc(title(c.brandFull))} ···${esc(c.last4)}</small></span></span>
      <span><span class="lbl">Gasto neto</span><br><span class="num">${fmt(spend)}</span>${budget ? "<br>" + budget : ""}</span>
      <span class="c-meter"><span class="lbl">Deuda ${fmt(c.balance)}${c.limit ? ` de ${fmt(c.limit)}` : ""}</span>
        <span class="meter" aria-hidden="true"><i style="width:${Math.min(Math.max(use * 100, 0.5), 100)}%;background:${cvar(c.id)}"></i></span>
        <span class="muted" style="font-size:12px">${c.limit ? Math.round(use * 100) + "% del límite · " : ""}vence ${ddmm(c.due)}</span></span>
      <span><span class="lbl">Costo financiero</span><br><span class="num">${fmt(cost)}</span></span>
      <span class="c-pill">${pill}</span>
    </button><button type="button" class="btn small" data-cardset="${esc(c.id)}" aria-label="Ajustes de ${esc(c.bankName)} ···${esc(c.last4)}">Ajustes</button></div>`;
  }).join("");
  el("clearCard").hidden = !ui.card;
}

function renderCats(v) {
  const t = v.tx.filter(x => SPEND_TYPES.has(x.type) && inScope(x));
  const by = {};
  t.forEach(x => { by[x.cat] ??= {}; by[x.cat][x.card_id] = (by[x.cat][x.card_id] || 0) + x.amount; });
  const rows = Object.entries(by).map(([k, val]) => [k, val, Object.values(val).reduce((a, b) => a + b, 0)]).filter(r => r[2] > 0).sort((a, b) => b[2] - a[2]);
  const max = rows.length ? rows[0][2] : 1;
  el("cats").innerHTML = rows.length ? rows.map(([k, val, s]) => `<div class="cat">
      <span class="name" title="${esc(k)}">${esc(k)}</span>
      <span class="bar" role="img" aria-label="${esc(k)}: ${fmt(s)} guaraníes">${Object.entries(val).filter(e => e[1] > 0).map(([c, a]) => `<i title="${esc(cardOf(c).bankName)}: ${fmt(a)}" style="width:${a / max * 100}%;background:${cvar(c)}"></i>`).join("")}</span>
      <span class="amt num">${fmt(s)}</span></div>`).join("")
    : `<p class="muted" style="margin:0">Sin gasto en esta selección.</p>`;
  el("catNote").textContent = rows.length ? `${rows.length} categorías` : "";
  el("legend").innerHTML = [...new Set(t.map(x => x.card_id))].map(c => `<span><span class="dot" style="background:${cvar(c)}"></span>${esc(cardOf(c).bankName)}</span>`).join("");
}

function renderCommit(v) {
  const list = v.committed.filter(c => (!ui.card || c.card === ui.card) && (ui.scope === "all" || c.scope === ui.scope)).sort((a, b) => b.amt - a.amt);
  const tot = list.reduce((a, c) => a + c.amt, 0);
  el("commit").innerHTML = list.length ? list.map(c => `<div class="crow"><span class="dot" style="background:${cvar(c.card)}"></span>
      <span>${esc(c.item)}${c.scope === "negocio" ? ' <span class="tag biz">negocio</span>' : ""}<small>${esc(cardOf(c.card).bankName)} · ${esc(c.detail)}</small></span>
      <span class="num">${fmt(c.amt)}</span></div>`).join("") + `<div class="total"><span>Total</span><span class="num">${fmt(tot)}</span></div>`
    : `<p class="muted" style="margin:0">Nada comprometido en esta selección.</p>`;
}

function renderAlerts(v) {
  const list = v.alerts.filter(a => !ui.card || a.card === ui.card);
  const hidden = v.dismissedIds.length;
  el("alerts").innerHTML = (list.length ? list.map(a => `<div class="alert ${a.level}"><span class="stripe"></span>
      <div><span class="who">${esc(cardOf(a.card).bankName)} ···${esc(cardOf(a.card).last4)}</span><b>${esc(a.title)}</b><p>${esc(a.text)}</p>
      <div class="acts"><button type="button" class="btn link small" data-dismiss="${esc(a.id)}">Marcar como revisada</button></div></div></div>`).join("")
    : `<p class="muted" style="margin:0">Nada para revisar${ui.card ? " en esta tarjeta" : ""}.</p>`)
    + (hidden ? `<p class="muted" style="margin:0;font-size:13px">${hidden} revisada${hidden > 1 ? "s" : ""} oculta${hidden > 1 ? "s" : ""}. <button type="button" class="btn link small" id="undismiss">Volver a mostrar</button></p>` : "");
  const n = list.filter(a => a.level === "crit").length;
  el("alertNote").textContent = n ? `${n} requiere${n > 1 ? "n" : ""} acción antes del vencimiento` : "";
}

function allCategories() {
  const s = new Set(BASE_CATEGORIES);
  state.rules.forEach(r => s.add(r.category));
  Object.values(state.overrides).forEach(o => o.category && s.add(o.category));
  s.delete(UNCATEGORIZED);
  return [...s].sort((a, b) => a.localeCompare(b, "es"));
}
function buildCatFilter(v) {
  const sel = el("fcat"), cur = sel.value;
  const cats = [...new Set(v.tx.map(t => t.cat))].filter(c => c !== HIDDEN_CATEGORY).sort((a, b) => a.localeCompare(b, "es"));
  sel.innerHTML = `<option value="">Todas las categorías</option>` + cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  sel.value = cats.includes(cur) ? cur : "";
}

// Suggested rule text: the merchant name up to the first word with digits (ride ids, order codes),
// so "BOLT.EU/O/2610202204 TalliES" suggests "BOLT.EU/O/". The user can edit it before saving.
function suggestPattern(merchant) {
  const m = String(merchant || "").trim();
  const cut = m.search(/\S*\d/);
  const p = cut > 0 ? m.slice(0, cut).trimEnd() : m;
  return p.length >= 3 ? p : m;
}
// The rule that classifies this movement, if it is a merchant rule the user can change here.
const exactRule = x => {
  const r = matchRule(state.rules, x.merchant, x.amount);
  return r && (r.amount === null || r.amount === undefined || r.amount === "") ? state.rules.indexOf(r) : -1;
};
function editKind(x) {
  if (state.overrides[x.key]?.category || state.overrides[x.key]?.scope) return "editado";
  const ri = exactRule(x);
  if (ri >= 0 && state.rules[ri].user) return "regla";       // only rules made in the app get the tag
  return "";
}

function renderTable(v) {
  const q = el("q").value.trim().toLowerCase(), fc = el("fcat").value, ft = el("ftype").value;
  const pass = x => {
    if (q && !(x.merchant + " " + x.description).toLowerCase().includes(q)) return false;
    if (fc && x.cat !== fc) return false;
    if (ft === "spend" && !["purchase", "installment", "cash_advance"].includes(x.type)) return false;
    if (ft === "refund" && x.type !== "refund") return false;
    if (ft === "cost" && !FINANCE_TYPES.has(x.type)) return false;
    return true;
  };
  const all = v.tx.filter(x => inScope(x) && x.cat !== HIDDEN_CATEGORY);   // payments to the card are not listed
  const byKey = new Map(all.map(x => [x.key, x]));
  const kids = {};
  all.forEach(x => { if (x.parent) (kids[x.parent] ??= []).push(x); });
  const shown = all.filter(pass);
  const shownKeys = new Set(shown.map(x => x.key));
  // a refund sits right under its purchase when the purchase is listed
  const top = shown.filter(x => !(x.parent && shownKeys.has(x.parent)));
  const { k, dir } = ui.sort;
  top.sort((a, b) => (k === "amt" ? (a.amount - b.amount) || a.date.localeCompare(b.date) : a.date.localeCompare(b.date) || (b.amount - a.amount)) * dir);
  const row = (x, cls) => {
    const c = cardOf(x.card_id), child = cls === "child";
    const parent = child ? byKey.get(x.parent) : null;
    const pct = parent && parent.amount ? Math.round(-x.amount / parent.amount * 100) : null;
    return `<tr class="${cls}"><td class="num">${x.date.split("-").reverse().join("/")}</td>
      <td><span class="cname" style="gap:6px"><span class="dot" style="background:${cvar(x.card_id)}"></span>${esc(c.bankName)}</span></td>
      <td class="merch">${esc(child ? x.description : x.merchant)}${x.amount_orig ? ` <span class="tag">US$ ${Number(x.amount_orig).toFixed(2).replace(".", ",")}</span>` : ""}${x.scope === "negocio" ? ' <span class="tag biz">negocio</span>' : ""}${c.provisional && !child ? ' <span class="tag prov">provisorio</span>' : ""}${pct !== null && x.type === "refund" ? ` <span class="tag">${pct}%</span>` : ""}</td>
      <td>${child ? "" : catCell(x)}</td>
      <td>${TYPE_ES[x.type] || x.type}${x.installment ? ` <span class="tag">${esc(x.installment)}</span>` : ""}</td>
      <td class="r num ${x.amount < 0 ? "neg" : ""}">${fmtCR(x.amount)}</td></tr>`;
  };
  let n = 0;
  el("rows").innerHTML = top.map(x => {
    const ch = (kids[x.key] || []).filter(r => shownKeys.has(r.key));
    n += 1 + ch.length;
    return row(x, ch.length ? "has-child" : "") + ch.map(r => row(r, "child")).join("") + (ui.editing === x.key ? editorRow(x) : "");
  }).join("") || `<tr><td colspan="6" class="muted">Ningún movimiento coincide con el filtro.</td></tr>`;
  const ed = el("edForm");
  if (ed) {
    const box = document.querySelector(".tablebox");
    ed.style.width = box.clientWidth + "px";
    const cell = ed.closest("tr").getBoundingClientRect(), view = box.getBoundingClientRect();
    if (cell.left < view.left || cell.left > view.left + 2) box.scrollLeft = 0;   // editor starts at the visible left edge
  }
  document.querySelectorAll("[data-arrow]").forEach(a => a.textContent = a.dataset.arrow === k ? (dir < 0 ? "↓" : "↑") : "↕");
  el("count").textContent = `${n} movimientos`;
  el("sum").innerHTML = `Suma: <span class="num">${fmtCR(shown.reduce((a, x) => a + x.amount, 0))}</span>`;
  const unc = all.filter(x => x.cat === UNCATEGORIZED).length;
  el("editNote").textContent = unc ? `${unc} sin clasificar · tocá una categoría para cambiarla` : "Tocá una categoría para cambiarla.";
}

function catCell(x) {
  const kind = editKind(x);
  const tag = x.cat === UNCATEGORIZED ? "" : kind ? ` <span class="tag edit" title="${kind === "regla" ? "Regla para todo el comercio" : "Cambiado a mano"}">${kind}</span>` : "";
  return `<button type="button" class="catbtn" data-edit="${esc(x.key)}" aria-label="Cambiar categoría de ${esc(x.merchant)}: ${esc(x.cat)}">${x.cat === UNCATEGORIZED ? `<span class="tag uncat">sin clasificar</span>` : esc(x.cat)}<span class="pen" aria-hidden="true">✎</span></button>${tag}`;
}

function editorRow(x) {
  const same = state.tx.filter(t => t.merchant === x.merchant && !t.parent).length;
  const ov = state.overrides[x.key] || {};
  const ri = exactRule(x), rule = ri >= 0 ? state.rules[ri] : null;
  const opts = allCategories().map(c => `<option value="${esc(c)}"${c === x.cat ? " selected" : ""}>${esc(c)}</option>`).join("");
  return `<tr class="editor"><td colspan="6"><form class="ed" id="edForm">
    <label for="edCat" class="lbl">Categoría</label>
    <select id="edCat">${x.cat === UNCATEGORIZED ? `<option value="" selected disabled>Elegí una</option>` : ""}${opts}<option value="__new">Nueva categoría…</option></select>
    <input id="edNew" type="text" placeholder="Nombre de la categoría" maxlength="40" hidden>
    <label for="edScope" class="lbl">Ámbito</label>
    <select id="edScope"><option value="personal"${x.scope === "personal" ? " selected" : ""}>personal</option><option value="negocio"${x.scope === "negocio" ? " selected" : ""}>negocio</option></select>
    <label class="chk"><input id="edAll" type="checkbox"> Aplicar a los comercios que empiezan con</label>
    <input id="edPat" type="text" maxlength="60" value="${esc(rule ? rule.pattern : suggestPattern(x.merchant))}" aria-label="Texto con que empieza el comercio">
    <label class="chk"><input id="edRec" type="checkbox"${rule?.recurring ? " checked" : ""}> Pago recurrente</label>
    <button type="submit" class="btn primary">Guardar</button>
    <button type="button" class="btn" data-ed="cancel">Cancelar</button>
    ${ov.category || ov.scope ? `<button type="button" class="btn link" data-ed="undo">Volver a la categoría original</button>` : ""}
    ${rule ? `<button type="button" class="btn link" data-ed="unrule">Quitar la regla "${esc(rule.pattern)}"</button>` : ""}
  </form></td></tr>`;
}

// ---------- toast
let toastT;
function toast(msg) { const t = el("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3200); }

// ---------- confirm dialog (in-page)
function confirmDlg(titleTxt, text, yes) {
  return new Promise(resolve => {
    const d = el("dlgConfirm");
    el("dlgConfirmTitle").textContent = titleTxt; el("confirmText").textContent = text; el("confirmYes").textContent = yes;
    d.returnValue = "no";
    d.addEventListener("close", () => resolve(d.returnValue === "yes"), { once: true });
    d.showModal();
  });
}

// ---------- PDF import
let pdfjs = null;
async function getPdfjs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import("../vendor/pdfjs/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  return pdfjs;
}
function askPassword(name, wrong) {
  return new Promise(resolve => {
    const d = el("dlgPassword");
    el("passFile").textContent = name; el("passError").hidden = !wrong; el("passInput").value = "";
    d.returnValue = "";
    const onSubmit = e => { e.preventDefault(); const v = el("passInput").value; d.close(); resolve(v || null); };
    el("passForm").addEventListener("submit", onSubmit, { once: true });
    d.addEventListener("close", () => { el("passForm").removeEventListener("submit", onSubmit); resolve(null); }, { once: true });
    d.showModal(); el("passInput").focus();
  });
}
async function readPdf(file) {
  const lib = await getPdfjs();
  const buf = new Uint8Array(await file.arrayBuffer());
  let password, wrong = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await pdfToText(lib, buf.slice(), { password, standardFontDataUrl: new URL("../vendor/pdfjs/standard_fonts/", import.meta.url).href });
    } catch (e) {
      if (e?.name !== "PasswordException") throw e;
      wrong = e.code === 2;
      password = await askPassword(file.name, wrong);
      if (!password) throw Object.assign(new Error("Sin contraseña: no se cargó."), { code: "skipped" });
    }
  }
  throw new Error("Demasiados intentos con contraseña incorrecta.");
}

let pending = [];
async function importFiles(files) {
  const pdfs = [...files].filter(f => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) { toast("Elegí archivos PDF de extractos."); return; }
  pending = [];
  el("importList").innerHTML = `<p class="progress">Leyendo ${pdfs.length} PDF en este dispositivo…</p>`;
  el("importSave").disabled = true;
  el("dlgImport").showModal();
  for (const f of pdfs) {
    const item = { name: f.name };
    try {
      const text = await readPdf(f);
      if (text.replace(/\s/g, "").length < 80) throw new Error("El PDF no tiene texto: parece escaneado o es una foto. Descargá el extracto en PDF desde el banco.");
      let bank = detectBank(text);
      if (!bank) {
        // Bank name missing from the text (some FPJ statements): same layout, so take the bank of
        // the saved card with the same last 4 digits, or let the user choose it.
        if (!looksLikeProcessorStatement(text)) throw new Error("No se reconoce el banco. La app lee extractos de GNB, FPJ, ueno, Continental e Itaú.");
        const l4 = cardLast4(text);
        const known = [...new Set(Object.values(state.cards).filter(c => c.last4 === l4).map(c => c.bank))];
        if (known.length === 1) { bank = known[0]; item.bankNote = `Banco tomado de tu tarjeta ···${l4} ya cargada.`; }
        else { item.needsBank = true; item.text = text; item.last4 = l4; }
      }
      if (bank) fillItem(item, text, bank);
    } catch (e) {
      item.error = e.code === "skipped" ? "Omitido: no se ingresó la contraseña." : (e.message || "No se pudo leer el PDF.");
    }
    pending.push(item);
  }
  renderImportList();
}
function fillItem(item, text, bank) {
  const { header, rows } = parseStatement(text, bank);
  if (!header.card_id || !header.statement_period) throw new Error("No se encontró el número de tarjeta o la fecha de cierre en el extracto.");
  item.header = header; item.rows = rows; item.rec = reconcile(header, rows);
  item.existing = state.statements.find(s => s.card_id === header.card_id && s.period === header.statement_period) || null;
  item.selected = true; item.needsBank = false; delete item.text;
}
function renderImportList() {
  el("importList").innerHTML = pending.map((it, i) => {
    if (it.error) return `<div class="item"><div class="top"><b>${esc(it.name)}</b></div><p class="status bad">${esc(it.error)}</p></div>`;
    if (it.needsBank) return `<div class="item"><div class="top"><b>${esc(it.name)}</b></div>
      <p class="status warn">El extracto no dice de qué banco es${it.last4 ? ` (tarjeta ···${esc(it.last4)})` : ""}. Elegilo para leerlo:</p>
      <select data-bank="${i}" aria-label="Banco del extracto"><option value="">Elegí el banco</option>${Object.entries(BANK_NAMES).map(([k, n]) => `<option value="${k}">${n}</option>`).join("")}</select></div>`;
    const h = it.header, r = it.rec;
    const counts = it.rows.filter(x => x.type !== "payment").length;
    const exists = it.existing ? `<p class="status warn">Ya hay datos de esta tarjeta para ${periodLabel(h.statement_period)}${it.existing.reconciled === "provisional" ? " (provisorios)" : ""}: se van a reemplazar.</p>` : "";
    const recTxt = r.ok ? `<p class="status ok">Concilia: saldo anterior ${fmt(r.prev_balance)} + movimientos = saldo ${fmt(r.balance)}.</p>`
      : `<p class="status bad">No concilia: faltan o sobran Gs. ${fmt(Math.abs(r.difference))}. Se guarda marcado; revisá el PDF.</p>`;
    const unp = h.unparsed_detail_lines.length ? `<p class="status warn">${h.unparsed_detail_lines.length} línea${h.unparsed_detail_lines.length > 1 ? "s" : ""} del detalle sin leer.</p>` : "";
    return `<label class="item"><span class="top"><b>${esc(BANK_NAMES[h.bank])} ${esc(title(h.brandFull))} ···${esc(h.last4)}</b>
      <span><input type="checkbox" data-pick="${i}"${it.selected ? " checked" : ""}> Guardar</span></span>
      <span class="muted" style="font-size:14px">${cap(periodLabel(h.statement_period))} · cierre ${ddmm(h.closing_date)} · vence ${ddmm(h.due_date)} · ${counts} movimientos · deuda ${fmt(h.balances.PYG.balance)}</span>
      ${it.bankNote ? `<p class="muted" style="font-size:13px">${esc(it.bankNote)}</p>` : ""}${recTxt}${unp}${exists}</label>`;
  }).join("") || `<p class="muted">No hay PDF para cargar.</p>`;
  el("importSave").disabled = !pending.some(p => p.selected && !p.error);
}
function saveImport() {
  const chosen = pending.filter(p => p.selected && !p.error);
  if (!chosen.length) return;
  const before = new Set(state.tx.map(t => t.merchant));
  for (const it of chosen) applyStatement(state, it.header, it.rows);
  ui.period = chosen.map(c => c.header.statement_period).sort().pop();
  ui.card = null; saveUi();
  const v = monthView(state, ui.period);
  const unc = new Set(v.tx.filter(t => t.cat === UNCATEGORIZED && !before.has(t.merchant)).map(t => t.merchant)).size;
  const bad = chosen.filter(c => !c.rec.ok).length;
  pending = [];
  commit(`${chosen.length === 1 ? "Extracto guardado" : chosen.length + " extractos guardados"}${bad ? `, ${bad} sin conciliar` : ""}${unc ? `. ${unc} comercio${unc > 1 ? "s" : ""} sin clasificar` : ""}.`);
}

// ---------- category edits
function saveEdit(x, cat, scope, all, recurring, pattern) {
  if (all) {
    const ri = state.rules.findIndex(r => r.pattern.toUpperCase() === pattern.toUpperCase() && (r.amount === null || r.amount === undefined || r.amount === ""));
    const rule = { pattern, category: cat, recurring, scope: scope === "personal" ? "" : scope, amount: null, user: true };
    if (ri >= 0) state.rules.splice(ri, 1);
    state.rules.unshift(rule);                      // new rules go on top: most specific first
    delete state.overrides[x.key];
    const n = state.tx.filter(t => String(t.merchant).toUpperCase().startsWith(pattern.toUpperCase())).length;
    commit(`Regla guardada: ${n} movimiento${n === 1 ? " de \"" + pattern + "…\" pasa" : "s de \"" + pattern + "…\" pasan"} a ${cat}.`);
  } else {
    state.overrides[x.key] = { category: cat, scope };
    commit(`${x.merchant} pasa a ${cat}.`);
  }
}

// ---------- rules dialog
function renderRules() {
  el("rulesList").innerHTML = state.rules.map((r, i) => `<div class="rule"><span><b>${esc(r.pattern)}</b> → ${esc(r.category)}
      <small>${[r.recurring ? "recurrente" : "", r.scope ? r.scope : "", r.amount ? `solo Gs. ${fmt(r.amount)}` : ""].filter(Boolean).join(" · ")}</small></span>
      <button type="button" class="btn small" data-rule-del="${i}" aria-label="Quitar regla ${esc(r.pattern)}">Quitar</button></div>`).join("")
    || `<p class="muted">No hay reglas. Se crean al cambiar la categoría de un comercio con "Aplicar a todo".</p>`;
}

// ---------- card settings
let cardEditing = null;
function openCard(id) {
  cardEditing = id; const c = state.cards[id];
  el("dlgCardTitle").textContent = `${c.bankName} ···${c.last4}`;
  el("cardBudget").value = c.monthly_budget ? fmt(c.monthly_budget) : "";
  el("cardDelete").textContent = `Borrar ${periodLabel(ui.period)} de esta tarjeta`;
  el("dlgCard").showModal();
}

// ---------- backup and CSV
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportCsv() {
  const v = ui.view; if (!v) return;
  const q = s => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const lines = [["fecha", "banco", "tarjeta", "comercio", "detalle", "categoria", "tipo", "monto_gs", "monto_usd", "cuota", "ambito"].join(",")];
  for (const t of v.tx) lines.push([t.date, cardOf(t.card_id).bankName, cardOf(t.card_id).last4, t.merchant, t.description, t.cat, TYPE_ES[t.type] || t.type, t.amount, t.amount_orig ?? "", t.installment, t.scope].map(q).join(","));
  download(`movimientos-${v.period}.csv`, "\ufeff" + lines.join("\r\n"), "text/csv;charset=utf-8");
}
async function restore(file) {
  let obj;
  try { obj = JSON.parse(await file.text()); } catch { toast("El archivo no es un respaldo válido (no es JSON)."); return; }
  const errs = validateBackup(obj);
  if (errs.length) { toast(`No se importó: ${errs[0]}.`); return; }
  const s = obj.state;
  const ok = await confirmDlg("Importar respaldo", `El respaldo tiene ${Object.keys(s.cards).length} tarjetas, ${s.statements.length} extractos y ${s.tx.length} movimientos. Reemplaza todo lo que hay en este dispositivo.`, "Reemplazar");
  if (!ok) return;
  state = { ...emptyState(), ...s };
  ui.period = null; ui.card = null;
  el("dlgData").open && el("dlgData").close();
  commit("Respaldo importado.");
}
function dataSummary() {
  el("appVersion").textContent = `Versión de la app: ${APP_VERSION}`;
  const n = state.tx.length, st = state.statements.length;
  el("dataSummary").textContent = n ? `${Object.keys(state.cards).length} tarjetas, ${st} extractos, ${n} movimientos, ${state.rules.length} reglas de comercio. Guardados solo en este dispositivo${state.updatedAt ? `, última modificación ${new Date(state.updatedAt).toLocaleString("es-PY")}` : ""}.` : "Todavía no hay datos en este dispositivo.";
}

// ---------- events
function wire() {
  el("btnImport").onclick = () => el("pdfInput").click();
  document.querySelectorAll('[data-act="import"]').forEach(b => b.onclick = () => el("pdfInput").click());
  document.querySelectorAll('[data-act="restore"]').forEach(b => b.onclick = () => el("backupInput").click());
  el("pdfInput").onchange = e => { const f = e.target.files; if (f?.length) importFiles(f); e.target.value = ""; };
  el("backupInput").onchange = e => { const f = e.target.files?.[0]; if (f) restore(f); e.target.value = ""; };
  el("importList").addEventListener("change", e => {
    const i = e.target.dataset.pick; if (i !== undefined) { pending[i].selected = e.target.checked; renderImportList(); return; }
    const b = e.target.dataset.bank;
    if (b !== undefined && e.target.value) {
      const it = pending[b];
      try { fillItem(it, it.text, e.target.value); } catch (err) { it.error = err.message; it.needsBank = false; }
      renderImportList();
    }
  });
  el("importForm").addEventListener("submit", e => { e.preventDefault(); el("dlgImport").close(); saveImport(); });
  document.querySelectorAll("dialog [data-close]").forEach(b => b.onclick = () => b.closest("dialog").close());

  // drag and drop PDFs on desktop
  const zone = document.body;
  zone.addEventListener("dragover", e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === "file")) { e.preventDefault(); el("drop").classList.add("drop"); } });
  zone.addEventListener("dragleave", e => { if (e.target === zone || !zone.contains(e.relatedTarget)) el("drop").classList.remove("drop"); });
  zone.addEventListener("drop", e => { e.preventDefault(); el("drop").classList.remove("drop"); if (e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files); });

  el("month").onchange = e => { ui.period = e.target.value; ui.editing = null; saveUi(); history.replaceState(null, "", "#" + ui.period); render(); };
  document.querySelectorAll("[data-scope]").forEach(b => b.onclick = () => { ui.scope = b.dataset.scope; saveUi(); render(); });
  el("cards").addEventListener("click", e => {
    const s = e.target.closest("[data-cardset]"); if (s) { openCard(s.dataset.cardset); return; }
    const b = e.target.closest("[data-card]"); if (!b) return;
    ui.card = ui.card === b.dataset.card ? null : b.dataset.card; render();
  });
  el("clearCard").onclick = () => { ui.card = null; render(); };
  el("alerts").addEventListener("click", e => {
    const d = e.target.closest("[data-dismiss]");
    if (d) { state.dismissed = [...new Set([...(state.dismissed || []), d.dataset.dismiss])]; commit("Marcada como revisada."); return; }
    if (e.target.id === "undismiss") { const ids = new Set(ui.view.dismissedIds); state.dismissed = state.dismissed.filter(x => !ids.has(x)); commit(); }
  });
  ["q", "fcat", "ftype"].forEach(id => el(id).addEventListener("input", () => renderTable(ui.view)));
  document.querySelectorAll("[data-sort]").forEach(b => b.onclick = () => { const k = b.dataset.sort; ui.sort = { k, dir: ui.sort.k === k ? -ui.sort.dir : -1 }; renderTable(ui.view); });

  el("rows").addEventListener("click", e => {
    const b = e.target.closest("[data-edit]");
    if (b) { ui.editing = ui.editing === b.dataset.edit ? null : b.dataset.edit; renderTable(ui.view); el("edCat")?.focus(); return; }
    const a = e.target.closest("[data-ed]"); if (!a) return;
    const x = ui.view.tx.find(t => t.key === ui.editing); if (!x) return;
    ui.editing = null;
    if (a.dataset.ed === "cancel") renderTable(ui.view);
    if (a.dataset.ed === "undo") { delete state.overrides[x.key]; commit(`${x.merchant} vuelve a su categoría original.`); }
    if (a.dataset.ed === "unrule") { const ri = exactRule(x); if (ri >= 0) { const r = state.rules.splice(ri, 1)[0]; commit(`Regla "${r.pattern}" quitada.`); } }
  });
  el("rows").addEventListener("change", e => { if (e.target.id === "edCat") { el("edNew").hidden = e.target.value !== "__new"; if (!el("edNew").hidden) el("edNew").focus(); } });
  el("rows").addEventListener("submit", e => {
    e.preventDefault();
    const x = ui.view.tx.find(t => t.key === ui.editing); if (!x) return;
    let cat = el("edCat").value;
    if (cat === "__new") cat = el("edNew").value.trim().toLowerCase();
    if (!cat) { toast("Elegí o escribí una categoría."); return; }
    const scope = el("edScope").value, all = el("edAll").checked, rec = el("edRec").checked;
    const pat = el("edPat").value.trim();
    if (all && (pat.length < 3 || !String(x.merchant).toUpperCase().startsWith(pat.toUpperCase()))) {
      toast(`El texto de la regla tiene que tener al menos 3 letras y ser el inicio de "${x.merchant}".`); return;
    }
    ui.editing = null;
    saveEdit(x, cat, scope, all, rec, pat);
  });
  el("rows").addEventListener("keydown", e => { if (e.key === "Escape" && ui.editing) { ui.editing = null; renderTable(ui.view); } });

  el("btnRules").onclick = () => { renderRules(); el("dlgRules").showModal(); };
  el("rulesList").addEventListener("click", e => {
    const b = e.target.closest("[data-rule-del]"); if (!b) return;
    const r = state.rules.splice(Number(b.dataset.ruleDel), 1)[0];
    commit(`Regla ${r.pattern} quitada.`); renderRules();
  });

  el("cardForm").addEventListener("submit", e => {
    e.preventDefault();
    const raw = el("cardBudget").value.replace(/\D/g, "");
    state.cards[cardEditing].monthly_budget = raw ? Number(raw) : null;
    el("dlgCard").close(); commit(raw ? `Presupuesto de ${fmt(Number(raw))} guardado.` : "Presupuesto quitado.");
  });
  el("cardDelete").onclick = async () => {
    const id = cardEditing, c = state.cards[id];
    el("dlgCard").close();
    const ok = await confirmDlg("Borrar mes", `Se borran el extracto y los movimientos de ${c.bankName} ···${c.last4} de ${periodLabel(ui.period)} en este dispositivo.`, "Borrar");
    if (!ok) return;
    state.statements = state.statements.filter(s => !(s.card_id === id && s.period === ui.period));
    state.tx = state.tx.filter(t => !(t.card_id === id && t.period === ui.period));
    commit("Mes borrado.");
  };

  el("btnData").onclick = () => { dataSummary(); el("dlgData").showModal(); };
  el("btnExport").onclick = () => {
    if (!state.tx.length) { toast("No hay datos para respaldar."); return; }
    download(`control-tarjetas-respaldo-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(toBackup(state)), "application/json");
    toast("Respaldo exportado. Guardalo en un lugar privado.");
  };
  el("btnRestore").onclick = () => el("backupInput").click();
  el("btnCsv").onclick = exportCsv;
  el("btnWipe").onclick = async () => {
    el("dlgData").close();
    const ok = await confirmDlg("Borrar todos los datos", "Se eliminan tarjetas, extractos, movimientos, reglas y ediciones de este dispositivo. No se puede deshacer.", "Borrar todo");
    if (!ok) return;
    state = emptyState(); ui.period = null; ui.card = null;
    commit("Datos borrados de este dispositivo.");
  };
  window.addEventListener("hashchange", () => { const h = location.hash.slice(1); if (periods(state).includes(h)) { ui.period = h; render(); } });
}

// ---------- zoom: 60% to 160% in 10% steps, per device (not part of the backup)
const ZOOM_MIN = 60, ZOOM_MAX = 160, ZOOM_STEP = 10;
let zoom = 100;
try { const z = Number(localStorage.getItem("ctl-zoom")); if (z >= ZOOM_MIN && z <= ZOOM_MAX) zoom = z; } catch {}
function applyZoom() {
  document.body.style.zoom = zoom === 100 ? "" : String(zoom / 100);
  el("zoomVal").textContent = `${zoom}%`;
  document.querySelector('[data-zoom="-1"]').disabled = zoom <= ZOOM_MIN;
  document.querySelector('[data-zoom="1"]').disabled = zoom >= ZOOM_MAX;
  try { localStorage.setItem("ctl-zoom", String(zoom)); } catch {}
}
function setZoom(dir) {
  zoom = dir === 0 ? 100 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom + dir * ZOOM_STEP));
  applyZoom();
}

// ---------- start
async function start() {
  wire();
  document.querySelectorAll("[data-zoom]").forEach(b => b.onclick = () => setZoom(Number(b.dataset.zoom)));
  applyZoom();
  try { state = await load(); }
  catch (e) { toast("Este navegador no permite guardar datos: la app funciona, pero se pierde todo al cerrar."); console.error(e); }
  const h = location.hash.slice(1);
  let saved = null; try { saved = JSON.parse(localStorage.getItem("ctl-ui") || "{}").period; } catch {}
  ui.period = periods(state).includes(h) ? h : saved;
  render();
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }   // new version took over: load it once
    });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => reg.update()).catch(() => {});
  }
}
start();
