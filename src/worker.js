/**
 * @fileoverview Bordawax Worker entry point. Static assets are served by
 * Workers Static Assets; only /api/*, the server-rendered album and list pages
 * (/album/<slug>, /list/<slug>), /sitemap.xml and album covers in R2 (/media/*)
 * run this code first (see `assets.run_worker_first` in wrangler.jsonc). The
 * hourly cron rebuilds the Community ranking snapshot and removes expired
 * sessions and sign-in tokens, the nightly one backs up the catalogue to R2;
 * the queue consumer runs album imports.
 */

import { cleanupExpired } from "./auth.js";
import { BACKUP_CRON, backupCatalog } from "./backup.js";
import { handleMedia } from "./catalog-db.js";
import { handleImportBatch } from "./imports.js";
import { handleAlbumPage } from "./pages/album.js";
import { handleBlogPage } from "./pages/blog.js";
import { handleQuizPage } from "./quiz.js";
import { handleBrowsePage } from "./pages/browse.js";
import { handleListPage } from "./pages/list.js";
import { handleSitemap } from "./pages/sitemap.js";
import { handleApi, rebuildCommunity } from "./routes.js";
import { handleSecurityTxt } from "./security-txt.js";

export default {
  /**
   * @param {Request} request
   * @param {{ DB: D1Database, ASSETS: Fetcher, COVERS: R2Bucket }} env
   * @returns {Promise<Response>}
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env);
    }
    if (url.pathname.startsWith("/media/")) return handleMedia(request, env);
    if (request.method === "GET" || request.method === "HEAD") {
      if (url.pathname.startsWith("/album/")) return handleAlbumPage(request, env);
      if (url.pathname.startsWith("/list/")) return handleListPage(request, env);
      if (url.pathname === "/best" || url.pathname.startsWith("/best/") || url.pathname.startsWith("/artist/")) return handleBrowsePage(request, env);
      if (url.pathname === "/blog" || url.pathname.startsWith("/blog/")) return handleBlogPage(request, env);
      if (url.pathname === "/quiz") return handleQuizPage();
      if (url.pathname === "/sitemap.xml") return handleSitemap(env);
      if (url.pathname === "/.well-known/security.txt") return handleSecurityTxt();
    }
    return env.ASSETS.fetch(request);
  },

  /**
   * @param {ScheduledController} controller
   * @param {{ DB: D1Database, ASSETS: Fetcher, COVERS: R2Bucket }} env
   * @param {ExecutionContext} ctx
   */
  async scheduled(controller, env, ctx) {
    if (controller.cron === BACKUP_CRON) {
      ctx.waitUntil(
        backupCatalog(env)
          .then((r) => console.log(`Catalogue backed up: ${r.key} (${r.albums} albums, ${r.bytes} bytes, ${r.deleted} old removed)`))
          .catch((err) => console.error("Catalogue backup failed:", err))
      );
      return;
    }
    ctx.waitUntil(
      rebuildCommunity(env).then((r) =>
        console.log(`Community rebuilt: ${r.ballotCount} ballots, published=${r.published}`)
      )
    );
    ctx.waitUntil(cleanupExpired(env).catch((err) => console.error("Cleanup failed:", err)));
  },

  /**
   * Album imports (bordawax-imports queue, one message per batch).
   * @param {MessageBatch<{ jobId: number }>} batch
   * @param {{ DB: D1Database, COVERS: R2Bucket }} env
   */
  async queue(batch, env) {
    await handleImportBatch(batch, env);
  },
};
