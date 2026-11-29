import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * The admin app is a plain static SPA: it talks to the same Fastify API the
 * rider/driver apps do, over the same public endpoints, so there is no server
 * side of its own to build or deploy.
 *
 * VITE_API_URL points it at that API. In development it defaults to
 * http://localhost:3000 (see src/api.ts); in production it MUST be set to the
 * deployed server's origin at BUILD time — Vite inlines it into the bundle.
 *
 * VITE_SENTRY_DSN (optional) switches on error reporting (src/monitoring.ts);
 * the release it reports is the commit Render is building.
 */
/**
 * This build's id: the commit Render is building plus the build time (two
 * deploys of the same commit still differ). Inlined as __BUILD_ID__ and
 * written to dist/version.json, which open tabs poll to notice a new deploy
 * and reload at a safe moment (src/lib/newVersion.ts).
 */
const BUILD_ID = `${(process.env.RENDER_GIT_COMMIT ?? "local").slice(0, 12)}-${Date.now()}`;

function versionFile(): Plugin {
  return {
    name: "campusride-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD_ID }) });
    },
  };
}

export default defineConfig({
  plugins: [react(), versionFile()],
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
    __SENTRY_RELEASE__: JSON.stringify(
      process.env.VITE_SENTRY_RELEASE ?? process.env.RENDER_GIT_COMMIT ?? "",
    ),
  },
  resolve: {
    // @rida/shared is consumed from SOURCE (as the mobile apps and the server
    // tests do), so the admin build doesn't depend on packages/shared having
    // been compiled first — Render's admin build runs only build:admin.
    alias: {
      "@rida/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
    },
  },
  server: { port: 5173 },
  build: { outDir: "dist" },
});
