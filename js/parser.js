// Statement parser for Paraguayan credit-card processors (GNB, FPJ, ueno, Continental, Itaú).
// Port of the skill's parse_statement.py / common.py. Input: the statement's text, one line per
// visual line. Output: {header, rows}. Only the last 4 digits of the card number are kept.

export const SPEND_TYPES = new Set(["purchase", "installment", "cash_advance", "refund"]);
export const FINANCE_TYPES = new Set(["interest", "fee", "tax"]);
const CREDIT_TYPES = new Set(["payment", "refund"]);

const BRANDS = [["MASTERCARD", "MC"], ["VISA", "VISA"], ["AMERICAN EXPRESS", "AMEX"], ["AMEX", "AMEX"],
                ["CABAL", "CABAL"], ["PANAL", "PANAL"], ["BEPSA", "BEPSA"]];
export const BANK_NAMES = { gnb: "GNB", fpj: "FPJ", ueno: "ueno", conti: "Continental", itau: "Itaú" };

// Charges positive, payments and refunds negative, whatever sign the statement printed.
export function signed(amount, type) {
  const a = Math.abs(Number(amount));
  return CREDIT_TYPES.has(type) ? -a : a;
}

// '1.234.567', '1.234,56', '1,234.56', '(1.000)', '1.000-', '1.000 CR'. PYG has no decimals.
export function parseAmount(raw, currency = "PYG") {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (s === "" || s === "-" || s === "--") return null;
  let neg = false;
  if (s.startsWith("(") && s.endsWith(")")) { neg = true; s = s.slice(1, -1); }
  if (s.toUpperCase().endsWith("CR")) { neg = true; s = s.slice(0, -2).trim(); }
  if (s.endsWith("-")) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith("-")) { neg = true; s = s.slice(1); }
  s = s.replace(/[^\d.,]/g, "");
  if (!s) return null;
  const count = (str, ch) => str.split(ch).length - 1;
  if (s.includes(".") && s.includes(",")) {
    const dec = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    const thou = dec === "." ? "," : ".";
    s = s.split(thou).join("").replace(dec, ".");
  } else if (s.includes(",")) {
    s = /,\d{2}$/.test(s) && count(s, ",") === 1 ? s.replace(",", ".") : s.split(",").join("");
  } else if (s.includes(".")) {
    if (currency.toUpperCase() === "PYG" || !(/\.\d{2}$/.test(s) && count(s, ".") === 1)) s = s.split(".").join("");
  }
  let v = Number(s);
  if (!Number.isFinite(v)) return null;
  if (currency.toUpperCase() === "PYG") v = Math.round(v);
  return neg ? -v : v;
}

export function parseInstallment(text) {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(text || "");
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function ddmmyy(s) {
  const [d, m, y0] = s.split("/").map(Number);
  const y = y0 < 100 ? y0 + 2000 : y0;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function detectBank(text) {
  const t = text.toUpperCase();
  if (t.includes("GNB")) return "gnb";
  if (t.includes("CONTIM") || t.includes("CONTIDESCUENTO") || t.includes("CONTINENTAL")) return "conti";
  if (t.includes("FPJ") || t.includes("PARAGUAYO JAPONESA") || t.includes("PARAGUAYA JAPONESA")) return "fpj";
  if (t.includes("ITAU") || t.includes("ITAÚ")) return "itau";
  if (t.includes("UENO") || t.includes("VISION") || t.includes("VISIÓN")) return "ueno";
  return null;
}

const first = (re, text, group = 1) => { const m = re.exec(text); return m ? m[group] : null; };

const DETAIL_LINE = /^(\d{2}\/\d{2}\/\d{2,4})\s+(\d{2}\/\d{2}\/(?:\d{4}|\d{2}|\d\s\d))\s+(?:(\d+)\s+)?(.+?)\s+(-?[\d.,]+(?:\s?CR)?)$/;
const DETAIL_START = /^(\d{2}\/\d{2}\/\d{2,4})\s+(\d{2}\/\d{2}\/(?:\d{4}|\d{2}|\d\s\d))\s+(?:(\d+)\s+)?(.+?)$/;
const FX_LINE = /LIQ\.\s*MARCA\s+U\$:\s*([\d.,]+)\s+COTIZ\.:\s*([\d.,]+)\s+([\d.,]+)$/i;
const INSTALLMENT = /(?:\bCTA\.?\s*|\bCUOTA\s*|\b)(\d{1,3})\s*\/\s*(\d{1,3})\b/;
const TRAILING_INSTALLMENT = /\s(\d{2})\/(\d{2})$/;
const CARD_NUMBER = /\b(?:\d{4}[ -]?){3}\d{3,7}\b|\b\d{4}[ -]?\d{6}[ -]?\d{5}\b|\b\d{15,19}\b/g;
const FIN_COLS = /\s+(SI|NO|S|N)(\s+\d+%)?$/;
const SECTIONS = {
  "COMPRA LOCAL": "purchase", "COMPRAS LOCALES": "purchase", "COMPRA EXTERIOR": "purchase",
  "COMPRAS EXTERIOR": "purchase", "COMPRAS EN CUOTAS": "installment", "CUOTAS": "installment",
  "PAGOS": "payment", "ADELANTO": "cash_advance", "COSTOS Y COMISIONES": "fee", "COMISIONES": "fee",
  "CARGOS": "fee", "INTERESES": "interest",
};
// Credit line and available: the first of the next 3 lines that holds two money amounts
// (thousands separators required, so a calendar day such as "31" is never taken for the limit).
const MONEY = /\b\d{1,3}(?:\.\d{3})+\b|\b\d{1,3}(?:,\d{3})+\b/g;
function creditLine(text) {
  const i = text.search(/L[IÍ]NEA DE CR[EÉ]DITO DISPONIBLE/i);
  if (i < 0) return [null, null];
  for (const line of text.slice(i).split("\n").slice(1, 4)) {
    const m = line.match(MONEY);
    if (m && m.length >= 2) return [parseAmount(m[0], "PYG"), parseAmount(m[1], "PYG")];
  }
  return [null, null];
}

// Same processor layout as the five known banks, even when the bank's name is not in the text.
export function looksLikeProcessorStatement(text) {
  return /RESUMEN ESTADO FINANCIERO/i.test(text) && /FEC\.\s*OPERACI/i.test(text) && /TARJETA:?\s+[\d*\s]{12,23}/i.test(text);
}
export function cardLast4(text) {
  const m = /TARJETA:?\s+[\d*\s]{12,23}?(\d{4})\s+[A-Za-zÁÉÍÓÚáéíóú]/im.exec(text);
  return m ? m[1] : null;
}

export const mask = text => text.replace(CARD_NUMBER, m => "****" + m.replace(/\D/g, "").slice(-4));

function lineType(section, detail, amount) {
  const d = detail.toUpperCase();
  if (d.includes("REINTEGRO") || d.includes("DEVOLUCION") || d.includes("DEVOLUCIÓN") || d.includes("ANULACION")) return "refund";
  if (d.includes("SU PAGO") || d.includes("PAGO RECIBIDO") || (d.includes("PAGO") && amount < 0 && !d.includes("SERVICIO"))) return "payment";
  if (d.includes("IVA LEY 6380") || d.includes("SERVICIOS DIGI")) return "purchase";
  if (d.includes("IVA")) return "tax";
  if (["INTERES", "INTERÉS", "PUNITORIO", "MORATORIO"].some(k => d.includes(k))) return "interest";
  if (["COMISION", "COMISIÓN", "MANTENIM", "SEGURO", "SEG.", "RENOVACION", "CUOTA ANUAL", "CARGO"].some(k => d.includes(k))) return "fee";
  if (amount < 0) return "refund";
  return section || "purchase";
}

export function parseStatement(text, bankKey = detectBank(text)) {
  if (!bankKey || !BANK_NAMES[bankKey]) throw Object.assign(new Error("No se reconoce el banco del extracto."), { code: "unknown_bank" });
  const bank = bankKey.toUpperCase();

  const cm = /TARJETA:?\s+[\d*\s]{12,23}?(\d{4})\s+([A-Za-zÁÉÍÓÚáéíóú ]+?)\s*$/im.exec(text);
  const last4 = cm ? cm[1] : null;
  const brandFull = cm ? cm[2].trim().toUpperCase() : "";
  const brand = (BRANDS.find(([k]) => brandFull.startsWith(k)) || [null, brandFull.split(" ")[0]])[1];

  const act = /Actual\s+(\d{2}\/\d{2}\/\d{2,4})\s+(\d{2}\/\d{2}\/\d{2,4})/.exec(text);
  const closing = act ? ddmmyy(act[1]) : null, due = act ? ddmmyy(act[2]) : null;
  const period = closing ? closing.slice(0, 7) : null;   // the month of the closing date
  const nxt = /Pr[oó]ximo\s+(\d{2}\/\d{2}\/\d{2,4})\s+(\d{2}\/\d{2}\/\d{2,4})/.exec(text);
  const amt = label => { const v = first(new RegExp(label + String.raw`\s+(-?[\d.,]+)`, "i"), text); return v === null ? null : parseAmount(v, "PYG"); };
  const cardId = last4 ? `${bank}-${brand}-${last4}` : null;
  const [creditLimit, available] = creditLine(text);

  const header = {
    bank: bankKey, bankName: BANK_NAMES[bankKey], brand, brandFull, last4, card_id: cardId,
    statement_period: period, closing_date: closing, due_date: due,
    next_closing_date: nxt ? ddmmyy(nxt[1]) : null, next_due_date: nxt ? ddmmyy(nxt[2]) : null,
    tan: parseAmount(first(/T\.A\.N\.?[^\d]*?([\d.,]+)/, text) || first(/([\d]+,\d{2})\s*\n?\s*T\.A\.N/, text), "USD"),
    credit_line: creditLimit, available,
    summary: {
      prev_balance: amt(String.raw`Deuda Anterior`),
      payments: amt(String.raw`\(-\)\s*Pagos`),
      charges_net: amt(String.raw`Compras? y cargos del mes`),
      period_balance: amt(String.raw`DEUDA TOTAL DEL PERIODO`),
      installments_to_bill: amt(String.raw`Deuda en cuotas a facturar`),
      total_debt: amt(String.raw`\(=\)\s*DEUDA TOTAL(?! DEL)`),
    },
  };
  const fin = /=\s*Gastos Fin\w*cieros\s*\n\s*(\d+)\s+((?:-?[\d.,]+\s+){4}-?[\d.,]+)/i.exec(text);
  if (fin) {
    const v = fin[2].trim().split(/\s+/).map(x => parseAmount(x, "PYG"));
    header.finance_box = { interest: v[0], late_interest_punitive: v[1], iva_fees: v[2], iva_interest: v[3], total_finance: v[4] };
    header.days_overdue = Number(fin[1]);
  }
  const ad = /Pago\s+(M[ií]nimo|Total)\s+ser[aá]\s+debitado/i.exec(text);
  header.auto_debit = ad ? (ad[1].toLowerCase().startsWith("m") ? "minimo" : "total") : null;
  const mp = /(?:P A G O M I N I M O|Pago m[ií]nimo)\s*\n\s*((?:-?[\d.,]+\s+){4}-?[\d.,]+)/i.exec(text);
  if (mp) header.min_payment = parseAmount(mp[1].trim().split(/\s+/).pop(), "PYG");

  const rows = [], unparsed = [];
  let section = null, inDetail = false, pending = null;
  const push = r => rows.push({ card_id: cardId, statement_period: period, category: "", currency: "PYG",
                                amount_orig: null, fx_rate: null, installment: "", ...r });
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (/^P[aá]gina:?\s*\d+\s+SIGUE/i.test(s)) { inDetail = false; continue; }
    if (inDetail && /^\d{15,19}\s/.test(s)) continue;          // cardholder line with full number
    if (pending) {
      const fx = FX_LINE.exec(s);
      if (fx) {
        const detail = pending.detail.replace(FIN_COLS, "").trim();
        push({ date: ddmmyy(pending.op), description: detail, merchant: detail, type: "purchase",
               amount: parseAmount(fx[3], "PYG"), amount_orig: parseAmount(fx[1], "USD"),
               fx_rate: parseAmount(fx[2], "USD"), coupon: pending.coupon || "" });
        pending = null; continue;
      }
      unparsed.push(mask(pending.detail)); pending = null;
    }
    if (/FEC\. OPERACI[OÓ]N/i.test(s)) { inDetail = true; continue; }
    if (!inDetail) continue;
    if (s.startsWith("Días Mora") || s.startsWith("Dias Mora")) { inDetail = false; continue; }
    const up = s.toUpperCase();
    if (SECTIONS[up]) { section = SECTIONS[up]; continue; }
    if (/^[A-ZÁÉÍÓÚÑ ]{4,}$/.test(up) && !DETAIL_LINE.test(s)) {
      if (up.includes("COMPRA") || up.includes("DEBITO") || up.includes("DÉBITO")) section = up.includes("CUOTA") ? "installment" : "purchase";
      else { const hit = Object.entries(SECTIONS).find(([k]) => up.includes(k)); if (hit) section = hit[1]; }
      continue;
    }
    const lm = DETAIL_LINE.exec(s);
    if (!lm) {
      const ds = DETAIL_START.exec(s);
      if (ds) pending = { op: ds[1], coupon: ds[3], detail: ds[4] };
      else if (s) unparsed.push(mask(s));
      continue;
    }
    const [, op, , coupon, rawDetail, rawAmt] = lm;
    const detail = rawDetail.replace(FIN_COLS, "").trim();
    const amount = parseAmount(rawAmt, "PYG");
    let type = lineType(section, detail, amount);
    const inst = INSTALLMENT.exec(detail);
    if (inst && type === "purchase" && (section === "installment" || /\bCTA\.?\s*\d/.test(detail) || TRAILING_INSTALLMENT.test(detail))) type = "installment";
    let merchant = detail.replace(/^(REINTEGRO|DEVOLUCI[OÓ]N|ANULACI[OÓ]N)\s+/i, "").trim()
      .replace(/\s+CTA\.?\s*\d+\/\d+$/, "").replace(TRAILING_INSTALLMENT, "");
    if (detail.toUpperCase().includes("IVA LEY 6380")) merchant = "IVA SERVICIOS DIGITALES";
    push({ date: ddmmyy(op), description: detail, merchant, type, amount,
           installment: inst ? `${Number(inst[1])}/${Number(inst[2])}` : "", coupon: coupon || "" });
  }
  // Interest and VAT often appear only in the finance box, never as detail lines.
  const fb = header.finance_box || {};
  const has = new Set(rows.map(r => r.type));
  const synth = [];
  if (!has.has("interest")) synth.push(["interest", "INTERESES (recuadro gastos financieros)", (fb.interest || 0) + (fb.late_interest_punitive || 0)]);
  if (!has.has("tax")) synth.push(["tax", "IVA S/CARGOS E INTERESES (recuadro gastos financieros)", (fb.iva_fees || 0) + (fb.iva_interest || 0)]);
  for (const [type, description, value] of synth)
    if (value) push({ date: closing, description, merchant: bank, category: "costo financiero", type, amount: value, coupon: "box" });

  header.unparsed_detail_lines = unparsed;
  header.balances = { PYG: { prev_balance: header.summary.prev_balance || 0, balance: header.summary.period_balance || 0 } };
  return { header, rows };
}

// prev_balance + Σ signed amounts must equal the statement balance (tolerance Gs. 1).
export function reconcile(header, rows, tolerance = 1) {
  const b = header.balances.PYG;
  const sum = rows.reduce((a, r) => a + signed(r.amount, r.type), 0);
  const expected = Math.round((b.prev_balance + sum) * 100) / 100;
  const difference = Math.round((b.balance - expected) * 100) / 100;
  return { prev_balance: b.prev_balance, expected, balance: b.balance, difference, ok: Math.abs(difference) <= tolerance, rows: rows.length };
}
