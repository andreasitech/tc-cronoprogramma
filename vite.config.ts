import { defineConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";

// identificativo della build: scritto nella pagina e in version.json, per riconoscere una versione nuova
const BUILD_ID = String(Date.now());
const versionFile = (): Plugin => ({
  name: "version-file",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD_ID }) });
  },
});

// base relativa: l'estensione funziona da qualsiasi sottocartella dell'hosting
export default defineConfig({
  base: "./",
  // versione mostrata nella pagina: data e ora della build (ora italiana)
  plugins: [versionFile()],
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
    __BUILD__: JSON.stringify(new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short" })),
  },
  server: { port: 5174 },
  build: {
    rollupOptions: {
      input: {
        modello: fileURLToPath(new URL("./index.html", import.meta.url)),
        progetto: fileURLToPath(new URL("./progetto/index.html", import.meta.url)),
      },
    },
  },
});
