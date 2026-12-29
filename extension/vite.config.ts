import { defineConfig } from "vite";

// Puts the server and its dependencies in one file, so the extension needs no installation step.
export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: "src/index.ts",
    outDir: "build/extension/dist",
    target: "node22",
    license: { fileName: "third-party-licenses.md" },
  },
});
