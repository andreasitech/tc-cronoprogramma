import "./style.css";
import "./crono.css";
import * as WorkspaceAPI from "trimble-connect-workspace-api";
import { isEmbedded } from "./embed";
import { categoryOf, classSummary, loadBoxes, needBoxes, readModel, toElements, type ModelElement, type Overrides, type RawObject } from "./model";
import { assignSelection, loadSaved, resolveObjects, saveSaved } from "./overrides";
import { buildSchedule, qtyKey, workday, type Activity, type Schedule } from "./schedule";
import { CATEGORIES, catByKey, defaultSettings, GENERIC_PROD, kindOf, KIND_LABEL, UNIT, type QtyKind, type Settings } from "./rules";
import { GROUP_COLORS, renderGantt } from "./gantt";
import { download, toMsProjectXml } from "./export";
import { mockObjects } from "./mock";
import { fromSnapshot, isSnapshot, toSnapshot, type Snapshot } from "./snapshot";
import { localStore, trimbleStore, type SavedVersion, type VersionStore } from "./storage";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");
const dayEl = $<HTMLInputElement>("day");
const setStatus = (msg: string, error = false) => {
  statusEl.textContent = `${msg}  ·  versione ${__BUILD__}`;
  statusEl.classList.toggle("error", error);
};
const fmt = (d: Date) => d.toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "numeric" });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

let api: WorkspaceAPI.WorkspaceAPI | null = null;
let raw: RawObject[] = [];
let elements: ModelElement[] = [];
let unclassified = 0;
const saved = loadSaved();
const ov: Overrides = { classMap: saved.classMap, objects: new Map() };
let schedule: Schedule | null = null;

// ---- versioni salvate ----
let store: VersionStore | null = null;
let versions: SavedVersion[] = [];
/** cosa si sta guardando: una versione salvata (congelata) o la bozza ricalcolata dal modello */
let current: { kind: "saved"; v: SavedVersion; snap: Snapshot } | { kind: "draft" } = { kind: "draft" };
/** ultima versione salvata aperta o salvata: riferimento per il confronto con la bozza */
let reference: { v: SavedVersion; snap: Snapshot } | null = null;
let applyingSnapshot = false;
/** una modifica alle impostazioni trasforma la versione salvata in una bozza da ricalcolare */
function toDraft() {
  if (applyingSnapshot || current.kind === "draft") return;
  current = { kind: "draft" };
}

// token d'accesso inviato da Trimble Connect dopo il consenso
let token = "";
let tokenResolve: (t: string) => void = () => {};
const tokenPromise = new Promise<string>((r) => (tokenResolve = r));
const tokenSource = { get: () => token, wait: () => (token ? Promise.resolve(token) : tokenPromise) };
let simDay: number | null = null;

// ---- impostazioni (salvate nel browser) ----
const KEY = "tc-crono-settings";
function loadSettings(): Settings {
  const d = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Settings> | null;
    if (saved) return { ...d, ...saved, prod: { ...d.prod, ...saved.prod } };
  } catch { /* storage non disponibile */ }
  return d;
}
let settings = loadSettings();
function saveSettings() {
  toDraft();
  try { localStorage.setItem(KEY, JSON.stringify({ prod: settings.prod, curingDays: settings.curingDays, startDate: settings.startDate })); } catch { /* ignora */ }
}
const kOf = (cat: string) => kindOf(settings, cat);
/** lavorazioni a cui è appena stata cambiata l'unità: la produttività va verificata */
const checkProd = new Set<string>();

// quantità corrette a mano, per attività e unità
const QKEY = "tc-crono-quantita";
let manualQty: Record<string, number> = (() => {
  try { return JSON.parse(localStorage.getItem(QKEY) ?? "{}") ?? {}; } catch { return {}; }
})();
function saveManualQty() {
  toDraft();
  try { localStorage.setItem(QKEY, JSON.stringify(manualQty)); } catch { /* ignora */ }
}

// ---- visualizzatore 3D ----
const selectorOf = (acts: Activity[]): WorkspaceAPI.ObjectSelector => {
  const byModel = new Map<string, number[]>();
  for (const a of acts) for (const [m, ids] of a.objects) byModel.set(m, [...(byModel.get(m) ?? []), ...ids]);
  return { modelObjectIds: [...byModel].map(([modelId, objectRuntimeIds]) => ({ modelId, objectRuntimeIds })) };
};

async function selectEstimated() {
  const est = elements.filter((e) => e.estimated);
  if (!est.length) { setStatus("Nessun oggetto con quantità stimata."); return; }
  if (!api) { setStatus(`In modalità demo non c'è un modello: nel visualizzatore 3D verrebbero selezionati ${est.length} oggetti.`); return; }
  const byModel = new Map<string, number[]>();
  for (const e of est) byModel.set(e.modelId, [...(byModel.get(e.modelId) ?? []), e.id]);
  const sel = { modelObjectIds: [...byModel].map(([modelId, objectRuntimeIds]) => ({ modelId, objectRuntimeIds })) };
  await api.viewer.setSelection(sel, "set");
  await api.viewer.setCamera(sel, { animationTime: 600 } as never);
  setStatus(`${est.length} oggetti con quantità stimata selezionati nel modello.`);
}

async function showInModel(a: Activity) {
  if (!api) return;
  const sel = selectorOf([a]);
  await api.viewer.setSelection(sel, "set");
  await api.viewer.setCamera(sel, { animationTime: 600 } as never);
}

let simBusy = false, simPending = false;
async function applySimulation() {
  if (!api || !schedule || simDay === null) return;
  if (simBusy) { simPending = true; return; }
  simBusy = true;
  const d = simDay;
  const done = schedule.activities.filter((a) => a.ef <= d);
  const doing = schedule.activities.filter((a) => a.es <= d && a.ef > d);
  const todo = schedule.activities.filter((a) => a.es > d);
  try {
    if (todo.length) await api.viewer.setObjectState(selectorOf(todo), { visible: false });
    if (done.length) await api.viewer.setObjectState(selectorOf(done), { visible: true, color: "reset" });
    if (doing.length) await api.viewer.setObjectState(selectorOf(doing), { visible: true, color: "#f08c00" });
  } catch (e) { console.error(e); }
  simBusy = false;
  if (simPending) { simPending = false; applySimulation(); }
}

async function resetView() {
  stopPlay();
  simDay = null;
  if (api) await api.viewer.setObjectState(undefined, { visible: "reset", color: "reset" });
  renderAll();
}

// ---- disegno ----
function renderKpis(s: Schedule) {
  const crit = s.activities.filter((a) => a.critical).length;
  const est = s.activities.reduce((n, a) => n + a.estimated, 0);
  const objs = s.activities.reduce((n, a) => n + a.count, 0);
  $("kpis").innerHTML = [
    ["Durata", `${s.totalDays} gg lav.`, `circa ${Math.round(s.totalDays / 21.5 * 10) / 10} mesi`],
    ["Inizio → fine", fmt(s.start), `fine ${fmt(s.end)}`],
    ["Attività", String(s.activities.length), `${crit} sul percorso critico`],
    ["Oggetti del modello", String(objs), `${s.storeys.length} piani${unclassified ? ` · <a href="#" data-goto="classes">${unclassified} non classificati</a>` : ""}`],
    ...(est ? [["Quantità stimate", String(est), `oggetti senza quantità nel modello, stimate dall'ingombro · <a href="#" data-action="select-estimated">selezionali nel 3D</a>`]] : []),
  ].map(([l, v, sub]) => `<div class="kpi"><span class="label">${l}</span><span class="value">${v}</span><span class="sub">${sub}</span></div>`).join("");
}

function renderTable(s: Schedule) {
  const est = s.activities.reduce((n, a) => n + a.estimated, 0);
  $("acts-tools").innerHTML = est
    ? `<button type="button" class="secondary" data-action="select-estimated">Seleziona nel 3D i ${est} oggetti con quantità stimata</button>`
    : "";
  const n = (v: number) => v.toLocaleString("it-IT", { maximumFractionDigits: 1 });
  $("acts").querySelector("tbody")!.innerHTML = s.activities.map((a) => {
    const title = a.manualQty
      ? `Corretta a mano. Dal modello: ${n(a.modelQty)} ${a.unit}`
      : a.estimated ? `${a.estimated} oggetti su ${a.count} con quantità stimata dall'ingombro` : "Dal modello";
    return `<tr data-id="${esc(a.id)}" class="clickable${a.critical ? " critical" : ""}">` +
      `<td><span class="dot" style="background:${GROUP_COLORS[a.group]}"></span>${esc(a.label)}</td>` +
      `<td class="qty${a.manualQty ? " manual" : ""}" title="${esc(title)}">` +
      `<input type="number" min="0" step="any" data-q="${esc(qtyKey(a))}" value="${Math.round(a.qty * 10) / 10}" /> ${a.unit}` +
      (a.manualQty ? ` <button type="button" class="link" data-reset-q="${esc(qtyKey(a))}" title="Torna al valore del modello (${n(a.modelQty)} ${a.unit})">↺</button>`
        : a.estimated ? ' <span class="est">*</span>' : "") +
      `</td><td class="num">${a.days}</td><td>${a.start.toLocaleDateString("it-IT")}</td><td>${a.end.toLocaleDateString("it-IT")}</td></tr>`;
  }).join("");
}

function renderSettings() {
  $<HTMLInputElement>("start").value = settings.startDate;
  $<HTMLInputElement>("curing").value = String(settings.curingDays);
  const used = new Set(elements.map((e) => e.cat));
  const kinds: QtyKind[] = ["volume", "area", "length", "count"];
  $("prod").querySelector("tbody")!.innerHTML = CATEGORIES.map((c) => {
    const p = settings.prod[c.key];
    const k = kOf(c.key);
    return `<tr class="${used.has(c.key) ? "" : "unused"}"><td>${c.label}${used.has(c.key) ? "" : ' <span class="muted small">(non nel modello)</span>'}</td>` +
      `<td><select data-k="${c.key}" data-f="qty">${kinds.map((x) => `<option value="${x}"${x === k ? " selected" : ""}>${KIND_LABEL[x]}${x === c.qty ? "" : ""}</option>`).join("")}</select></td>` +
      `<td class="${checkProd.has(c.key) ? "check" : ""}"><input type="number" min="0.1" step="0.1" data-k="${c.key}" data-f="prod" value="${p.prod}" /> ${UNIT[k]}/giorno` +
      `${checkProd.has(c.key) ? '<span class="small"> verifica</span>' : ""}</td>` +
      `<td><input type="number" min="1" max="20" step="1" data-k="${c.key}" data-f="crews" value="${p.crews}" /></td></tr>`;
  }).join("");
}

function renderAll() {
  if (!elements.length) {
    schedule = null;
    $("kpis").innerHTML = "";
    $("gantt").innerHTML = `<p class="muted">Nessun oggetto assegnato a una lavorazione. Apri la scheda <a href="#" data-goto="classes">Classificazione</a> per assegnare le classi del modello.</p>`;
    $("acts").querySelector("tbody")!.innerHTML = "";
    return;
  }
  schedule = current.kind === "saved" ? fromSnapshot(current.snap, elements) : buildSchedule(elements, settings, manualQty);
  renderVersionBar();
  const s = schedule;
  renderKpis(s);
  dayEl.max = String(s.totalDays);
  if (simDay !== null) dayEl.value = String(simDay);
  $("day-label").textContent = simDay === null ? "Trascina per simulare" : fmt(workday(s.start, Math.min(simDay, Math.max(0, s.totalDays - 1))));
  $("legend").innerHTML = Object.entries(GROUP_COLORS).map(([g, c]) => `<span><span class="dot" style="background:${c}"></span>${g}</span>`).join("") +
    `<span><span class="dot" style="background:#fff;border:2px solid #b3261e"></span>Percorso critico</span><span>Clic su una riga: la mostra nel modello</span>`;
  const g = $("gantt");
  g.replaceChildren(renderGantt(s, simDay, showInModel));
  renderTable(s);
}

// ---- simulazione: riproduzione ----
let timer: number | undefined;
function stopPlay() {
  clearInterval(timer);
  timer = undefined;
  $("play").textContent = "▶ 4D";
}
function setDay(d: number) {
  simDay = d;
  renderAll();
  applySimulation();
}

// ---- classificazione ----
const catOptions = (selected: string, autoLabel?: string) =>
  (autoLabel !== undefined ? `<option value=""${selected === "" ? " selected" : ""}>${esc(autoLabel)}</option>` : "") +
  CATEGORIES.map((c) => `<option value="${c.key}"${selected === c.key ? " selected" : ""}>${c.label}</option>`).join("") +
  `<option value="exclude"${selected === "exclude" ? " selected" : ""}>Escludi dal cronoprogramma</option>`;

function renderClasses() {
  const rows = classSummary(raw, ov);
  $("classes").querySelector("tbody")!.innerHTML = rows.map((r) => {
    const auto = r.auto ? `Automatico: ${catByKey.get(r.auto)!.label}` : "Automatico: non usata";
    const pretty = r.cls.replace(/^IFC/, "Ifc").replace(/^Ifc(.)(.*)$/, (_m, a: string, b: string) => `Ifc${a}${b.toLowerCase()}`);
    return `<tr class="${r.auto || r.mapped ? "" : "unmapped"}"><td><a href="#" data-cls="${esc(r.cls)}" title="Seleziona questi oggetti nel modello">${esc(pretty)}</a></td>` +
      `<td class="num">${r.count}</td><td><select data-cls="${esc(r.cls)}">${catOptions(r.mapped ?? "", auto)}</select></td></tr>`;
  }).join("");
  const manual = ov.objects.size;
  $("manual-info").textContent = manual ? `${manual} oggetti assegnati a mano.` : "";
  $("clear-manual").hidden = !manual && !Object.keys(saved.objects).length;
}

/** Ricalcola dopo un cambio di classificazione: stima le quantità mancanti e ridisegna */
async function reclassify() {
  if (api) {
    const need = needBoxes(raw, ov, kOf);
    if (need.length) await loadBoxes(api, need, setStatus);
  }
  elements = toElements(raw, ov, kOf);
  unclassified = raw.filter((o) => !categoryOf(o, ov) && ov.objects.get(`${o.modelId}:${o.id}`) !== "exclude" && ov.classMap[o.cls] !== "exclude").length;
  console.info("[cronoprogramma] oggetti assegnati", elements.length, "non classificati", unclassified);
  renderSettings();
  renderClasses();
  try { renderAll(); } catch (e) { console.error("[cronoprogramma] calcolo", e); throw new Error(`calcolo del cronoprogramma: ${(e as Error).message}`); }
}

async function selectClassInModel(cls: string) {
  if (!api) return;
  const byModel = new Map<string, number[]>();
  for (const o of raw) if (o.cls === cls) byModel.set(o.modelId, [...(byModel.get(o.modelId) ?? []), o.id]);
  const sel = { modelObjectIds: [...byModel].map(([modelId, objectRuntimeIds]) => ({ modelId, objectRuntimeIds })) };
  await api.viewer.setSelection(sel, "set");
  await api.viewer.setCamera(sel, { animationTime: 600 } as never);
}

function openTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x.dataset.tab === name)));
  document.querySelectorAll<HTMLElement>(".tab").forEach((t) => (t.hidden = t.id !== `tab-${name}`));
}

// ---- versioni: interfaccia ----
const fmtDT = (d: Date) => d.toLocaleString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

function renderVersionBar() {
  const st = $("ver-state");
  if (current.kind === "saved") {
    st.innerHTML = `<span class="badge saved">Versione salvata</span> <strong>${esc(current.v.name)}</strong> <span class="muted">· ${fmtDT(current.v.date)}${current.v.author ? ` · ${esc(current.v.author)}` : ""}</span>`;
  } else {
    let delta = "";
    if (reference && schedule) {
      const d = schedule.totalDays - reference.snap.schedule.totalDays;
      delta = ` <span class="muted">· ${d === 0 ? "stessa durata di" : `${d > 0 ? "+" : ""}${d} gg lav. rispetto a`} «${esc(reference.v.name)}»</span>`;
    }
    st.innerHTML = `<span class="badge draft">Bozza non salvata</span> <span class="muted">ricalcolata dal modello</span>${delta}`;
  }
  const sel = $<HTMLSelectElement>("ver-list");
  sel.innerHTML = `<option value="">${versions.length ? "Apri una versione salvata…" : "Nessuna versione salvata"}</option>` +
    versions.map((v) => `<option value="${esc(v.id)}">${esc(v.name)} · ${fmtDT(v.date)}${v.author ? ` · ${esc(v.author)}` : ""}</option>`).join("") +
    (current.kind === "saved" ? `<option value="__draft">Ricalcola dal modello (bozza)</option>` : "");
  sel.disabled = !store;
  $<HTMLButtonElement>("ver-save").disabled = !store || !schedule;
}

function verInfo(msg: string, error = false, retry = false) {
  const el = $("ver-info");
  el.innerHTML = esc(msg) + (retry ? ' <button type="button" class="link" id="ver-retry">Riprova</button>' : "");
  el.classList.toggle("error", error);
  if (retry) $("ver-retry").addEventListener("click", () => initStore(true));
}

async function initStore(openLatest: boolean) {
  try {
    if (api) {
      verInfo("Collegamento al progetto per le versioni salvate… (se compare, accetta la richiesta di consenso)");
      store = await trimbleStore(api, tokenSource);
    } else {
      store = localStore();
    }
    versions = await store.list();
    verInfo(store.shared ? "Le versioni si salvano nel progetto, cartella «Cronoprogramma»: le vede tutto il team." : "Modalità demo: le versioni restano in questo browser.");
    if (openLatest && versions.length) await openVersion(versions[0].id);
    else renderVersionBar();
  } catch (e) {
    console.error("[cronoprogramma] versioni", e);
    store = null;
    verInfo(`Versioni non disponibili: ${(e as Error).message}`, true, true);
    renderVersionBar();
  }
}

async function openVersion(id: string) {
  if (!store) return;
  const v = versions.find((x) => x.id === id);
  if (!v) return;
  setStatus(`Apertura della versione «${v.name}»…`);
  const snap = await store.load(id);
  if (!isSnapshot(snap)) throw new Error("il file non è una versione del cronoprogramma");
  // si adottano le impostazioni della versione, così un ricalcolo parte dalle stesse basi
  applyingSnapshot = true;
  try {
    settings = { ...defaultSettings(), ...snap.settings, prod: { ...defaultSettings().prod, ...snap.settings.prod } };
    saveSettings();
    manualQty = { ...snap.manualQty };
    saveManualQty();
    saved.classMap = { ...snap.classMap };
    saved.objects = { ...snap.objects };
    ov.classMap = saved.classMap;
    saveSaved(saved);
    ov.objects = await resolveObjects(api, raw, saved);
    current = { kind: "saved", v, snap };
    reference = { v, snap };
    checkProd.clear();
    await reclassify();
  } finally {
    applyingSnapshot = false;
  }
  setStatus(`Versione «${v.name}» aperta. Modificando le impostazioni diventa una bozza da salvare di nuovo.`);
}

async function saveVersion() {
  if (!store || !schedule) return;
  const input = $<HTMLInputElement>("ver-name");
  const name = input.value.trim() || `Versione ${new Date().toLocaleDateString("it-IT")} ${new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}`;
  const btn = $<HTMLButtonElement>("ver-save");
  btn.disabled = true;
  setStatus(`Salvataggio di «${name}»…`);
  try {
    const snap = toSnapshot(name, schedule, settings, manualQty, saved.classMap, saved.objects);
    const v = await store.save(name, snap);
    versions = await store.list().catch(() => [v, ...versions]);
    const listed = versions.find((x) => x.id === v.id) ?? v;
    current = { kind: "saved", v: listed, snap };
    reference = { v: listed, snap };
    input.value = "";
    renderAll();
    setStatus(`Versione «${name}» salvata${store.shared ? " nel progetto, cartella «Cronoprogramma»" : ""}.`);
  } catch (e) {
    console.error("[cronoprogramma] salvataggio", e);
    setStatus(`Salvataggio non riuscito: ${(e as Error).message}`, true);
  } finally {
    btn.disabled = false;
  }
}

// ---- avvio ----
async function load() {
  if (api) {
    setStatus("Lettura del modello…");
    raw = await readModel(api, setStatus);
  } else {
    raw = mockObjects();
  }
  ov.objects = await resolveObjects(api, raw, saved);
  await reclassify();
  if (!elements.length) openTab("classes");
  setStatus(!elements.length ? "Nessun oggetto riconosciuto: assegna le classi del modello nella scheda Classificazione."
    : api ? `Bozza generata da ${elements.length} oggetti. Clicca un'attività per vederla nel modello.`
    : "Modalità demo: edificio di esempio (la pagina non è dentro il visualizzatore 3D di Trimble Connect)");
}

function wire() {
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) =>
    b.addEventListener("click", () => openTab(b.dataset.tab!)));
  document.addEventListener("click", (e) => {
    const go = (e.target as HTMLElement).closest<HTMLElement>("[data-goto]");
    if (go) { e.preventDefault(); openTab(go.dataset.goto!); }
  });

  $("assign-cat").innerHTML = catOptions("murature");
  $("assign").addEventListener("click", async () => {
    if (!api) { setStatus("In modalità demo non c'è un modello da cui selezionare: prova la regola per classe qui sotto."); return; }
    const cat = $<HTMLSelectElement>("assign-cat").value;
    try {
      const n = await assignSelection(api, cat, saved, ov);
      if (n) toDraft();
      if (!n) { setStatus("Nessun oggetto selezionato nel modello: selezionali nel 3D e premi di nuovo."); return; }
      await reclassify();
      setStatus(`${n} oggetti ${cat === "exclude" ? "esclusi dal cronoprogramma" : `assegnati a ${catByKey.get(cat)!.label}`}.`);
    } catch (err) { console.error(err); setStatus(`Errore nell'assegnazione: ${(err as Error).message}`, true); }
  });
  $("clear-manual").addEventListener("click", async () => {
    saved.objects = {};
    ov.objects = new Map();
    saveSaved(saved);
    toDraft();
    await reclassify();
    setStatus("Assegnazioni a mano annullate.");
  });
  $("classes").addEventListener("change", async (e) => {
    const sel = e.target as HTMLSelectElement;
    const cls = sel.dataset.cls;
    if (!cls) return;
    if (sel.value) saved.classMap[cls] = sel.value; else delete saved.classMap[cls];
    ov.classMap = saved.classMap;
    saveSaved(saved);
    toDraft();
    try { await reclassify(); setStatus("Classificazione aggiornata."); }
    catch (err) { console.error(err); setStatus(`Errore: ${(err as Error).message}`, true); }
  });
  $("classes").addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("a[data-cls]");
    if (a) { e.preventDefault(); selectClassInModel(a.dataset.cls!); }
  });

  $("acts").addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("input, button")) return; // modifica della quantità, non selezione
    const id = (e.target as HTMLElement).closest<HTMLElement>("tr[data-id]")?.dataset.id;
    const a = schedule?.activities.find((x) => x.id === id);
    if (a) showInModel(a);
  });

  $("prod").addEventListener("change", async (e) => {
    const i = e.target as HTMLInputElement | HTMLSelectElement;
    const k = i.dataset.k;
    if (!k) return;
    if (i.dataset.f === "qty") {
      // nuova unità: la produttività precedente non ha più senso, si riparte da un valore da verificare
      const kind = i.value as QtyKind;
      const c = catByKey.get(k)!;
      settings.prod[k] = { ...settings.prod[k], qty: kind === c.qty ? undefined : kind, prod: kind === c.qty ? c.prod : GENERIC_PROD[kind] };
      checkProd.add(k);
      saveSettings();
      try { await reclassify(); setStatus(`${c.label}: ora misurata in ${KIND_LABEL[kind]}. Verifica la produttività.`); }
      catch (err) { console.error(err); setStatus(`Errore: ${(err as Error).message}`, true); }
      return;
    }
    const v = Number(i.value);
    if (!(v > 0)) return;
    settings.prod[k] = { ...settings.prod[k], [i.dataset.f!]: v };
    if (i.dataset.f === "prod") checkProd.delete(k);
    saveSettings();
    renderSettings();
    renderAll();
  });
  $("acts").addEventListener("change", (e) => {
    const i = e.target as HTMLInputElement;
    const key = i.dataset.q;
    if (!key) return;
    const v = Number(i.value);
    if (v > 0) manualQty[key] = v; else delete manualQty[key];
    saveManualQty();
    renderAll();
  });
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const reset = t.closest<HTMLElement>("[data-reset-q]");
    if (reset) { e.stopPropagation(); delete manualQty[reset.dataset.resetQ!]; saveManualQty(); renderAll(); return; }
    if (t.closest("[data-action=select-estimated]")) { e.preventDefault(); selectEstimated(); }
  }, true);
  $("start").addEventListener("change", (e) => {
    const v = (e.target as HTMLInputElement).value;
    if (v) { settings.startDate = v; saveSettings(); renderAll(); }
  });
  $("curing").addEventListener("change", (e) => {
    settings.curingDays = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
    saveSettings();
    renderAll();
  });
  $("defaults").addEventListener("click", () => {
    const start = settings.startDate;
    settings = { ...defaultSettings(), startDate: start };
    checkProd.clear();
    saveSettings();
    reclassify().catch((err) => setStatus(`Errore: ${(err as Error).message}`, true));
  });

  dayEl.addEventListener("input", () => { stopPlay(); setDay(Number(dayEl.value)); });
  $("play").addEventListener("click", () => {
    if (timer) return stopPlay();
    if (!schedule) return;
    let d = simDay === null || simDay >= schedule.totalDays ? 0 : simDay;
    $("play").textContent = "❚❚ Pausa";
    const step = Math.max(1, Math.round(schedule.totalDays / 120)); // circa 12 secondi
    timer = window.setInterval(() => {
      d = Math.min(schedule!.totalDays, d + step);
      setDay(d);
      if (d >= schedule!.totalDays) stopPlay();
    }, 100);
  });
  $("reset-view").addEventListener("click", resetView);

  const name = () => `Cronoprogramma_${new Date().toISOString().slice(0, 10)}`;
  $("export-xlsx").addEventListener("click", async () => {
    if (!schedule) return;
    const btn = $<HTMLButtonElement>("export-xlsx");
    btn.disabled = true;
    setStatus("Preparazione del file Excel…");
    try {
      const { toXlsxGantt } = await import("./xlsx");
      const title = current.kind === "saved" ? `Cronoprogramma – ${current.v.name}` : "Cronoprogramma – bozza dal modello";
      const blob = await toXlsxGantt(schedule, settings, title);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${name()}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setStatus("File Excel pronto: foglio Gantt, elenco attività e impostazioni.");
    } catch (e) {
      console.error("[cronoprogramma] excel", e);
      setStatus(`Esportazione Excel non riuscita: ${(e as Error).message}`, true);
    } finally {
      btn.disabled = false;
    }
  });
  $("export-mpp").addEventListener("click", () => schedule && download(toMsProjectXml(schedule, "Cronoprogramma dal modello"), `${name()}.xml`, "application/xml"));
  $("reload").addEventListener("click", () => run());
  $("ver-save").addEventListener("click", saveVersion);
  $("ver-name").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") saveVersion(); });
  $("ver-list").addEventListener("change", async (e) => {
    const sel = e.target as HTMLSelectElement;
    const id = sel.value;
    sel.value = "";
    if (!id) return;
    if (id === "__draft") { current = { kind: "draft" }; renderAll(); setStatus("Bozza ricalcolata dal modello con le impostazioni attuali."); return; }
    try { await openVersion(id); } catch (err) { console.error(err); setStatus(`Apertura non riuscita: ${(err as Error).message}`, true); }
  });
}

async function run() {
  try { await load(); } catch (e) {
    console.error(e);
    setStatus(`Errore: ${(e as Error).message}`, true);
  }
}

/**
 * GitHub Pages fa tenere la pagina in cache fino a 10 minuti: si controlla version.json
 * (sempre fresco grazie al parametro) e, se la build è cambiata, si propone di ricaricare.
 */
async function checkForUpdate() {
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const { build } = (await res.json()) as { build?: string };
    if (!build || build === __BUILD_ID__) return;
    const bar = $("update-bar");
    bar.hidden = false;
    $("update-now").onclick = () => {
      const u = new URL(location.href);
      u.searchParams.set("v", build);
      location.replace(u.toString());
    };
  } catch { /* offline o file assente: nessun avviso */ }
}

async function start() {
  wire();
  checkForUpdate();
  setInterval(checkForUpdate, 5 * 60 * 1000);
  if (isEmbedded()) {
    try {
      api = await WorkspaceAPI.connect(window.parent, ((event: string, args: { data?: unknown }) => {
        if (event === "extension.accessToken" && typeof args?.data === "string") { token = args.data; tokenResolve(token); }
      }) as unknown as WorkspaceAPI.WorkspaceEventCallback, 30000);
    } catch (e) {
      setStatus(`Errore di connessione: ${(e as Error).message}`, true);
      return;
    }
  }
  await run();
  await initStore(true);
}

start();
