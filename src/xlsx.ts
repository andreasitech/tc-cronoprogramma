// Esportazione in Excel (.xlsx) con un vero Gantt disegnato nelle celle:
// una colonna per giorno lavorativo, barre colorate per gruppo, date vere di Excel.
// La libreria viene caricata solo al momento dell'esportazione.
import type { Schedule } from "./schedule";
import { workday } from "./schedule";
import { CATEGORIES, kindOf, UNIT, type Settings } from "./rules";

const GROUP_FILL: Record<string, string> = {
  Strutture: "FF0063A3",
  Involucro: "FF0E8A7D",
  Impianti: "FFE2A400",
  Finiture: "FF8A6FC2",
  Generali: "FF6B7A87",
};
const HEAD_FILL = "FFE9EEF3";
const WEEK_LINE = "FFB8C4CE";
const CRIT = "FFB3261E";
/** Excel non ha fusi orari: si scrive la data del giorno a mezzanotte UTC, così non slitta */
const xd = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));

export async function toXlsxGantt(s: Schedule, settings: Settings, title: string): Promise<Blob> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Cronoprogramma dal modello";
  wb.created = new Date();

  // ---------- foglio Gantt ----------
  const ws = wb.addWorksheet("Gantt", {
    views: [{ state: "frozen", xSplit: 8, ySplit: 4 }],
    pageSetup: { orientation: "landscape", paperSize: 8 as never /* A3 */, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: "&L&8Bozza generata dal modello&R&8Pagina &P di &N" },
  });

  const info = [
    { header: "N.", width: 5 },
    { header: "Attività", width: 38 },
    { header: "Piano", width: 14 },
    { header: "Quantità", width: 10 },
    { header: "Unità", width: 6 },
    { header: "Gg lav.", width: 7 },
    { header: "Inizio", width: 11 },
    { header: "Fine", width: 11 },
  ];
  const days = s.totalDays;
  // giorni lavorativi lunghi: colonne più strette; oltre un anno una colonna per settimana
  const perWeek = days > 260;
  const nCols = perWeek ? Math.ceil(days / 5) : days;
  const colW = perWeek ? 3.2 : days > 120 ? 2.2 : 3;
  const first = info.length + 1;

  ws.columns = [...info.map((c) => ({ width: c.width })), ...Array.from({ length: nCols }, () => ({ width: colW }))];

  // riga 1: titolo; riga 2: date; riga 3: settimane/giorni; riga 4: intestazioni
  ws.getCell(1, 1).value = title;
  ws.getCell(1, 1).font = { bold: true, size: 14 };
  ws.getCell(2, 1).value = `Inizio ${s.start.toLocaleDateString("it-IT")} · fine ${s.end.toLocaleDateString("it-IT")} · ${days} giorni lavorativi · bordo rosso = percorso critico`;
  ws.getCell(2, 1).font = { size: 9, color: { argb: "FF6B7A87" } };

  const headRow = ws.getRow(4);
  info.forEach((c, i) => {
    const cell = headRow.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, size: 9 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEAD_FILL } };
    cell.alignment = { vertical: "middle", horizontal: i === 1 || i === 2 ? "left" : "center" };
  });

  // intestazione del calendario: mese sopra (riga 3), giorno o settimana sotto (riga 4)
  let monthStart = first, lastMonth = -1;
  for (let k = 0; k < nCols; k++) {
    const d = workday(s.start, perWeek ? k * 5 : k);
    const col = first + k;
    const c4 = headRow.getCell(col);
    c4.value = perWeek ? d.getDate() : d.getDate();
    c4.font = { size: 7, color: { argb: "FF6B7A87" } };
    c4.alignment = { horizontal: "center" };
    c4.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEAD_FILL } };
    if (d.getMonth() !== lastMonth) {
      if (lastMonth !== -1 && col - 1 > monthStart) ws.mergeCells(3, monthStart, 3, col - 1);
      monthStart = col;
      lastMonth = d.getMonth();
      const c3 = ws.getCell(3, col);
      c3.value = d.toLocaleDateString("it-IT", { month: "short", year: "2-digit" });
      c3.font = { bold: true, size: 8 };
    }
  }
  if (nCols - 1 + first > monthStart) ws.mergeCells(3, monthStart, 3, first + nCols - 1);

  // righe delle attività
  s.activities.forEach((a, i) => {
    const r = ws.getRow(5 + i);
    r.height = 15;
    const vals: (string | number | Date)[] = [i + 1, a.label, a.storey, Math.round(a.qty * 10) / 10, a.unit, a.days, xd(a.start), xd(a.end)];
    vals.forEach((v, j) => {
      const c = r.getCell(j + 1);
      c.value = v;
      c.font = { size: 9, bold: j === 1 && a.critical };
      if (v instanceof Date) c.numFmt = "dd/mm/yy";
      if (j === 3) c.numFmt = "#,##0.0";
      c.alignment = { vertical: "middle", horizontal: j === 1 || j === 2 ? "left" : "center" };
    });
    const from = perWeek ? Math.floor(a.es / 5) : a.es;
    const to = perWeek ? Math.ceil(a.ef / 5) - 1 : a.ef - 1;
    for (let k = from; k <= to && k < nCols; k++) {
      const c = r.getCell(first + k);
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GROUP_FILL[a.group] } };
      if (a.critical) c.border = { top: { style: "thin", color: { argb: CRIT } }, bottom: { style: "thin", color: { argb: CRIT } } };
    }
    if (a.critical && to >= from) {
      const l = r.getCell(first + from), rr = r.getCell(first + Math.min(to, nCols - 1));
      l.border = { ...l.border, left: { style: "thin", color: { argb: CRIT } } };
      rr.border = { ...rr.border, right: { style: "thin", color: { argb: CRIT } } };
    }
  });

  // linea leggera a ogni inizio settimana
  if (!perWeek) {
    for (let k = 0; k < nCols; k += 5) {
      for (let row = 4; row < 5 + s.activities.length; row++) {
        const c = ws.getCell(row, first + k);
        c.border = { ...c.border, left: c.border?.left ?? { style: "hair", color: { argb: WEEK_LINE } } };
      }
    }
  }

  // legenda
  const legendRow = 6 + s.activities.length;
  ws.getCell(legendRow, 2).value = "Legenda";
  ws.getCell(legendRow, 2).font = { bold: true, size: 9 };
  Object.entries(GROUP_FILL).forEach(([g, color], i) => {
    const row = legendRow + 1 + i;
    ws.getCell(row, 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } };
    ws.getCell(row, 2).value = g;
    ws.getCell(row, 2).font = { size: 9 };
  });
  ws.pageSetup.printTitlesRow = "3:4";

  // ---------- foglio Attività ----------
  const wa = wb.addWorksheet("Attività", { views: [{ state: "frozen", ySplit: 1 }] });
  const num = new Map(s.activities.map((a, i) => [a.id, i + 1]));
  wa.columns = [
    { header: "N.", key: "n", width: 5 },
    { header: "Attività", key: "label", width: 40 },
    { header: "Piano", key: "storey", width: 14 },
    { header: "Gruppo", key: "group", width: 11 },
    { header: "Quantità", key: "qty", width: 11, style: { numFmt: "#,##0.0" } },
    { header: "Unità", key: "unit", width: 7 },
    { header: "Quantità corretta a mano", key: "manual", width: 12 },
    { header: "Oggetti del modello", key: "count", width: 10 },
    { header: "Durata (gg lav.)", key: "days", width: 10 },
    { header: "Inizio", key: "start", width: 11, style: { numFmt: "dd/mm/yyyy" } },
    { header: "Fine", key: "end", width: 11, style: { numFmt: "dd/mm/yyyy" } },
    { header: "Predecessori", key: "preds", width: 18 },
    { header: "Margine (gg)", key: "float", width: 9 },
    { header: "Critica", key: "crit", width: 8 },
  ];
  s.activities.forEach((a, i) => wa.addRow({
    n: i + 1, label: a.label, storey: a.storey, group: a.group, qty: Math.round(a.qty * 10) / 10, unit: a.unit,
    manual: a.manualQty ? "sì" : "", count: a.count, days: a.days, start: xd(a.start), end: xd(a.end),
    preds: a.preds.map((p) => `${num.get(p.id)}${p.lag ? `+${p.lag}` : ""}`).join(", "),
    float: a.ls - a.es, crit: a.critical ? "sì" : "",
  }));
  wa.getRow(1).font = { bold: true };
  wa.getRow(1).alignment = { wrapText: true, vertical: "middle" };
  wa.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 14 } };

  // ---------- foglio Impostazioni ----------
  const wi = wb.addWorksheet("Impostazioni");
  wi.columns = [{ header: "Lavorazione", width: 28 }, { header: "Misurata in", width: 12 }, { header: "Produttività per squadra al giorno", width: 18 }, { header: "Squadre", width: 9 }];
  for (const c of CATEGORIES) {
    const p = settings.prod[c.key];
    wi.addRow([c.label, UNIT[kindOf(settings, c.key)], p.prod, p.crews]);
  }
  wi.addRow([]);
  wi.addRow(["Inizio lavori", xd(new Date(`${settings.startDate}T12:00:00`))]).getCell(2).numFmt = "dd/mm/yyyy";
  wi.addRow(["Attesa dopo il getto del solaio (gg lav.)", settings.curingDays]);
  wi.addRow(["Calendario", "lunedì–venerdì, festività non considerate"]);
  wi.getRow(1).font = { bold: true };
  wi.getRow(1).alignment = { wrapText: true };

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
