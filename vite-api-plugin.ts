import type { ViteDevServer } from "vite";
import { validateApiExposure } from "./src/config/api-exposure.js";
import { loadEnv } from "./src/config/env.js";
import { registerRoutes } from "./vite-api-routes/index.js";
import { registerApiSecurityMiddleware } from "./vite-api-routes/security.js";

export function apiPlugin() {
  return {
    name: "junban-api",
    configureServer(server: ViteDevServer) {
      const env = loadEnv();
      validateApiExposure(env);
      registerApiSecurityMiddleware(server, env);

      // Lazy-load bootstrap to avoid issues with Vite's module resolution
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let services: any = null;

      async function getServices() {
        if (!services) {
          // Use ssrLoadModule so Vite's @/ alias resolves for transitive imports
          const mod = await server.ssrLoadModule("./src/bootstrap.ts");
          services = mod.bootstrap();
        }
        return services;
      }

      registerRoutes(server, getServices);
    },
  };
}
