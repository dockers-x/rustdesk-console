import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Compress once at build time, keeping identity representations for other clients.
const precompress: Plugin = {
  name: "admin-precompress",
  apply: "build",
  // Vite rewrites preload references late in generateBundle. Read the final bytes.
  writeBundle({ dir }, bundle) {
    if (!dir) return;
    for (const fileName of Object.keys(bundle)) {
      if (!/\.(js|css)$/.test(fileName)) continue;
      const path = join(dir, fileName);
      writeFileSync(`${path}.gz`, gzipSync(readFileSync(path)));
    }
  },
};

// Served under /_admin/ inside the single binary; build output is embedded
// into the Rust binary via rust-embed (resources/admin).
export default defineConfig({
  base: "/_admin/",
  plugins: [react(), tailwindcss(), precompress],
  build: {
    outDir: "../resources/admin",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:21114",
    },
  },
});
