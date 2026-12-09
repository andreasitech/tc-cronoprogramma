// Gantt in SVG: una riga per attività, barre per durata, percorso critico evidenziato.
import type { Activity, Schedule } from "./schedule";
import { workday } from "./schedule";

export const GROUP_COLORS: Record<string, string> = {
  Strutture: "#0063a3",
  Involucro: "#0e8a7d",
  Impianti: "#e2a400",
  Finiture: "#8a6fc2",
  Generali: "#6b7a87",
};

const ROW = 24, LABEL_W = 230, HEAD = 34;

export function renderGantt(s: Schedule, day: number | null, onRow: (a: Activity) => void): SVGSVGElement {
  const pxDay = Math.max(6, Math.min(22, 900 / Math.max(1, s.totalDays)));
  const w = LABEL_W + s.totalDays * pxDay + 20;
  const h = HEAD + s.activities.length * ROW + 10;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(w));
  svg.setAttribute("height", String(h));
  svg.setAttribute("class", "gantt");
  const el = (tag: string, attrs: Record<string, string | number>, text?: string) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text !== undefined) e.textContent = text;
    svg.appendChild(e);
    return e;
  };

  // settimane: una riga verticale ogni 5 giorni lavorativi, con la data del lunedì
  for (let d = 0; d <= s.totalDays; d += 5) {
    const x = LABEL_W + d * pxDay;
    el("line", { x1: x, x2: x, y1: HEAD - 6, y2: h, class: "grid" });
    if (d < s.totalDays && (pxDay * 5 >= 44 || d % 10 === 0)) {
      el("text", { x: x + 3, y: HEAD - 12, class: "tick" }, workday(s.start, d).toLocaleDateString("it-IT", { day: "2-digit", month: "short" }));
    }
  }

  s.activities.forEach((a, i) => {
    const y = HEAD + i * ROW;
    const row = el("g", { class: "row", "data-id": a.id });
    const add = (tag: string, attrs: Record<string, string | number>, text?: string) => {
      const e = el(tag, attrs, text);
      row.appendChild(e);
      return e;
    };
    add("rect", { x: 0, y, width: w, height: ROW, class: "row-bg" });
    add("text", { x: 6, y: y + 16, class: a.critical ? "label critical" : "label" }, a.label.length > 34 ? a.label.slice(0, 33) + "…" : a.label);
    add("rect", {
      x: LABEL_W + a.es * pxDay, y: y + 5, width: Math.max(2, a.days * pxDay - 1), height: ROW - 10, rx: 2,
      fill: GROUP_COLORS[a.group], class: a.critical ? "bar critical" : "bar",
    });
    const t = add("title", {});
    t.textContent = `${a.label}\n${a.qty.toFixed(1)} ${a.unit} · ${a.days} gg lav.\n${a.start.toLocaleDateString("it-IT")} → ${a.end.toLocaleDateString("it-IT")}${a.critical ? "\nSul percorso critico" : ""}`;
    row.addEventListener("click", () => onRow(a));
  });

  if (day !== null) {
    const x = LABEL_W + day * pxDay;
    el("line", { x1: x, x2: x, y1: HEAD - 6, y2: h, class: "today" });
  }
  return svg;
}
