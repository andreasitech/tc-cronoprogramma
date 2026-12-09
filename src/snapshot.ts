// Versione salvata del cronoprogramma: date e attività congelate, più tutte le impostazioni
// che l'hanno prodotta, così chi la riapre può anche ricalcolarla dalle stesse basi.
import type { ModelElement } from "./model";
import type { ManualRow } from "./manual/cpm";
import type { Settings } from "./rules";
import { activityId, type Activity, type Schedule } from "./schedule";

export interface Snapshot {
  app: "tc-cronoprogramma";
  format: 1;
  name: string;
  savedAt: string;
  settings: Settings;
  manualQty: Record<string, number>;
  classMap: Record<string, string>;
  objects: Record<string, string>; // GUID → lavorazione | "exclude"
  /** "manuale" se creato con la tabella delle attività, altrimenti generato dal modello */
  source?: "manuale" | "modello";
  /** righe della tabella, per riaprire e modificare un cronoprogramma manuale */
  manual?: ManualRow[];
  schedule: {
    start: string; end: string; totalDays: number; storeys: string[];
    activities: (Omit<Activity, "objects" | "start" | "end"> & { start: string; end: string })[];
  };
}

export function toSnapshot(name: string, s: Schedule, settings: Settings, manualQty: Record<string, number>,
  classMap: Record<string, string>, objects: Record<string, string>): Snapshot {
  return {
    app: "tc-cronoprogramma", format: 1, name, savedAt: new Date().toISOString(),
    settings, manualQty, classMap, objects,
    schedule: {
      start: s.start.toISOString(), end: s.end.toISOString(), totalDays: s.totalDays, storeys: s.storeys,
      activities: s.activities.map(({ objects: _o, start, end, ...a }) => ({ ...a, start: start.toISOString(), end: end.toISOString() })),
    },
  };
}

export function isSnapshot(x: unknown): x is Snapshot {
  const s = x as Snapshot;
  return !!s && s.app === "tc-cronoprogramma" && s.format === 1 && Array.isArray(s.schedule?.activities);
}

/** Cronoprogramma della versione salvata, con le attività ricollegate agli oggetti del modello aperto */
export function fromSnapshot(snap: Snapshot, elements: ModelElement[]): Schedule {
  const objs = new Map<string, Map<string, number[]>>();
  for (const e of elements) {
    const id = activityId(e.cat, e.storey);
    const m = objs.get(id) ?? new Map<string, number[]>();
    m.set(e.modelId, [...(m.get(e.modelId) ?? []), e.id]);
    objs.set(id, m);
  }
  return {
    start: new Date(snap.schedule.start),
    end: new Date(snap.schedule.end),
    totalDays: snap.schedule.totalDays,
    storeys: snap.schedule.storeys,
    activities: snap.schedule.activities.map((a) => ({
      ...a, start: new Date(a.start), end: new Date(a.end), objects: objs.get(a.id) ?? new Map(),
    })),
  };
}
