# Cronoprogramma dal modello: estensione del visualizzatore 3D di Trimble Connect

Legge gli oggetti del modello caricato nel visualizzatore 3D e genera una **bozza** di cronoprogramma, da rifinire con chi pianifica.

1. classe IFC → lavorazione (`src/rules.ts`), muri portanti distinti con `LoadBearing`
2. piano di appartenenza (IfcBuildingStorey) e quantità IFC (volumi, aree, lunghezze); se mancano, stima dall'ingombro
3. un'attività per piano × lavorazione; sequenza: fondazioni → per ogni piano solaio → pilastri/setti → travi; murature, serramenti, impianti e finiture sotto il solaio superiore; la stessa squadra sale di piano in piano
4. durata = quantità ÷ (produttività × squadre), giorni lavorativi lun–ven; percorso critico
5. Gantt, simulazione 4D nel modello, esportazione in Excel (.xlsx con il Gantt disegnato nelle celle, elenco attività e impostazioni; libreria ExcelJS caricata solo al momento dell'esportazione) e XML (MS Project)
6. scheda **Classificazione**: si assegnano a una lavorazione (o si escludono) intere classi IFC oppure gli oggetti selezionati nel 3D. Priorità: a mano › per classe › automatico. Gli oggetti sono ricordati con il GUID IFC
8. **versioni salvate** nel progetto Trimble Connect (cartella «Cronoprogramma», un file JSON per versione con date congelate e tutte le impostazioni). All'apertura si carica l'ultima versione; modificando le impostazioni diventa una bozza, confrontata con l'ultima versione aperta. Caricamento: `files/fs/initiate` → PUT → `files/fs/commit` (come nell'SDK ufficiale); serve il consenso all'uso del token
7. quantità corrette a mano per attività (scheda Attività), selezione nel 3D degli oggetti con quantità stimata, unità di misura scelta per lavorazione (volume, superficie, lunghezza o numero di pezzi)

Stack: TypeScript + Vite, `trimble-connect-workspace-api`. Nessun backend.

## Sviluppo

```bash
npm install
npm run dev     # modalità demo con un edificio di esempio
npm run build
```

Ogni push su `main` viene pubblicato su GitHub Pages: https://andreasitech.github.io/tc-cronoprogramma/

## Installazione

Visualizzatore 3D del progetto → Menu → Impostazioni → Estensioni → aggiungi l'URL
`https://andreasitech.github.io/tc-cronoprogramma/manifest.json`, abilita e ricarica la pagina.

## Struttura

| File | Cosa fa |
|---|---|
| `src/model.ts` | lettura di oggetti, piani e quantità dal visualizzatore; classificazione |
| `src/storage.ts` | salvataggio e lettura delle versioni nel progetto (in demo: nel browser) |
| `src/snapshot.ts` | formato della versione salvata |
| `src/overrides.ts` | assegnazioni manuali per classe e per oggetto, salvate nel browser |
| `src/rules.ts` | lavorazioni, riconoscimento delle classi IFC, produttività predefinite |
| `src/schedule.ts` | attività, precedenze, durate, percorso critico |
| `src/gantt.ts` | Gantt in SVG |
| `src/export.ts` | esportazione MS Project |
| `src/xlsx.ts` | esportazione Excel con Gantt |
| `src/main.ts` | interfaccia e simulazione 4D |
| `src/mock.ts` | edificio di esempio per la modalità demo |

## Limiti del prototipo

Niente festività né calendario di cantiere; regole di sequenza fisse (modificabili nel codice); produttività e classificazione salvate solo nel browser.
