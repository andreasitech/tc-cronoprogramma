import { defineConfig } from "vite";

// base relativa: l'estensione funziona da qualsiasi sottocartella dell'hosting
export default defineConfig({
  base: "./",
  // versione mostrata nella pagina: data e ora della build (ora italiana)
  define: {
    __BUILD__: JSON.stringify(new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short" })),
  },
  server: { port: 5174 },
});
