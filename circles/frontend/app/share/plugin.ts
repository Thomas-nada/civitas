/** Mounts the app's server routes on the Vite dev and preview servers. */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

import { circlesRoutes, type RouteOptions } from "./routes.ts";

export const serverRoutes = (opts: RouteOptions): Plugin => {
  const routes = circlesRoutes(opts);
  const middleware = (
    req: IncomingMessage,
    res: ServerResponse,
    next: (err?: unknown) => void,
  ): void =>
    void routes(req, res).then((handled) => {
      if (!handled) next();
    }, next);
  return {
    name: "server-routes",
    configureServer: (server) => {
      server.middlewares.use(middleware);
    },
    configurePreviewServer: (server) => {
      server.middlewares.use(middleware);
    },
  };
};
