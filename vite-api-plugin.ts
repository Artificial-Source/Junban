import type { ViteDevServer } from "vite";
import type { AppServices } from "./src/bootstrap.js";
import { validateApiExposure } from "./src/config/api-exposure.js";
import type { Env } from "./src/config/env.js";
import { registerRoutes } from "./vite-api-routes/index.js";
import { registerApiSecurityMiddleware } from "./vite-api-routes/security.js";
import type { GetServices } from "./vite-api-routes/types.js";

/** Build one retryable, runtime-owning bootstrap flight for a Vite server. */
export function createViteServicesLoader(server: ViteDevServer, env: Env): GetServices {
  let servicesPromise: Promise<AppServices> | null = null;

  return function getServices(): Promise<AppServices> {
    if (servicesPromise) return servicesPromise;

    // Install the cached promise before module loading or bootstrap can run.
    const attempt = Promise.resolve()
      .then(() => server.ssrLoadModule("./src/bootstrap.ts"))
      .then((mod) => mod.bootstrap(env) as AppServices);
    let cached: Promise<AppServices>;
    cached = attempt.catch((error: unknown) => {
      if (servicesPromise === cached) servicesPromise = null;
      throw error;
    });
    servicesPromise = cached;
    return cached;
  };
}

export function apiPlugin(env: Env) {
  return {
    name: "junban-api",
    configureServer(server: ViteDevServer) {
      validateApiExposure(env);
      registerApiSecurityMiddleware(server, env);

      // Use ssrLoadModule so Vite's @/ alias resolves for transitive imports.
      registerRoutes(server, createViteServicesLoader(server, env));
    },
  };
}
