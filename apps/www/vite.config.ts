import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Dev ports are fixed per app (www 4400, web 4410, api 4420): fail loudly instead of drifting.
export default defineConfig({
  plugins: [react()],
  server: { port: 4400, strictPort: true },
  preview: { port: 4400, strictPort: true },
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    css: false,
  },
});
