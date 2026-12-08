// Edificio di esempio (5 piani fuori terra + interrato) per la modalità demo.
import type { RawObject } from "./model";

export function mockObjects(): RawObject[] {
  const out: RawObject[] = [];
  let id = 1;
  const add = (cls: string, storey: string, z: number, n: number, q: RawObject["q"], loadBearing = false) => {
    for (let i = 0; i < n; i++) out.push({ modelId: "demo", id: id++, cls, loadBearing, storey, storeyZ: z, q: { ...q } });
  };
  const storeys = ["Interrato", "Piano terra", "Piano 1", "Piano 2", "Piano 3", "Piano 4"];
  add("IFCFOOTING", "Interrato", -3, 24, { volume: 6.5 });
  storeys.forEach((s, i) => {
    const z = (i - 1) * 3.2;
    add("IFCSLAB", s, z, 4, { area: 110, volume: 27 });
    add("IFCCOLUMN", s, z, 24, { volume: 0.45 });
    if (i <= 1) add("IFCWALL", s, z, 6, { volume: 4.2, area: 17 }, true);
    add("IFCBEAM", s, z, 30, { volume: 0.6 });
    add("IFCSTAIR", s, z, 1, {});
    if (i > 0) {
      add("IFCWALLSTANDARDCASE", s, z, 18, { area: 22 });
      add("IFCWINDOW", s, z, 16, {});
      add("IFCDOOR", s, z, 6, {});
      add("IFCRAILING", s, z, 4, {});
      // oggetti che il riconoscimento automatico non sa interpretare
      add("IFCBUILDINGELEMENTPROXY", s, z, 8, { area: 6 });
    }
    add("IFCPIPESEGMENT", s, z, 40, { length: 9 });
    add("IFCDUCTSEGMENT", s, z, 20, { length: 9 });
    add("IFCCOVERING", s, z, 12, {});
  });
  add("IFCROOF", "Piano 4", 16, 3, { area: 150 });
  add("IFCFURNISHINGELEMENT", "Piano terra", 0, 25, {});
  for (const o of out) if (!o.q.area && !o.q.length && !o.q.volume) o.box = { dx: 2, dy: 0.3, dz: 1.1 };
  return out;
}
