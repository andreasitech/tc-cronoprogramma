import "./style.css";
import "./crono.css";
import * as WorkspaceAPI from "trimble-connect-workspace-api";
import { isEmbedded } from "./embed";
import { categoryOf, classSummary, loadBoxes, needBoxes, readModel, toElements, type ModelElement, type Overrides, type RawObject } from "./model";
import { assignSelection, loadSaved, resolveObjects, saveSaved } from "./overrides";
import { buildSchedule, workday, type Activity, type Schedule } from "./schedule";
import { CATEGORIES, catByKey, defaultSettings, type Settings } from "./rules";
import { GROUP_COLORS, renderGantt } from "./gantt";
import { download, toCsv, toMsProjectXml } from "./export";
import { mockObjects } from "./mock";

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
let simDay: number | null = null;

// ---- impostazioni (salvate nel browser) ----
const KEY = "tc-crono-settings";
function loadSettings(): Settings {
  const d = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Settings> | null;
    if (saved) return { ...d, ...saved, prod: { ...d.prod, ...saved.prod }, startDate: d.startDate };
  } catch { /* storage non disponibile */ }
  return d;
}
let settings = loadSettings();
function saveSettings() {
  try { localStorage.setItem(KEY, JSON.stringify({ prod: settings.prod, curingDays: settings.curingDays })); } catch { /* ignora */ }
}

// ---- visualizzatore 3D ----
const selectorOf = (acts: Activity[]): WorkspaceAPI.ObjectSelector => {
  const byModel = new Map<string, number[]>();
  for (const a of acts) for (const [m, ids] of a.objects) byModel.set(m, [...(byModel.get(m) ?? []), ...ids]);
  return { modelObjectIds: [...byModel].map(([modelId, objectRuntimeIds]) => ({ modelId, objectRuntimeIds })) };
};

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
    ...(est ? [["Quantità stimate", String(est), "oggetti senza quantità nel modello: stimate dall'ingombro"]] : []),
  ].map(([l, v, sub]) => `<div class="kpi"><span class="label">${l}</span><span class="value">${v}</span><span class="sub">${sub}</span></div>`).join("");
}

function renderTable(s: Schedule) {
  $("acts").querySelector("tbody")!.innerHTML = s.activities.map((a) =>
    `<tr data-id="${esc(a.id)}" class="clickable${a.critical ? " critical" : ""}">` +
    `<td><span class="dot" style="background:${GROUP_COLORS[a.group]}"></span>${esc(a.label)}</td>` +
    `<td class="num">${a.qty.toLocaleString("it-IT", { maximumFractionDigits: 1 })} ${a.unit}${a.estimated ? ' <span class="muted" title="Quantità stimata dall\'ingombro per alcuni oggetti">*</span>' : ""}</td>` +
    `<td class="num">${a.days}</td><td>${a.start.toLocaleDateString("it-IT")}</td><td>${a.end.toLocaleDateString("it-IT")}</td></tr>`,
  ).join("");
}

function renderSettings() {
  $<HTMLInputElement>("start").value = settings.startDate;
  $<HTMLInputElement>("curing").value = String(settings.curingDays);
  const used = new Set(elements.map((e) => e.cat));
  $("prod").querySelector("tbody")!.innerHTML = CATEGORIES.map((c) => {
    const p = settings.prod[c.key];
    return `<tr class="${used.has(c.key) ? "" : "unused"}"><td>${c.label}${used.has(c.key) ? "" : ' <span class="muted small">(non nel modello)</span>'}</td>` +
      `<td><input type="number" min="0.1" step="0.1" data-k="${c.key}" data-f="prod" value="${p.prod}" /> ${c.unit}/giorno</td>` +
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
  schedule = buildSchedule(elements, settings);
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
    const need = needBoxes(raw, ov);
    if (need.length) await loadBoxes(api, need, setStatus);
  }
  elements = toElements(raw, ov);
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
      if (!n) { setStatus("Nessun oggetto selezionato nel modello: selezionali nel 3D e premi di nuovo."); return; }
      await reclassify();
      setStatus(`${n} oggetti ${cat === "exclude" ? "esclusi dal cronoprogramma" : `assegnati a ${catByKey.get(cat)!.label}`}.`);
    } catch (err) { console.error(err); setStatus(`Errore nell'assegnazione: ${(err as Error).message}`, true); }
  });
  $("clear-manual").addEventListener("click", async () => {
    saved.objects = {};
    ov.objects = new Map();
    saveSaved(saved);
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
    try { await reclassify(); setStatus("Classificazione aggiornata."); }
    catch (err) { console.error(err); setStatus(`Errore: ${(err as Error).message}`, true); }
  });
  $("classes").addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("a[data-cls]");
    if (a) { e.preventDefault(); selectClassInModel(a.dataset.cls!); }
  });

  $("acts").addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("tr[data-id]")?.dataset.id;
    const a = schedule?.activities.find((x) => x.id === id);
    if (a) showInModel(a);
  });

  $("prod").addEventListener("change", (e) => {
    const i = e.target as HTMLInputElement;
    const v = Number(i.value);
    if (!i.dataset.k || !(v > 0)) return;
    settings.prod[i.dataset.k] = { ...settings.prod[i.dataset.k], [i.dataset.f!]: v };
    saveSettings();
    renderAll();
  });
  $("start").addEventListener("change", (e) => {
    const v = (e.target as HTMLInputElement).value;
    if (v) { settings.startDate = v; renderAll(); }
  });
  $("curing").addEventListener("change", (e) => {
    settings.curingDays = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
    saveSettings();
    renderAll();
  });
  $("defaults").addEventListener("click", () => {
    const start = settings.startDate;
    settings = { ...defaultSettings(), startDate: start };
    saveSettings();
    renderSettings();
    renderAll();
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
  $("export-xlsx").addEventListener("click", () => schedule && download(toCsv(schedule), `${name()}.csv`, "text/csv;charset=utf-8"));
  $("export-mpp").addEventListener("click", () => schedule && download(toMsProjectXml(schedule, "Cronoprogramma dal modello"), `${name()}.xml`, "application/xml"));
  $("reload").addEventListener("click", () => run());
}

async function run() {
  try { await load(); } catch (e) {
    console.error(e);
    setStatus(`Errore: ${(e as Error).message}`, true);
  }
}

async function start() {
  wire();
  if (isEmbedded()) {
    try {
      api = await WorkspaceAPI.connect(window.parent, () => {}, 30000);
    } catch (e) {
      setStatus(`Errore di connessione: ${(e as Error).message}`, true);
      return;
    }
  }
  await run();
}

start();
