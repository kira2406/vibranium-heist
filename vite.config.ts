import { defineConfig } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

function assetStatusPlugin() {
  return {
    name: "asset-status-dev-endpoint",
    configureServer(server: { middlewares: { use: (path: string, handler: (req: IncomingMessage, res: ServerResponse) => void) => void } }) {
      server.middlewares.use("/__assets__/status", (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ ok: false, error: "POST only" }));
          return;
        }
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => {
          try {
            const { id, status } = JSON.parse(body) as { id?: string; status?: string };
            if (!id || (status !== "approved" && status !== "rejected")) {
              res.statusCode = 400;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify({ ok: false, error: "Expected { id, status: 'approved' | 'rejected' }" }));
              return;
            }
            const manifestPath = resolve(process.cwd(), "assets/manifest.json");
            const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
              assets: Array<{ id: string; status: string }>;
            };
            const entry = manifest.assets.find((a) => a.id === id);
            if (!entry) {
              res.statusCode = 404;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify({ ok: false, error: `Unknown asset id '${id}'` }));
              return;
            }
            entry.status = status;
            writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ ok: true, id, status }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    }
  };
}

export default defineConfig({
  plugins: [assetStatusPlugin()],
  server: {
    port: 5173
  },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), "index.html"),
        debug: resolve(process.cwd(), "debug.html")
      }
    }
  }
});
