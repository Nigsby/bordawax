/**
 * @fileoverview Bordawax Worker entry point. Static assets are served by
 * Workers Static Assets; only /api/* runs this code first (see
 * `assets.run_worker_first` in wrangler.jsonc). The hourly cron rebuilds the
 * Community ranking snapshot and removes expired sessions and sign-in tokens.
 */

import { cleanupExpired } from "./auth.js";
import { handleApi, rebuildCommunity } from "./routes.js";

export default {
  /**
   * @param {Request} request
   * @param {{ DB: D1Database, ASSETS: Fetcher }} env
   * @returns {Promise<Response>}
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env);
    }
    return env.ASSETS.fetch(request);
  },

  /**
   * @param {ScheduledController} controller
   * @param {{ DB: D1Database, ASSETS: Fetcher }} env
   * @param {ExecutionContext} ctx
   */
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      rebuildCommunity(env).then((r) =>
        console.log(`Community rebuilt: ${r.ballotCount} ballots, published=${r.published}`)
      )
    );
    ctx.waitUntil(cleanupExpired(env).catch((err) => console.error("Cleanup failed:", err)));
  },
};
