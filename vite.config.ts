import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // CSS だけを変更しても、エントリースクリプトの URL は変えない。
  build: { modulePreload: false, manifest: true, cssCodeSplit: false },
});
