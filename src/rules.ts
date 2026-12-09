// Categorie di lavorazione: come si riconoscono nel modello IFC, come si misurano
// e con che produttività di default. Le produttività sono modificabili dall'utente.

export type QtyKind = "volume" | "area" | "length" | "count";
export type Group = "Strutture" | "Involucro" | "Impianti" | "Finiture" | "Generali";
export const GROUPS: Group[] = ["Generali", "Strutture", "Involucro", "Impianti", "Finiture"];

export interface Category {
  key: string;
  label: string;
  group: Group;
  qty: QtyKind;
  unit: string;
  /** produttività di una squadra, in unità al giorno lavorativo */
  prod: number;
  crews: number;
}

export const CATEGORIES: Category[] = [
  { key: "fondazioni", label: "Fondazioni", group: "Strutture", qty: "volume", unit: "m³", prod: 15, crews: 1 },
  { key: "solai", label: "Solai", group: "Strutture", qty: "area", unit: "m²", prod: 60, crews: 1 },
  { key: "pilastri", label: "Pilastri", group: "Strutture", qty: "volume", unit: "m³", prod: 6, crews: 1 },
  { key: "setti", label: "Setti e muri portanti", group: "Strutture", qty: "volume", unit: "m³", prod: 8, crews: 1 },
  { key: "travi", label: "Travi", group: "Strutture", qty: "volume", unit: "m³", prod: 8, crews: 1 },
  { key: "scale", label: "Scale", group: "Strutture", qty: "count", unit: "n.", prod: 0.5, crews: 1 },
  { key: "coperture", label: "Coperture", group: "Involucro", qty: "area", unit: "m²", prod: 40, crews: 1 },
  { key: "murature", label: "Murature e tamponamenti", group: "Involucro", qty: "area", unit: "m²", prod: 25, crews: 1 },
  { key: "serramenti", label: "Serramenti e porte", group: "Involucro", qty: "count", unit: "n.", prod: 12, crews: 1 },
  { key: "impianti", label: "Impianti", group: "Impianti", qty: "length", unit: "m", prod: 40, crews: 1 },
  { key: "finiture", label: "Finiture e rivestimenti", group: "Finiture", qty: "area", unit: "m²", prod: 50, crews: 1 },
  { key: "ringhiere", label: "Ringhiere e parapetti", group: "Finiture", qty: "length", unit: "m", prod: 20, crews: 1 },
];

export const catByKey = new Map(CATEGORIES.map((c) => [c.key, c]));

export const UNIT: Record<QtyKind, string> = { volume: "m³", area: "m²", length: "m", count: "n." };
export const KIND_LABEL: Record<QtyKind, string> = { volume: "volume (m³)", area: "superficie (m²)", length: "lunghezza (m)", count: "numero di pezzi (n.)" };
/** Produttività di partenza quando si cambia l'unità di una lavorazione: va verificata */
export const GENERIC_PROD: Record<QtyKind, number> = { volume: 8, area: 40, length: 30, count: 10 };

export interface ProdSetting {
  prod: number;
  crews: number;
  /** unità scelta per la lavorazione; se assente, quella predefinita */
  qty?: QtyKind;
}

/** Unità di misura in uso per una lavorazione */
export function kindOf(s: Settings, cat: string): QtyKind {
  return s.prod[cat]?.qty ?? catByKey.get(cat)!.qty;
}

export interface Settings {
  prod: Record<string, ProdSetting>;
  /** giorni lavorativi di attesa dopo un getto di solaio prima di caricarlo */
  curingDays: number;
  startDate: string; // yyyy-mm-dd
}

function nextMonday(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return d.toISOString().slice(0, 10);
}

export function defaultSettings(): Settings {
  return {
    prod: Object.fromEntries(CATEGORIES.map((c) => [c.key, { prod: c.prod, crews: c.crews }])),
    curingDays: 3,
    startDate: nextMonday(),
  };
}

/**
 * Classe IFC → categoria. "loadBearing" distingue i muri portanti dalle murature.
 * Restituisce undefined per gli oggetti che non sono lavorazioni (spazi, annotazioni, ecc.).
 */
export function classify(ifcClass: string, loadBearing: boolean): string | undefined {
  const c = ifcClass.toUpperCase().replace(/^IFC/, "");
  if (/^(FOOTING|PILE)/.test(c)) return "fondazioni";
  if (/^COLUMN/.test(c)) return "pilastri";
  if (/^(BEAM|MEMBER)/.test(c)) return "travi";
  if (/^ROOF/.test(c)) return "coperture";
  if (/^SLAB/.test(c)) return "solai";
  if (/^(STAIR|RAMP)/.test(c)) return "scale";
  if (/^CURTAINWALL/.test(c)) return "murature";
  if (/^WALL/.test(c)) return loadBearing ? "setti" : "murature";
  if (/^(WINDOW|DOOR)/.test(c)) return "serramenti";
  if (/^RAILING/.test(c)) return "ringhiere";
  if (/^COVERING/.test(c)) return "finiture";
  if (/^(PIPE|DUCT|CABLE|FLOW|DISTRIBUTION|ENERGYCONVERSION|SANITARY|LIGHT|AIRTERMINAL|VALVE|PUMP|FAN|ELECTRIC|OUTLET|SWITCHING|JUNCTIONBOX|TANK|BOILER|UNITARYEQUIPMENT)/.test(c)) return "impianti";
  return undefined;
}
