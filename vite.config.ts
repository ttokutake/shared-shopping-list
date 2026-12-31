import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // A CSS-only edit must not change the entry script's URL.
  build: { modulePreload: false, manifest: true, cssCodeSplit: false },
});
