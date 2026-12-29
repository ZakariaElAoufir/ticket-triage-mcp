import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// MCP hosts display one self-contained HTML document, so everything is inlined.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: { outDir: "../dist/ui", emptyOutDir: true },
});
