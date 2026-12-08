// Salvataggio delle versioni del cronoprogramma come file JSON nel progetto Trimble Connect,
// nella cartella "Cronoprogramma". Ogni salvataggio è un file: nome, data e autore si vedono
// anche dall'elenco file di Trimble Connect. In modalità demo le versioni restano nel browser.
//
// Procedura di caricamento (come nell'SDK ufficiale trimble-connect-sdk):
// POST files/fs/initiate → PUT del contenuto su uploadURL → POST files/fs/commit

import type * as WorkspaceAPI from "trimble-connect-workspace-api";

const FOLDER = "Cronoprogramma";
const PREFIX = "Cronoprogramma - ";

/** URL base della Core API 2.0 per regione del progetto */
const REGION_BASE: Record<string, string> = {
  europe: "https://app21.connect.trimble.com/tc/api/2.0",
  northamerica: "https://app.connect.trimble.com/tc/api/2.0",
  asia: "https://app31.connect.trimble.com/tc/api/2.0",
  australia: "https://app32.connect.trimble.com/tc/api/2.0",
};

export interface SavedVersion {
  id: string; // id del file (o chiave locale in demo)
  name: string; // nome leggibile, senza prefisso ed estensione
  date: Date;
  author: string;
}

export interface VersionStore {
  readonly shared: boolean; // true: salvato nel progetto, visibile al team
  list(): Promise<SavedVersion[]>;
  save(name: string, payload: unknown): Promise<SavedVersion>;
  load(id: string): Promise<unknown>;
}

const fileName = (name: string) => `${PREFIX}${name.replace(/[\\/:*?"<>|]+/g, "-").trim()}.json`;
const shortName = (file: string) => file.replace(PREFIX, "").replace(/\.json$/i, "");
const person = (u?: { firstName?: string; lastName?: string; email?: string }) =>
  [u?.firstName, u?.lastName].filter(Boolean).join(" ") || u?.email || "";

// ---------- Trimble Connect ----------

interface TcItem {
  id: string;
  name: string;
  type: string;
  createdOn?: string;
  modifiedOn?: string;
  createdBy?: { firstName?: string; lastName?: string; email?: string };
  modifiedBy?: { firstName?: string; lastName?: string; email?: string };
}

class TrimbleStore implements VersionStore {
  readonly shared = true;
  private folderId: string | null = null;

  constructor(private base: string, private projectId: string, private token: () => string) {}

  private async req<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token()}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`${method} ${path.split("?")[0]} → ${res.status} ${text.slice(0, 160)}`);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** Cartella "Cronoprogramma" nella radice del progetto; la crea se manca */
  private async folder(): Promise<string> {
    if (this.folderId) return this.folderId;
    const project = await this.req<{ rootId: string }>(`/projects/${this.projectId}`);
    const items = await this.req<TcItem[]>(`/folders/${project.rootId}/items`);
    const found = items.find((i) => i.type === "FOLDER" && i.name === FOLDER);
    if (found) return (this.folderId = found.id);
    try {
      const created = await this.req<TcItem>(`/folders`, "POST", { name: FOLDER, parentId: project.rootId });
      return (this.folderId = created.id);
    } catch (e) {
      console.warn("[cronoprogramma] creazione cartella non riuscita, salvo nella radice", e);
      return (this.folderId = project.rootId);
    }
  }

  async list(): Promise<SavedVersion[]> {
    const items = await this.req<TcItem[]>(`/folders/${await this.folder()}/items`);
    return items
      .filter((i) => i.type === "FILE" && i.name.startsWith(PREFIX) && /\.json$/i.test(i.name))
      .map((i) => ({
        id: i.id,
        name: shortName(i.name),
        date: new Date(i.modifiedOn ?? i.createdOn ?? 0),
        author: person(i.modifiedBy ?? i.createdBy),
      }))
      .sort((a, b) => b.date.getTime() - a.date.getTime());
  }

  async save(name: string, payload: unknown): Promise<SavedVersion> {
    const parentId = await this.folder();
    const init = await this.req<{ uploadId: string; uploadURL: string }>(`/files/fs/initiate`, "POST", {
      parentId, parentType: "FOLDER", name: fileName(name),
    });
    const put = await fetch(init.uploadURL, { method: "PUT", body: new Blob([JSON.stringify(payload)], { type: "application/json" }) });
    if (!put.ok) throw new Error(`caricamento del contenuto → ${put.status}`);
    const file = await this.req<TcItem>(`/files/fs/commit`, "POST", { uploadId: init.uploadId });
    return { id: file.id, name: shortName(file.name ?? fileName(name)), date: new Date(file.modifiedOn ?? file.createdOn ?? Date.now()), author: person(file.modifiedBy ?? file.createdBy) };
  }

  async load(id: string): Promise<unknown> {
    const { url } = await this.req<{ url: string }>(`/files/fs/${id}/downloadurl`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download della versione → ${res.status}`);
    return res.json();
  }
}

// ---------- Demo: versioni nel browser ----------

class LocalStore implements VersionStore {
  readonly shared = false;
  private key = "tc-crono-versioni-demo";
  private all(): { id: string; name: string; date: string; payload: unknown }[] {
    try { return JSON.parse(localStorage.getItem(this.key) ?? "[]"); } catch { return []; }
  }
  async list() {
    return this.all().map((v) => ({ id: v.id, name: v.name, date: new Date(v.date), author: "tu (demo)" }))
      .sort((a, b) => b.date.getTime() - a.date.getTime());
  }
  async save(name: string, payload: unknown) {
    const v = { id: String(Date.now()), name, date: new Date().toISOString(), payload };
    try { localStorage.setItem(this.key, JSON.stringify([...this.all(), v])); } catch { throw new Error("spazio del browser non disponibile"); }
    return { id: v.id, name, date: new Date(v.date), author: "tu (demo)" };
  }
  async load(id: string) {
    const v = this.all().find((x) => x.id === id);
    if (!v) throw new Error("versione non trovata");
    return v.payload;
  }
}

export function localStore(): VersionStore {
  return new LocalStore();
}

/**
 * Archivio nel progetto Trimble Connect. Chiede il consenso all'uso del token:
 * la prima volta Trimble Connect mostra la richiesta all'utente.
 */
export async function trimbleStore(api: WorkspaceAPI.WorkspaceAPI, tokenSource: { get: () => string; wait: () => Promise<string> }): Promise<VersionStore> {
  const perm = await api.extension.requestPermission("accesstoken");
  if (perm === "denied") throw new Error("consenso negato: senza il token l'estensione non può salvare nel progetto");
  if (perm !== "pending" && perm.length > 20) tokenSource.wait = async () => perm;
  const first = await Promise.race([
    tokenSource.wait(),
    new Promise<string>((_, rej) => setTimeout(() => rej(new Error("nessun token ricevuto: accetta la richiesta di consenso e premi Riprova")), 120000)),
  ]);
  let token = first;
  const project = await api.project.getProject();
  const base = REGION_BASE[(project.location ?? "europe").toLowerCase()] ?? REGION_BASE.europe;
  return new TrimbleStore(base, project.id, () => tokenSource.get() || token);
}
