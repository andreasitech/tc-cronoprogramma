// Esportazione del cronoprogramma: CSV per Excel e XML per MS Project.
import type { Schedule } from "./schedule";

const it = (d: Date) => d.toLocaleDateString("it-IT");
const num = (n: number) => n.toLocaleString("it-IT", { maximumFractionDigits: 1, useGrouping: false });

export function toCsv(s: Schedule): string {
  const q = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const ids = new Map(s.activities.map((a, i) => [a.id, i + 1]));
  const head = ["N.", "Attività", "Piano", "Gruppo", "Quantità", "Unità", "Oggetti", "Durata (gg lav.)", "Inizio", "Fine", "Predecessori", "Critica"];
  const rows = s.activities.map((a, i) => [
    String(i + 1), a.label, a.storey, a.group, num(a.qty), a.unit, String(a.count), String(a.days), it(a.start), it(a.end),
    a.preds.map((p) => `${ids.get(p.id)}${p.lag ? `FS+${p.lag}` : ""}`).join(", "), a.critical ? "sì" : "",
  ].map(q).join(";"));
  return "﻿" + [head.join(";"), ...rows].join("\r\n");
}

/** Formato XML di MS Project (MSPDI): si apre con File → Apri in Project. */
export function toMsProjectXml(s: Schedule, name: string): string {
  const esc = (t: string) => t.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  const dt = (d: Date, h: number) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00`;
  const uid = new Map(s.activities.map((a, i) => [a.id, i + 1]));
  const tasks = s.activities.map((a, i) => `
    <Task>
      <UID>${i + 1}</UID><ID>${i + 1}</ID><Name>${esc(a.label)}</Name><Type>0</Type><OutlineLevel>1</OutlineLevel>
      <Start>${dt(a.start, 8)}</Start><Finish>${dt(a.end, 17)}</Finish>
      <Duration>PT${a.days * 8}H0M0S</Duration><DurationFormat>7</DurationFormat>
      <Manual>0</Manual><ConstraintType>0</ConstraintType>
      <Notes>${esc(`${num(a.qty)} ${a.unit}, ${a.count} oggetti del modello`)}</Notes>${a.preds.map((p) => `
      <PredecessorLink><PredecessorUID>${uid.get(p.id)}</PredecessorUID><Type>1</Type><LinkLag>${p.lag * 8 * 600}</LinkLag><LagFormat>7</LagFormat></PredecessorLink>`).join("")}
    </Task>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>${esc(name)}</Name>
  <Title>${esc(name)}</Title>
  <ScheduleFromStart>1</ScheduleFromStart>
  <StartDate>${dt(s.start, 8)}</StartDate>
  <DefaultStartTime>08:00:00</DefaultStartTime>
  <DefaultFinishTime>17:00:00</DefaultFinishTime>
  <MinutesPerDay>480</MinutesPerDay>
  <Tasks>${tasks}
  </Tasks>
</Project>
`;
}

export function download(content: string, filename: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
