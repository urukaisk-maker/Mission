import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// El navegador solo habla con el origen de la web; Vite proxifica /api y /ws
// hacia la API local. Funciona igual en local y en cualquier preview URL.
const apiTarget = process.env.API_PROXY_TARGET ?? "http://localhost:4000";
const wsTarget = apiTarget.replace(/^http/, "ws");

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: true,
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
      "/health": { target: apiTarget, changeOrigin: true },
      "/ws": { target: wsTarget, ws: true },
    },
  },
  preview: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: true,
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
      "/health": { target: apiTarget, changeOrigin: true },
      "/ws": { target: wsTarget, ws: true },
    },
  },
});
