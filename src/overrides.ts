// Assegnazioni manuali di oggetti e classi alle lavorazioni, salvate nel browser.
// Gli oggetti sono ricordati con il loro GUID IFC: gli id del visualizzatore cambiano a ogni apertura.
import type * as WorkspaceAPI from "trimble-connect-workspace-api";
import type { Overrides, RawObject } from "./model";

const KEY = "tc-crono-classificazione";

export interface Saved {
  classMap: Record<string, string>; // classe IFC → lavorazione | "exclude"
  objects: Record<string, string>; // GUID → lavorazione | "exclude"
}

export function loadSaved(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    if (s && typeof s === "object") return { classMap: s.classMap ?? {}, objects: s.objects ?? {} };
  } catch { /* storage non disponibile */ }
  return { classMap: {}, objects: {} };
}

export function saveSaved(s: Saved) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignora */ }
}

/** Dai GUID salvati agli id del visualizzatore, per i modelli caricati */
export async function resolveObjects(api: WorkspaceAPI.WorkspaceAPI | null, raw: RawObject[], saved: Saved): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const guids = Object.keys(saved.objects);
  if (!guids.length) return out;
  if (!api) { // demo: la chiave è già modelId:id
    for (const [k, v] of Object.entries(saved.objects)) out.set(k, v);
    return out;
  }
  for (const modelId of new Set(raw.map((o) => o.modelId))) {
    try {
      const ids = await api.viewer.convertToObjectRuntimeIds(modelId, guids);
      ids?.forEach((id, i) => {
        if (typeof id === "number" && id >= 0) out.set(`${modelId}:${id}`, saved.objects[guids[i]]);
      });
    } catch (e) { console.warn("[cronoprogramma] GUID", e); }
  }
  return out;
}

/** Assegna gli oggetti selezionati nel modello a una lavorazione. Restituisce quanti erano. */
export async function assignSelection(api: WorkspaceAPI.WorkspaceAPI | null, cat: string, saved: Saved, ov: Overrides, demoIds?: { modelId: string; id: number }[]): Promise<number> {
  let n = 0;
  if (!api) {
    for (const o of demoIds ?? []) {
      const k = `${o.modelId}:${o.id}`;
      saved.objects[k] = cat;
      ov.objects.set(k, cat);
      n++;
    }
  } else {
    const sel = (await api.viewer.getSelection()) ?? [];
    for (const s of sel) {
      const ids = s?.objectRuntimeIds ?? [];
      if (!s?.modelId || !ids.length) continue;
      const guids = await api.viewer.convertToObjectIds(s.modelId, ids);
      ids.forEach((id, i) => {
        ov.objects.set(`${s.modelId}:${id}`, cat);
        if (guids?.[i]) saved.objects[guids[i]] = cat;
        n++;
      });
    }
  }
  saveSaved(saved);
  return n;
}
