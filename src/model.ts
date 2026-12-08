// Lettura del modello dal visualizzatore 3D: oggetti, classe IFC, piano e quantità.
import type * as WorkspaceAPI from "trimble-connect-workspace-api";
import { catByKey, classify } from "./rules";

export interface ModelElement {
  modelId: string;
  id: number; // runtime id nel visualizzatore
  cat: string; // chiave categoria
  storey: string;
  storeyZ: number; // quota del piano, per ordinare dal basso
  qty: number; // nell'unità della categoria
  estimated: boolean; // quantità stimata dall'ingombro perché mancante nel modello
}

type Api = WorkspaceAPI.WorkspaceAPI;
type Props = WorkspaceAPI.ObjectProperties;

// codici di WorkspaceAPI PropertyType
const T_LENGTH = 0, T_AREA = 1, T_VOLUME = 2;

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

/** Quantità stimata dall'ingombro (metri) quando il modello non la fornisce */
function fromBox(b: WorkspaceAPI.Box3, kind: string): number {
  const dx = Math.abs(b.max.x - b.min.x), dy = Math.abs(b.max.y - b.min.y), dz = Math.abs(b.max.z - b.min.z);
  if (kind === "volume") return dx * dy * dz;
  if (kind === "area") return dz < Math.max(dx, dy) / 4 ? dx * dy : Math.max(dx, dy) * dz; // orizzontale o verticale
  if (kind === "length") return Math.max(dx, dy, dz);
  return 1;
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

export async function readModel(api: Api, progress: (msg: string) => void): Promise<{ elements: ModelElement[]; unclassified: number }> {
  const models = (await stage("elenco modelli", () => api.viewer.getModels("loaded"))).filter(Boolean);
  if (!models.length) throw new Error("Nessun modello caricato nel visualizzatore: apri un modello e premi Rileggi modello.");
  const nameOf = new Map<string, string>();
  for (const m of models) { nameOf.set(m.id, m.name); if (m.versionId) nameOf.set(m.versionId, m.name); }

  // tutti gli oggetti di tutti i modelli caricati, con l'id di modello che usa il visualizzatore
  const all = (await stage("elenco oggetti", () => api.viewer.getObjects())) ?? [];
  console.info("[cronoprogramma] modelli", models, "gruppi di oggetti", all.map((g) => ({ modelId: g?.modelId, n: g?.objects?.length })));

  const elements: ModelElement[] = [];
  let unclassified = 0;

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

    const missing: { el: ModelElement; kind: string }[] = [];
    for (const p of props) {
      const cat = classify(p.class ?? "", isLoadBearing(p));
      if (!cat) { if (p.class && !/STOREY|BUILDING|SITE|PROJECT|SPACE|OPENING|ANNOTATION|GRID|ZONE/i.test(p.class)) unclassified++; continue; }
      const kind = catByKey.get(cat)!.qty;
      // senza piani nel modello si raggruppa per quota (fasce da 3 m)
      const st = storeyOf.get(p.id) ?? (() => {
        const z = Math.floor((p.position?.z ?? 0) / 3) * 3;
        return { name: `Quota ${z >= 0 ? "+" : ""}${z.toFixed(2)}`, z };
      })();
      const q = kind === "count" ? 1 : findQty(p, kind);
      const el: ModelElement = { modelId, id: p.id, cat, storey: st.name, storeyZ: st.z, qty: q ?? 0, estimated: q === undefined };
      elements.push(el);
      if (q === undefined) missing.push({ el, kind });
    }

    for (const [i, part] of chunks(missing, 400).entries()) {
      progress(`${mName}: stima quantità mancanti ${Math.min((i + 1) * 400, missing.length)} di ${missing.length}`);
      let boxes: WorkspaceAPI.ObjectBoundingBox[] = [];
      try { boxes = (await api.viewer.getObjectBoundingBoxes(modelId, part.map((x) => x.el.id))) ?? []; }
      catch (e) { console.warn("[cronoprogramma] ingombri", e); }
      const boxOf = new Map(boxes.filter((b) => b?.boundingBox).map((b) => [b.id, b.boundingBox]));
      for (const x of part) {
        const b = boxOf.get(x.el.id);
        x.el.qty = b ? fromBox(b, x.kind) : kind1(x.kind);
      }
    }
  }
  return { elements, unclassified };
}

/** Senza quantità né ingombro l'oggetto conta comunque come una unità minima */
const kind1 = (kind: string) => (kind === "volume" ? 0.5 : kind === "area" ? 10 : kind === "length" ? 3 : 1);
