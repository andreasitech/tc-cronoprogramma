// Cronoprogramma inserito a mano: le righe della tabella diventano attività con date,
// precedenze e percorso critico, nello stesso formato del cronoprogramma generato dal modello.
import type { Group } from "../rules";
import { workday, type Activity, type Schedule } from "../schedule";

export interface ManualRow {
  id: string; // identificativo stabile, non cambia se la riga si sposta
  name: string;
  zone: string; // piano o zona
  work: string; // lavorazione (raggruppa le produttività nella dashboard di avanzamento)
  group: Group;
  qty: number | null;
  unit: string;
  days: number;
  preds: { id: string; lag: number }[];
}

export const newId = () => `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export const slug = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "altro";

/** "3, 5+2" → predecessori per numero di riga (con eventuale attesa in giorni lavorativi) */
export function parsePreds(text: string, rows: ManualRow[], self: string): { preds: ManualRow["preds"]; bad: string[] } {
  const preds: ManualRow["preds"] = [];
  const bad: string[] = [];
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:\+(\d+))?$/);
    const row = m ? rows[Number(m[1]) - 1] : undefined;
    if (!m || !row || row.id === self) { bad.push(part); continue; }
    if (!preds.some((p) => p.id === row.id)) preds.push({ id: row.id, lag: m[2] ? Number(m[2]) : 0 });
  }
  return { preds, bad };
}

export function predsText(r: ManualRow, rows: ManualRow[]): string {
  return r.preds
    .map((p) => { const i = rows.findIndex((x) => x.id === p.id); return i < 0 ? "" : `${i + 1}${p.lag ? `+${p.lag}` : ""}`; })
    .filter(Boolean).join(", ");
}

export class CycleError extends Error {
  constructor(public rows: string[]) { super(`collegamenti circolari tra: ${rows.join(", ")}`); }
}

export function computeSchedule(rows: ManualRow[], startDate: string): Schedule {
  const valid = rows.filter((r) => r.name.trim());
  const byId = new Map(valid.map((r) => [r.id, r]));

  // ordinamento topologico, con controllo dei cicli
  const order: ManualRow[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (r: ManualRow, path: string[]) => {
    if (state.get(r.id) === 2) return;
    if (state.get(r.id) === 1) throw new CycleError([...path.slice(path.indexOf(r.name)), r.name]);
    state.set(r.id, 1);
    for (const p of r.preds) { const q = byId.get(p.id); if (q) visit(q, [...path, r.name]); }
    state.set(r.id, 2);
    order.push(r);
  };
  valid.forEach((r) => visit(r, []));

  const acts = new Map<string, Activity>();
  for (const r of order) {
    const preds = r.preds.filter((p) => byId.has(p.id));
    const es = Math.max(0, ...preds.map((p) => acts.get(p.id)!.ef + p.lag));
    const days = Math.max(1, Math.round(r.days) || 1);
    acts.set(r.id, {
      id: r.id, cat: slug(r.work || r.name), label: r.zone ? `${r.name} – ${r.zone}` : r.name, group: r.group,
      storey: r.zone || "Generale", storeyIdx: 0, qty: r.qty ?? 0, modelQty: r.qty ?? 0, manualQty: false,
      unit: r.qty != null ? r.unit : "", estimated: 0, count: 0, days, objects: new Map(), preds,
      es, ef: es + days, ls: 0, lf: 0, critical: false, start: new Date(), end: new Date(),
    });
  }
  const list = order.map((r) => acts.get(r.id)!);
  const total = Math.max(0, ...list.map((a) => a.ef));
  const succ = new Map<string, { a: Activity; lag: number }[]>();
  for (const a of list) for (const p of a.preds) succ.set(p.id, [...(succ.get(p.id) ?? []), { a, lag: p.lag }]);
  for (const a of [...list].reverse()) {
    const ss = succ.get(a.id) ?? [];
    a.lf = ss.length ? Math.min(...ss.map((x) => x.a.ls - x.lag)) : total;
    a.ls = a.lf - a.days;
    a.critical = a.ls === a.es;
  }
  const start = new Date(`${startDate}T08:00:00`);
  for (const a of list) {
    a.start = workday(start, a.es);
    a.end = workday(start, a.ef - 1);
  }
  // ordine della tabella, come l'ha scritto l'utente
  const pos = new Map(valid.map((r, i) => [r.id, i]));
  list.sort((a, b) => pos.get(a.id)! - pos.get(b.id)!);
  return { activities: list, totalDays: total, start: workday(start, 0), end: workday(start, Math.max(0, total - 1)), storeys: [...new Set(valid.map((r) => r.zone || "Generale"))] };
}

/** Righe ricavate da una versione salvata senza righe manuali (es. generata dal modello) */
export function rowsFromActivities(acts: { id: string; label: string; storey: string; cat: string; group: string; qty: number; unit: string; days: number; preds: { id: string; lag: number }[] }[]): ManualRow[] {
  return acts.map((a) => ({
    id: a.id,
    name: a.label.split(" – ")[0],
    zone: a.storey === "Edificio" || a.storey === "Copertura" || a.storey === "Generale" ? "" : a.storey,
    work: a.label.split(" – ")[0],
    group: (a.group as Group) ?? "Generali",
    qty: a.qty || null,
    unit: a.unit,
    days: a.days,
    preds: a.preds,
  }));
}

export function exampleRows(): ManualRow[] {
  const r = (name: string, zone: string, work: string, group: Group, qty: number | null, unit: string, days: number): ManualRow =>
    ({ id: newId(), name, zone, work, group, qty, unit, days, preds: [] });
  const rows = [
    r("Allestimento cantiere", "", "Allestimento cantiere", "Generali", null, "", 5),
    r("Scavi", "", "Scavi", "Strutture", 1200, "m³", 8),
    r("Fondazioni", "", "Fondazioni", "Strutture", 156, "m³", 10),
    r("Pilastri", "Piano terra", "Pilastri", "Strutture", 11, "m³", 3),
    r("Solaio", "Piano 1", "Solai", "Strutture", 440, "m²", 8),
    r("Pilastri", "Piano 1", "Pilastri", "Strutture", 11, "m³", 3),
    r("Copertura", "", "Coperture", "Involucro", 450, "m²", 10),
    r("Murature", "Piano terra", "Murature", "Involucro", 400, "m²", 15),
    r("Impianti", "Piano terra", "Impianti", "Impianti", 500, "m", 15),
    r("Finiture", "Piano terra", "Finiture", "Finiture", 420, "m²", 15),
    r("Collaudi e pulizie", "", "Collaudi", "Generali", null, "", 5),
  ];
  const link = (i: number, ...ps: [number, number?][]) => { rows[i].preds = ps.map(([k, lag]) => ({ id: rows[k].id, lag: lag ?? 0 })); };
  link(1, [0]); link(2, [1]); link(3, [2]); link(4, [3]); link(5, [4, 3]); link(6, [5]);
  link(7, [4]); link(8, [7]); link(9, [8]); link(10, [9], [6]);
  return rows;
}
