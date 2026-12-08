// Dalle quantità del modello a una bozza di cronoprogramma:
// attività per piano e categoria, precedenze costruttive, durate e percorso critico.
import type { ModelElement } from "./model";
import { CATEGORIES, catByKey, kindOf, UNIT, type Group, type Settings } from "./rules";

export interface Activity {
  id: string;
  cat: string;
  label: string;
  group: Group;
  storey: string;
  storeyIdx: number;
  qty: number;
  /** quantità calcolata dal modello, prima di un'eventuale correzione a mano */
  modelQty: number;
  /** true se la quantità è stata scritta a mano */
  manualQty: boolean;
  unit: string;
  estimated: number; // quanti oggetti hanno quantità stimata
  count: number; // oggetti nel modello
  days: number;
  objects: Map<string, number[]>; // modelId → runtime ids
  preds: { id: string; lag: number }[];
  es: number; ef: number; ls: number; lf: number; // giorni lavorativi dall'inizio
  critical: boolean;
  start: Date; end: Date;
}

export interface Schedule {
  activities: Activity[]; // in ordine di inizio
  totalDays: number;
  start: Date;
  end: Date;
  storeys: string[];
}

/** Identificativo dell'attività a cui appartiene un oggetto: fondazioni e coperture sono uniche per l'edificio */
export function activityId(cat: string, storey: string): string {
  return cat === "fondazioni" ? "fondazioni@Edificio" : cat === "coperture" ? "coperture@Copertura" : `${cat}@${storey}`;
}

const STRUCT_STEPS = [["solai"], ["pilastri", "setti"], ["travi"]];

/** Data del giorno lavorativo n (0 = primo giorno), saltando sabato e domenica */
export function workday(start: Date, n: number): Date {
  const d = new Date(start);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) left--;
  }
  return d;
}

/** Chiave di una quantità corretta a mano: attività + unità (se l'unità cambia, la correzione non vale più) */
export const qtyKey = (a: Pick<Activity, "id" | "unit">) => `${a.id}|${a.unit}`;

export function buildSchedule(elements: ModelElement[], s: Settings, manualQty: Record<string, number> = {}): Schedule {
  // piani dal basso verso l'alto
  const zOf = new Map<string, number[]>();
  for (const e of elements) zOf.set(e.storey, [...(zOf.get(e.storey) ?? []), e.storeyZ]);
  const storeys = [...zOf.entries()].map(([n, zs]) => [n, zs.reduce((a, b) => a + b, 0) / zs.length] as const)
    .sort((a, b) => a[1] - b[1]).map(([n]) => n);
  const sIdx = new Map(storeys.map((n, i) => [n, i]));

  // un'attività per piano × categoria; fondazioni e coperture una sola per tutto l'edificio
  const acts = new Map<string, Activity>();
  for (const e of elements) {
    const cat = catByKey.get(e.cat)!;
    const whole = e.cat === "fondazioni" || e.cat === "coperture";
    const storey = whole ? (e.cat === "fondazioni" ? "Edificio" : "Copertura") : e.storey;
    const idx = whole ? (e.cat === "fondazioni" ? -1 : storeys.length) : sIdx.get(e.storey)!;
    const id = `${e.cat}@${storey}`;
    let a = acts.get(id);
    if (!a) {
      a = { id, cat: e.cat, label: whole ? cat.label : `${cat.label} – ${storey}`, group: cat.group, storey, storeyIdx: idx,
        qty: 0, modelQty: 0, manualQty: false, unit: UNIT[kindOf(s, e.cat)], estimated: 0, count: 0, days: 1, objects: new Map(), preds: [],
        es: 0, ef: 0, ls: 0, lf: 0, critical: false, start: new Date(), end: new Date() };
      acts.set(id, a);
    }
    a.qty += e.qty;
    a.count++;
    if (e.estimated) a.estimated++;
    a.objects.set(e.modelId, [...(a.objects.get(e.modelId) ?? []), e.id]);
  }
  const get = (cat: string, i: number) => acts.get(`${cat}@${storeys[i]}`);

  for (const a of acts.values()) {
    a.modelQty = a.qty;
    const m = manualQty[qtyKey(a)];
    if (typeof m === "number" && m > 0) { a.qty = m; a.manualQty = true; }
    const p = s.prod[a.cat] ?? { prod: catByKey.get(a.cat)!.prod, crews: 1 };
    a.days = Math.max(1, Math.ceil(a.qty / (p.prod * Math.max(1, p.crews))));
  }

  const link = (a: Activity | undefined, preds: (Activity | undefined)[], lag = 0) => {
    if (!a) return;
    for (const p of preds) if (p && p !== a && !a.preds.some((x) => x.id === p.id)) a.preds.push({ id: p.id, lag });
  };

  // 1. strutture: fondazioni, poi per ogni piano solaio → pilastri/setti → travi
  const steps: Activity[][] = [];
  const fond = acts.get("fondazioni@Edificio");
  if (fond) steps.push([fond]);
  const lastStructOf: Activity[][] = [];
  storeys.forEach((_, i) => {
    for (const cats of STRUCT_STEPS) {
      const step = cats.map((c) => get(c, i)).filter((x): x is Activity => !!x);
      if (step.length) steps.push(step);
    }
    lastStructOf[i] = steps.at(-1) ?? [];
  });
  for (let k = 1; k < steps.length; k++) {
    const lag = steps[k - 1].some((a) => a.cat === "solai") ? s.curingDays : 0;
    for (const a of steps[k]) link(a, steps[k - 1], lag);
  }
  const structEnd = steps.at(-1) ?? [];

  // 2. il resto, piano per piano
  storeys.forEach((_, i) => {
    const below = lastStructOf[i];
    const slabAbove = get("solai", i + 1);
    const base = slabAbove ? [slabAbove] : below; // si lavora sotto un solaio già gettato
    link(get("scale", i), base);
    link(get("murature", i), base);
    const env = get("murature", i) ? [get("murature", i)] : base;
    link(get("serramenti", i), env);
    link(get("impianti", i), env);
    const fin = [get("impianti", i), get("serramenti", i)].filter(Boolean);
    link(get("finiture", i), fin.length ? fin : env);
    link(get("ringhiere", i), get("finiture", i) ? [get("finiture", i)] : get("scale", i) ? [get("scale", i)] : base);
  });
  link(acts.get("coperture@Copertura"), structEnd);

  // 3. continuità delle squadre: la stessa lavorazione sale di piano in piano
  for (const c of CATEGORIES) {
    let prev: Activity | undefined;
    storeys.forEach((_, i) => {
      const a = get(c.key, i);
      if (a) { if (prev) link(a, [prev]); prev = a; }
    });
  }

  // 4. metodo del percorso critico
  const list = topoSort([...acts.values()]);
  const byId = new Map(list.map((a) => [a.id, a]));
  for (const a of list) {
    a.es = Math.max(0, ...a.preds.map((p) => byId.get(p.id)!.ef + p.lag));
    a.ef = a.es + a.days;
  }
  const total = Math.max(0, ...list.map((a) => a.ef));
  const succ = new Map<string, { a: Activity; lag: number }[]>();
  for (const a of list) for (const p of a.preds) succ.set(p.id, [...(succ.get(p.id) ?? []), { a, lag: p.lag }]);
  for (const a of [...list].reverse()) {
    const ss = succ.get(a.id) ?? [];
    a.lf = ss.length ? Math.min(...ss.map((x) => x.a.ls - x.lag)) : total;
    a.ls = a.lf - a.days;
    a.critical = a.ls - a.es === 0;
  }

  const start = new Date(`${s.startDate}T08:00:00`);
  for (const a of list) {
    a.start = workday(start, a.es);
    a.end = workday(start, a.ef - 1);
  }
  list.sort((a, b) => a.es - b.es || a.storeyIdx - b.storeyIdx);
  return { activities: list, totalDays: total, start: workday(start, 0), end: workday(start, Math.max(0, total - 1)), storeys };
}

function topoSort(acts: Activity[]): Activity[] {
  const byId = new Map(acts.map((a) => [a.id, a]));
  const out: Activity[] = [];
  const state = new Map<string, number>(); // 1 = in visita, 2 = fatto
  const visit = (a: Activity) => {
    if (state.get(a.id) === 2) return;
    if (state.get(a.id) === 1) return; // ciclo: le regole non ne creano, ma non si blocca
    state.set(a.id, 1);
    for (const p of a.preds) visit(byId.get(p.id)!);
    state.set(a.id, 2);
    out.push(a);
  };
  acts.forEach(visit);
  return out;
}
