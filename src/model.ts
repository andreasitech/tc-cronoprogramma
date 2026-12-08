// Lettura del modello dal visualizzatore 3D: oggetti, classe IFC, piano e quantità.
// La lettura produce oggetti "grezzi"; la classificazione in lavorazioni avviene dopo,
// così l'utente può correggerla (per classe o oggetto per oggetto) senza rileggere il modello.
import type * as WorkspaceAPI from "trimble-connect-workspace-api";
import { catByKey, classify, type QtyKind } from "./rules";

export type KindOf = (cat: string) => QtyKind;

/** Oggetto del modello, prima di essere assegnato a una lavorazione */
export interface RawObject {
  modelId: string;
  id: number; // runtime id nel visualizzatore
  cls: string; // classe IFC, es. IFCCOLUMN
  loadBearing: boolean;
  storey: string;
  storeyZ: number;
  q: { volume?: number; area?: number; length?: number };
  box?: { dx: number; dy: number; dz: number }; // ingombro in metri, letto solo se serve
}

/** Oggetto assegnato a una lavorazione, con la quantità nell'unità della lavorazione */
export interface ModelElement {
  modelId: string;
  id: number;
  cat: string;
  storey: string;
  storeyZ: number;
  qty: number;
  estimated: boolean; // quantità stimata dall'ingombro perché mancante nel modello
}

/** Assegnazioni scelte dall'utente: "exclude" toglie l'oggetto dal cronoprogramma */
export interface Overrides {
  classMap: Record<string, string>; // classe IFC → lavorazione | "exclude"
  objects: Map<string, string>; // `${modelId}:${runtimeId}` → lavorazione | "exclude"
}

type Api = WorkspaceAPI.WorkspaceAPI;
type Props = WorkspaceAPI.ObjectProperties;

// codici di WorkspaceAPI PropertyType
const T_LENGTH = 0, T_AREA = 1, T_VOLUME = 2;
const NOT_WORK = /STOREY|BUILDING$|^IFCBUILDING$|SITE|PROJECT|SPACE|OPENING|ANNOTATION|GRID|ZONE|GROUP|SYSTEM|ASSEMBLY$/i;

function findQty(p: Props, kind: "volume" | "area" | "length"): number | undefined {
  const type = kind === "volume" ? T_VOLUME : kind === "area" ? T_AREA : T_LENGTH;
  const order =
    kind === "volume" ? [/^NetVolume$/i, /^GrossVolume$/i, /Volume/i]
    : kind === "area" ? [/^NetArea$/i, /^NetSideArea$/i, /^GrossArea$/i, /^GrossSideArea$/i, /Area/i]
    : [/^Length$/i, /Length/i];
  const all = (p.properties ?? []).flatMap((s) => s?.properties ?? []).filter((x) => x && x.type === type);
  for (const re of order) {
    const hit = all.find((x) => re.test(x.name ?? "") && Number(x.value) > 0);
    if (hit) return kind === "length" ? Number(hit.value) / 1000 : Number(hit.value); // lunghezze in mm
  }
  return undefined;
}

function isLoadBearing(p: Props): boolean {
  for (const s of p.properties ?? []) {
    const v = s?.properties?.find((x) => x && /^LoadBearing$/i.test(x.name ?? ""))?.value;
    if (v !== undefined) return v === 1 || v === "1" || String(v).toLowerCase() === "true";
  }
  return false;
}

const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);

/** Esegue una fase e, se fallisce, dice quale nel messaggio d'errore */
async function stage<T>(name: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    console.error(`[cronoprogramma] ${name}`, e);
    throw new Error(`${name}: ${(e as Error)?.message ?? e}`);
  }
}

export async function readModel(api: Api, progress: (msg: string) => void): Promise<RawObject[]> {
  const models = (await stage("elenco modelli", () => api.viewer.getModels("loaded"))).filter(Boolean);
  if (!models.length) throw new Error("Nessun modello caricato nel visualizzatore: apri un modello e premi Rileggi modello.");
  const nameOf = new Map<string, string>();
  for (const m of models) { nameOf.set(m.id, m.name); if (m.versionId) nameOf.set(m.versionId, m.name); }

  const all = (await stage("elenco oggetti", () => api.viewer.getObjects())) ?? [];
  console.info("[cronoprogramma] modelli", models, "gruppi di oggetti", all.map((g) => ({ modelId: g?.modelId, n: g?.objects?.length })));

  const out: RawObject[] = [];
  for (const group of all) {
    if (!group?.modelId || !group.objects?.length) continue;
    const modelId = group.modelId;
    const mName = nameOf.get(modelId) ?? "Modello";
    const ids = group.objects.filter((o) => o && typeof o.id === "number").map((o) => o.id);
    const props: Props[] = [];
    for (const [i, part] of chunks(ids, 400).entries()) {
      progress(`${mName}: lettura proprietà ${Math.min((i + 1) * 400, ids.length)} di ${ids.length}`);
      const res = await stage("lettura proprietà", () => api.viewer.getObjectProperties(modelId, part));
      props.push(...(res ?? []).filter((p): p is Props => !!p && typeof p.id === "number"));
    }

    // piani: oggetti IfcBuildingStorey e i loro contenuti
    const storeyOf = new Map<number, { name: string; z: number }>();
    const storeys = props.filter((p) => /STOREY/i.test(p.class ?? ""));
    const byId = new Map(props.map((p) => [p.id, p]));
    for (const [si, s] of storeys.entries()) {
      let children: WorkspaceAPI.HierarchyEntity[] = [];
      for (const ht of [2, 1]) { // SpatialContainment, poi SpatialHierarchy
        try {
          children = ((await api.viewer.getHierarchyChildren(modelId, [s.id], ht as unknown as WorkspaceAPI.HierarchyType, true)) ?? []).filter(Boolean);
        } catch (e) { console.warn("[cronoprogramma] piani", e); children = []; }
        if (children.length) break;
      }
      const zs = children.map((c) => byId.get(c.id)?.position?.z).filter((z): z is number => typeof z === "number");
      const info = { name: s.product?.name || `Piano ${si + 1}`, z: zs.length ? median(zs) : s.position?.z ?? si };
      for (const c of children) storeyOf.set(c.id, info);
    }

    for (const p of props) {
      const cls = (p.class ?? "").toUpperCase();
      if (!cls || NOT_WORK.test(cls)) continue;
      // senza piani nel modello si raggruppa per quota (fasce da 3 m)
      const st = storeyOf.get(p.id) ?? (() => {
        const z = Math.floor((p.position?.z ?? 0) / 3) * 3;
        return { name: `Quota ${z >= 0 ? "+" : ""}${z.toFixed(2)}`, z };
      })();
      out.push({
        modelId, id: p.id, cls, loadBearing: isLoadBearing(p), storey: st.name, storeyZ: st.z,
        q: { volume: findQty(p, "volume"), area: findQty(p, "area"), length: findQty(p, "length") },
      });
    }
  }
  return out;
}

/** Categoria di un oggetto: scelta a mano > regola per classe > riconoscimento automatico */
export function categoryOf(o: RawObject, ov: Overrides): string | undefined {
  const c = ov.objects.get(`${o.modelId}:${o.id}`) ?? ov.classMap[o.cls] ?? classify(o.cls, o.loadBearing);
  return c && c !== "exclude" && catByKey.has(c) ? c : undefined;
}

/** Oggetti a cui manca la quantità per la loro lavorazione e di cui non si conosce ancora l'ingombro */
export function needBoxes(raw: RawObject[], ov: Overrides, kindOf: KindOf): RawObject[] {
  return raw.filter((o) => {
    if (o.box) return false;
    const cat = categoryOf(o, ov);
    if (!cat) return false;
    const kind = kindOf(cat);
    return kind !== "count" && o.q[kind] === undefined;
  });
}

/** Legge l'ingombro degli oggetti indicati (per stimare le quantità mancanti) */
export async function loadBoxes(api: Api, objs: RawObject[], progress: (msg: string) => void) {
  const byModel = new Map<string, RawObject[]>();
  for (const o of objs) byModel.set(o.modelId, [...(byModel.get(o.modelId) ?? []), o]);
  for (const [modelId, list] of byModel) {
    for (const [i, part] of chunks(list, 400).entries()) {
      progress(`Stima quantità mancanti ${Math.min((i + 1) * 400, list.length)} di ${list.length}`);
      let boxes: WorkspaceAPI.ObjectBoundingBox[] = [];
      try { boxes = (await api.viewer.getObjectBoundingBoxes(modelId, part.map((o) => o.id))) ?? []; }
      catch (e) { console.warn("[cronoprogramma] ingombri", e); }
      const boxOf = new Map(boxes.filter((b) => b?.boundingBox).map((b) => [b.id, b.boundingBox]));
      for (const o of part) {
        const b = boxOf.get(o.id);
        o.box = b
          ? { dx: Math.abs(b.max.x - b.min.x), dy: Math.abs(b.max.y - b.min.y), dz: Math.abs(b.max.z - b.min.z) }
          : { dx: 0, dy: 0, dz: 0 };
      }
    }
  }
}

function fromBox(b: NonNullable<RawObject["box"]>, kind: string): number {
  const { dx, dy, dz } = b;
  if (kind === "volume") return dx * dy * dz;
  if (kind === "area") return dz < Math.max(dx, dy) / 4 ? dx * dy : Math.max(dx, dy) * dz; // orizzontale o verticale
  return Math.max(dx, dy, dz);
}

/** Senza quantità né ingombro l'oggetto conta comunque come una unità minima */
const MINIMAL: Record<string, number> = { volume: 0.5, area: 10, length: 3 };

export function toElements(raw: RawObject[], ov: Overrides, kindOf: KindOf): ModelElement[] {
  const out: ModelElement[] = [];
  for (const o of raw) {
    const cat = categoryOf(o, ov);
    if (!cat) continue;
    const kind = kindOf(cat);
    let qty = kind === "count" ? 1 : o.q[kind];
    const estimated = qty === undefined;
    if (qty === undefined) {
      const b = o.box && fromBox(o.box, kind);
      qty = b && b > 0 ? b : MINIMAL[kind];
    }
    out.push({ modelId: o.modelId, id: o.id, cat, storey: o.storey, storeyZ: o.storeyZ, qty, estimated });
  }
  return out;
}

/** Riepilogo per classe IFC: quanti oggetti e a quale lavorazione vanno */
export function classSummary(raw: RawObject[], ov: Overrides) {
  const m = new Map<string, { cls: string; count: number; auto: string | undefined; mapped: string | undefined }>();
  for (const o of raw) {
    const r = m.get(o.cls) ?? { cls: o.cls, count: 0, auto: classify(o.cls, o.loadBearing), mapped: ov.classMap[o.cls] };
    r.count++;
    if (!r.auto) r.auto = classify(o.cls, o.loadBearing); // es. muri portanti e non nella stessa classe
    m.set(o.cls, r);
  }
  // prima le classi non riconosciute e senza regola, poi le più numerose
  return [...m.values()].sort((a, b) => Number(!!(a.auto || a.mapped)) - Number(!!(b.auto || b.mapped)) || b.count - a.count);
}
