// Edificio di esempio (5 piani fuori terra + interrato) per la modalità demo.
import type { ModelElement } from "./model";

export function mockElements(): ModelElement[] {
  const out: ModelElement[] = [];
  let id = 1;
  const add = (cat: string, storey: string, z: number, n: number, each: number, estimated = false) => {
    for (let i = 0; i < n; i++) out.push({ modelId: "demo", id: id++, cat, storey, storeyZ: z, qty: each, estimated });
  };
  const storeys = ["Interrato", "Piano terra", "Piano 1", "Piano 2", "Piano 3", "Piano 4"];
  add("fondazioni", "Interrato", -3, 24, 6.5);
  storeys.forEach((s, i) => {
    const z = (i - 1) * 3.2;
    add("solai", s, z, 4, 110);
    add("pilastri", s, z, 24, 0.45);
    if (i <= 1) add("setti", s, z, 6, 4.2);
    add("travi", s, z, 30, 0.6);
    add("scale", s, z, 1, 1);
    if (i > 0) {
      add("murature", s, z, 18, 22);
      add("serramenti", s, z, 22, 1);
      add("ringhiere", s, z, 4, 6, true);
    }
    add("impianti", s, z, 60, 9);
    add("finiture", s, z, 12, 35, true);
  });
  add("coperture", "Piano 4", 16, 3, 150);
  return out;
}
