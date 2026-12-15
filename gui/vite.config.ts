import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Aucune extension : Vite transforme le JSX pour Preact et produit des fichiers statiques servis par gui/server.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  build: { outDir: "dist", emptyOutDir: true, target: "es2023", sourcemap: false },
});
