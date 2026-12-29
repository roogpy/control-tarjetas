// Local storage of the whole app state in IndexedDB, on this device only. Nothing is sent anywhere.
import { DEFAULT_RULES } from "./model.js";

const DB = "control-tarjetas", STORE = "kv", KEY = "state";
export const SCHEMA = 1;

export function emptyState() {
  return { schema: SCHEMA, cards: {}, statements: [], tx: [], rules: DEFAULT_RULES.map(r => ({ ...r })),
           overrides: {}, notes: [], dismissed: [], updatedAt: null };
}

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function load() {
  const db = await open();
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE).objectStore(STORE).get(KEY);
    r.onsuccess = () => resolve(r.result ? { ...emptyState(), ...r.result } : emptyState());
    r.onerror = () => reject(r.error);
  });
}

export async function save(state) {
  state.updatedAt = new Date().toISOString();
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, "readwrite");
    t.objectStore(STORE).put(JSON.parse(JSON.stringify(state)), KEY);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

// Ask the browser not to evict the data under storage pressure (best effort).
export async function persist() {
  try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; }
}

// Backup file: the whole state as JSON. Validated before it replaces anything.
export function validateBackup(obj) {
  const errs = [];
  if (!obj || typeof obj !== "object") errs.push("no es un respaldo de esta app");
  else {
    if (obj.app !== "control-tarjetas") errs.push("no es un respaldo de Control de tarjetas");
    const s = obj.state || {};
    if (!s.cards || typeof s.cards !== "object") errs.push("faltan las tarjetas");
    if (!Array.isArray(s.statements)) errs.push("faltan los extractos");
    if (!Array.isArray(s.tx)) errs.push("faltan los movimientos");
    if (!Array.isArray(s.rules)) errs.push("faltan las reglas de comercio");
    for (const t of s.tx || []) {
      if (typeof t.key !== "string" || typeof t.amount !== "number" || !/^\d{4}-\d{2}$/.test(t.period || "")) { errs.push("hay movimientos con datos inválidos"); break; }
    }
  }
  return errs;
}
export function toBackup(state) {
  return { app: "control-tarjetas", version: SCHEMA, exportedAt: new Date().toISOString(), state };
}
