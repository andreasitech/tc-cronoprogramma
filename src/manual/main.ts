// Cronoprogramma creato a mano in Trimble Connect (estensione di progetto, senza modello 3D).
// Le versioni si salvano come quelle generate dal modello: rapportini e avanzamento le leggono uguali.
import "../style.css";
import "../crono.css";
import "./manual.css";
import * as WorkspaceAPI from "trimble-connect-workspace-api";
import { isEmbedded } from "../embed";
import { GROUPS, defaultSettings, type Group } from "../rules";
import type { Schedule } from "../schedule";
import { GROUP_COLORS, renderGantt } from "../gantt";
import { download, toMsProjectXml } from "../export";
import { isSnapshot, toSnapshot, type Snapshot } from "../snapshot";
import { localStore, trimbleStore, type SavedVersion, type VersionStore } from "../storage";
import { CycleError, computeSchedule, exampleRows, newId, parsePreds, predsText, rowsFromActivities, type ManualRow } from "./cpm";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (d: Date) => d.toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "numeric" });
const fmtShort = (d: Date) => d.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit", year: "2-digit" });
const fmtDT = (d: Date) => d.toLocaleString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
function setStatus(msg: string, error = false) {
  $("status").textContent = `${msg}  ·  versione ${__BUILD__}`;
  $("status").classList.toggle("error", error);
}

let api: WorkspaceAPI.WorkspaceAPI | null = null;
let projectKey = "demo";
let rows: ManualRow[] = [];
let startDate = defaultSettings().startDate;
let schedule: Schedule | null = null;
const badPreds = new Map<string, string>(); // riga → testo non valido

// versioni
let store: VersionStore | null = null;
let versions: SavedVersion[] = [];
let current: { v: SavedVersion; snap: Snapshot } | null = null; // versione aperta, se non modificata
let reference: { v: SavedVersion; snap: Snapshot } | null = null;

// token dopo il consenso
let token = "";
let tokenResolve: (t: string) => void = () => {};
const tokenPromise = new Promise<string>((r) => (tokenResolve = r));
const tokenSource = { get: () => token, wait: () => (token ? Promise.resolve(token) : tokenPromise) };

// ---------- bozza nel browser, per non perdere il lavoro prima di salvare ----------
const draftKey = () => `tc-crono-manuale:${projectKey}`;
function keepDraft() {
  try { localStorage.setItem(draftKey(), JSON.stringify({ rows, startDate, savedAt: Date.now() })); } catch { /* ignora */ }
}
function clearDraft() {
  try { localStorage.removeItem(draftKey()); } catch { /* ignora */ }
}
function readDraft(): { rows: ManualRow[]; startDate: string; savedAt: number } | null {
  try { return JSON.parse(localStorage.getItem(draftKey()) ?? "null"); } catch { return null; }
}

/** Ogni modifica: la versione aperta diventa una bozza */
function changed() {
  current = null;
  keepDraft();
  recompute();
}

// ---------- calcolo e disegno ----------
function recompute() {
  try {
    schedule = rows.some((r) => r.name.trim()) ? computeSchedule(rows, startDate) : null;
    renderAll();
    if ($("status").classList.contains("error") && !badPreds.size) setStatus("Collegamenti corretti, cronoprogramma ricalcolato.");
  } catch (e) {
    if (e instanceof CycleError) { setStatus(`Errore nei collegamenti: ${e.message}. Correggi la colonna «Dopo».`, true); return; }
    throw e;
  }
}

function renderKpis() {
  const s = schedule;
  $("kpis").innerHTML = !s ? "" : [
    ["Durata", `${s.totalDays} gg lav.`, `circa ${(s.totalDays / 21.5).toLocaleString("it-IT", { maximumFractionDigits: 1 })} mesi`],
    ["Inizio → fine", fmt(s.start), `fine ${fmt(s.end)}`],
    ["Attività", String(s.activities.length), `${s.activities.filter((a) => a.critical).length} sul percorso critico`],
  ].map(([l, v, sub]) => `<div class="kpi"><span class="label">${l}</span><span class="value">${v}</span><span class="sub">${sub}</span></div>`).join("");
}

function renderTable() {
  // il ridisegno non deve far perdere il campo in cui si sta scrivendo (Tab tra le celle)
  const act = document.activeElement as HTMLInputElement | null;
  const keep = act?.dataset?.f ? { id: act.closest<HTMLElement>("tr[data-id]")?.dataset.id, f: act.dataset.f } : null;
  const byId = new Map(schedule?.activities.map((a) => [a.id, a]) ?? []);
  $("rows").querySelector("tbody")!.innerHTML = rows.map((r, i) => {
    const a = byId.get(r.id);
    return `<tr data-id="${r.id}" class="${a?.critical ? "critical" : ""}">
      <td class="n" title="${a?.critical ? "Sul percorso critico" : ""}">${i + 1}</td>
      <td><input data-f="name" value="${esc(r.name)}" placeholder="Nuova attività" /></td>
      <td><input data-f="zone" value="${esc(r.zone)}" list="dl-zones" class="w-zone" /></td>
      <td><input data-f="work" value="${esc(r.work)}" list="dl-works" class="w-work" /></td>
      <td><select data-f="group">${GROUPS.map((g) => `<option${g === r.group ? " selected" : ""}>${g}</option>`).join("")}</select></td>
      <td><input data-f="qty" type="number" min="0" step="any" value="${r.qty ?? ""}" class="w-num" /></td>
      <td><input data-f="unit" value="${esc(r.unit)}" list="dl-units" class="w-unit" /></td>
      <td><input data-f="days" type="number" min="1" step="1" value="${r.days}" class="w-num" /></td>
      <td><input data-f="preds" value="${esc(badPreds.get(r.id) ?? predsText(r, rows))}" class="w-preds${badPreds.has(r.id) ? " invalid" : ""}" placeholder="es. 3, 4+2" /></td>
      <td class="date">${a ? fmtShort(a.start) : ""}</td>
      <td class="date">${a ? fmtShort(a.end) : ""}</td>
      <td class="row-tools">
        <button type="button" data-act="up" title="Sposta su"${i === 0 ? " disabled" : ""}>↑</button>
        <button type="button" data-act="down" title="Sposta giù"${i === rows.length - 1 ? " disabled" : ""}>↓</button>
        <button type="button" data-act="insert" title="Inserisci un'attività sotto">+</button>
        <button type="button" data-act="del" title="Elimina" class="del">✕</button>
      </td>
    </tr>`;
  }).join("") || `<tr><td colspan="12" class="muted empty">Nessuna attività. Aggiungi la prima, oppure parti da un esempio.</td></tr>`;
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));
  $("dl-works").innerHTML = uniq(rows.map((r) => r.work)).map((w) => `<option value="${esc(w)}">`).join("");
  $("dl-zones").innerHTML = uniq(rows.map((r) => r.zone)).map((w) => `<option value="${esc(w)}">`).join("");
  $("example").hidden = rows.length > 0;
  if (keep?.id) document.querySelector<HTMLElement>(`tr[data-id="${keep.id}"] [data-f="${keep.f}"]`)?.focus();
}

function renderGanttTab() {
  $("legend").innerHTML = Object.entries(GROUP_COLORS).map(([g, c]) => `<span><span class="dot" style="background:${c}"></span>${g}</span>`).join("") +
    `<span><span class="dot" style="background:#fff;border:2px solid #b3261e"></span>Percorso critico</span>`;
  $("gantt").replaceChildren(...(schedule ? [renderGantt(schedule, null, () => {})] : []));
}

function renderVersionBar() {
  const st = $("ver-state");
  if (current) {
    st.innerHTML = `<span class="badge saved">Versione salvata</span> <strong>${esc(current.v.name)}</strong> <span class="muted">· ${fmtDT(current.v.date)}${current.v.author ? ` · ${esc(current.v.author)}` : ""}</span>`;
  } else {
    let delta = "";
    if (reference && schedule) {
      const d = schedule.totalDays - reference.snap.schedule.totalDays;
      delta = ` <span class="muted">· ${d === 0 ? "stessa durata di" : `${d > 0 ? "+" : ""}${d} gg lav. rispetto a`} «${esc(reference.v.name)}»</span>`;
    }
    st.innerHTML = `<span class="badge draft">Bozza non salvata</span>${delta}`;
  }
  $<HTMLSelectElement>("ver-list").innerHTML = `<option value="">${versions.length ? "Apri una versione salvata…" : "Nessuna versione salvata"}</option>` +
    versions.map((v) => `<option value="${esc(v.id)}">${esc(v.name)} · ${fmtDT(v.date)}${v.author ? ` · ${esc(v.author)}` : ""}</option>`).join("");
  $<HTMLSelectElement>("ver-list").disabled = !store;
  $<HTMLButtonElement>("ver-save").disabled = !store || !schedule;
}

function renderAll() {
  $<HTMLInputElement>("start").value = startDate;
  renderKpis();
  renderTable();
  renderGanttTab();
  renderVersionBar();
}

// ---------- modifica della tabella ----------
function onTableChange(e: Event) {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  const id = el.closest<HTMLElement>("tr[data-id]")?.dataset.id;
  const r = rows.find((x) => x.id === id);
  const f = el.dataset.f;
  if (!r || !f) return;
  if (f === "preds") {
    const { preds, bad } = parsePreds(el.value, rows, r.id);
    if (bad.length) {
      badPreds.set(r.id, el.value);
      setStatus(`Riga ${rows.indexOf(r) + 1}: «${bad.join(", ")}» non è un numero di riga valido.`, true);
    } else badPreds.delete(r.id);
    r.preds = preds;
  } else if (f === "qty") r.qty = el.value === "" ? null : Math.max(0, Number(el.value));
  else if (f === "days") r.days = Math.max(1, Math.round(Number(el.value)) || 1);
  else if (f === "group") r.group = el.value as Group;
  else (r as unknown as Record<string, string>)[f] = el.value;
  // una lavorazione nuova eredita la lavorazione dal nome
  if (f === "name" && !r.work) r.work = r.name;
  // si ridisegna dopo che il cursore è passato al campo successivo (Tab), così resta lì
  setTimeout(changed, 0);
}

function blankRow(after?: ManualRow): ManualRow {
  return { id: newId(), name: "", zone: after?.zone ?? "", work: "", group: after?.group ?? "Strutture", qty: null, unit: after?.unit ?? "", days: 5, preds: after ? [{ id: after.id, lag: 0 }] : [] };
}

function onTableClick(e: Event) {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
  const id = btn?.closest<HTMLElement>("tr[data-id]")?.dataset.id;
  const i = rows.findIndex((x) => x.id === id);
  if (!btn || i < 0) return;
  const act = btn.dataset.act;
  if (act === "up" && i > 0) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
  if (act === "down" && i < rows.length - 1) [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]];
  if (act === "insert") rows.splice(i + 1, 0, blankRow(rows[i]));
  if (act === "del") {
    const gone = rows[i];
    rows.splice(i, 1);
    for (const r of rows) r.preds = r.preds.filter((p) => p.id !== gone.id);
    badPreds.delete(gone.id);
  }
  changed();
  if (act === "insert") focusRow(rows[i + 1].id);
}

function focusRow(id: string) {
  document.querySelector<HTMLInputElement>(`tr[data-id="${id}"] input[data-f="name"]`)?.focus();
}

// ---------- versioni ----------
function verInfo(msg: string, error = false) {
  $("ver-info").textContent = msg;
  $("ver-info").classList.toggle("error", error);
}

async function initStore() {
  try {
    if (api) {
      verInfo("Collegamento al progetto… (se compare, accetta la richiesta di consenso)");
      store = await trimbleStore(api, tokenSource);
    } else store = localStore();
    versions = await store.list();
    verInfo(store.shared ? "Le versioni si salvano nel progetto, cartella «Cronoprogramma»: le vedono tutto il team, l'app dei rapportini e la dashboard di avanzamento." : "Modalità demo: le versioni restano in questo browser.");
  } catch (e) {
    console.error(e);
    store = null;
    verInfo(`Versioni non disponibili: ${(e as Error).message}`, true);
  }
}

async function openVersion(id: string) {
  const v = versions.find((x) => x.id === id);
  if (!store || !v) return;
  setStatus(`Apertura di «${v.name}»…`);
  const snap = await store.load(id);
  if (!isSnapshot(snap)) throw new Error("il file non è una versione del cronoprogramma");
  rows = snap.manual?.length ? structuredClone(snap.manual) : rowsFromActivities(snap.schedule.activities);
  startDate = snap.settings?.startDate ?? startDate;
  badPreds.clear();
  current = { v, snap };
  reference = { v, snap };
  clearDraft();
  recompute();
  setStatus(snap.manual?.length || snap.source === "manuale"
    ? `Versione «${v.name}» aperta.`
    : `Versione «${v.name}» aperta: era generata dal modello, ora la modifichi a mano (la simulazione 4D non sarà disponibile per questa versione).`);
}

async function saveVersion() {
  if (!store || !schedule) return;
  if (badPreds.size) { setStatus("Correggi prima la colonna «Dopo» delle righe evidenziate in rosso.", true); return; }
  const input = $<HTMLInputElement>("ver-name");
  const name = input.value.trim() || `Versione ${new Date().toLocaleDateString("it-IT")} ${new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}`;
  setStatus(`Salvataggio di «${name}»…`);
  try {
    const settings = { ...defaultSettings(), startDate };
    const snap: Snapshot = { ...toSnapshot(name, schedule, settings, {}, {}, {}), source: "manuale", manual: rows.filter((r) => r.name.trim()) };
    const v = await store.save(name, snap);
    versions = await store.list().catch(() => [v, ...versions]);
    const listed = versions.find((x) => x.id === v.id) ?? v;
    current = { v: listed, snap };
    reference = { v: listed, snap };
    input.value = "";
    clearDraft();
    renderVersionBar();
    setStatus(`Versione «${name}» salvata${store.shared ? " nel progetto" : ""}. Ora i rapportini possono usarne le attività.`);
  } catch (e) {
    console.error(e);
    setStatus(`Salvataggio non riuscito: ${(e as Error).message}`, true);
  }
}

// ---------- aggiornamenti della pagina ----------
async function checkForUpdate() {
  try {
    const res = await fetch(`../version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const { build } = (await res.json()) as { build?: string };
    if (!build || build === __BUILD_ID__) return;
    $("update-bar").hidden = false;
    $("update-now").onclick = () => { const u = new URL(location.href); u.searchParams.set("v", build); location.replace(u.toString()); };
  } catch { /* nessun avviso */ }
}

// ---------- avvio ----------
async function start() {
  const tbody = $("rows");
  tbody.addEventListener("change", onTableChange);
  tbody.addEventListener("click", onTableClick);
  tbody.addEventListener("keydown", (e) => {
    // Invio sull'ultima riga: nuova attività sotto
    const ev = e as KeyboardEvent;
    const tr = (ev.target as HTMLElement).closest<HTMLElement>("tr[data-id]");
    if (ev.key !== "Enter" || !tr) return;
    (ev.target as HTMLInputElement).blur();
    const i = rows.findIndex((r) => r.id === tr.dataset.id);
    if (i === rows.length - 1 && rows[i].name.trim()) { rows.push(blankRow(rows[i])); changed(); focusRow(rows.at(-1)!.id); }
  });
  $("add-row").onclick = () => { rows.push(blankRow(rows.at(-1))); changed(); focusRow(rows.at(-1)!.id); };
  $("example").onclick = () => { rows = exampleRows(); changed(); };
  $<HTMLInputElement>("start").onchange = (e) => { const v = (e.target as HTMLInputElement).value; if (v) { startDate = v; changed(); } };
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    document.querySelectorAll<HTMLElement>(".tab").forEach((t) => (t.hidden = t.id !== `tab-${b.dataset.tab}`));
  }));
  $("ver-save").onclick = () => saveVersion();
  $("ver-name").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") saveVersion(); });
  $<HTMLSelectElement>("ver-list").onchange = async (e) => {
    const sel = e.target as HTMLSelectElement;
    const id = sel.value;
    sel.value = "";
    if (id) { try { await openVersion(id); } catch (err) { setStatus(`Apertura non riuscita: ${(err as Error).message}`, true); } }
  };
  const name = () => `Cronoprogramma_${new Date().toISOString().slice(0, 10)}`;
  $("export-xlsx").onclick = async () => {
    if (!schedule) return;
    setStatus("Preparazione del file Excel…");
    try {
      const { toXlsxGantt } = await import("../xlsx");
      const blob = await toXlsxGantt(schedule, { ...defaultSettings(), startDate }, current ? `Cronoprogramma – ${current.v.name}` : "Cronoprogramma – bozza");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${name()}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setStatus("File Excel pronto.");
    } catch (e) { setStatus(`Esportazione non riuscita: ${(e as Error).message}`, true); }
  };
  $("export-mpp").onclick = () => schedule && download(toMsProjectXml(schedule, "Cronoprogramma"), `${name()}.xml`, "application/xml");
  checkForUpdate();
  setInterval(checkForUpdate, 5 * 60 * 1000);

  if (isEmbedded()) {
    try {
      api = await WorkspaceAPI.connect(window.parent, ((event: string, args: { data?: unknown }) => {
        if (event === "extension.accessToken" && typeof args?.data === "string") { token = args.data; tokenResolve(token); }
      }) as unknown as WorkspaceAPI.WorkspaceEventCallback, 30000);
      try { await api.ui.setMenu({ title: "Cronoprogramma", icon: new URL("../icon.svg", location.href).href, command: "tc-cronoprogramma" }); } catch { /* ignora */ }
      const p = await api.project.getProject();
      projectKey = p.id;
      $("title").textContent = `Cronoprogramma – ${p.name}`;
    } catch (e) {
      setStatus(`Errore di connessione: ${(e as Error).message}`, true);
      return;
    }
  }

  // si riparte dalla bozza locale se c'è, altrimenti dall'ultima versione salvata
  const draft = readDraft();
  if (draft?.rows?.length) { rows = draft.rows; startDate = draft.startDate || startDate; }
  recompute();
  await initStore();
  if (!draft?.rows?.length && versions.length) {
    try { await openVersion(versions[0].id); } catch (e) { setStatus(`Apertura non riuscita: ${(e as Error).message}`, true); }
  } else {
    renderVersionBar();
    setStatus(rows.length ? "Bozza ripresa da dove l'avevi lasciata." : api ? "Nessuna attività: aggiungi la prima." : "Modalità demo: le versioni restano in questo browser.");
  }
}

start();
