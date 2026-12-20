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

function evaluatorVerdictPlugin() {
  return {
    name: "evaluator-verdict-dev-endpoint",
    configureServer(server: { middlewares: { use: (path: string, handler: (req: IncomingMessage, res: ServerResponse) => void) => void } }) {
      server.middlewares.use("/__evaluator__/verdict", (req, res) => {
        const reply = (code: number, obj: unknown) => {
          res.statusCode = code;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(obj));
        };
        if (req.method !== "POST") { reply(405, { ok: false, error: "POST only" }); return; }
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => {
          try {
            const { id, verdict, note } = JSON.parse(body) as { id?: string; verdict?: string; note?: string };
            if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id) || (verdict !== "approved" && verdict !== "rejected")) {
              reply(400, { ok: false, error: "Expected { id, verdict: 'approved' | 'rejected', note? }" });
              return;
            }
            const evalPath = resolve(process.cwd(), `generated/evaluations/${id}.json`);
            const evaluation = JSON.parse(readFileSync(evalPath, "utf8")) as Record<string, unknown>;
            evaluation.humanVerdict = { verdict, ...(note ? { note } : {}), at: new Date().toISOString() };
            writeFileSync(evalPath, JSON.stringify(evaluation, null, 2) + "\n");
            reply(200, { ok: true, id, verdict });
          } catch (err) {
            reply(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        });
      });
    }
  };
}

export default defineConfig({
  plugins: [assetStatusPlugin(), evaluatorVerdictPlugin()],
  server: {
    port: 5173
  },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), "index.html"),
        debug: resolve(process.cwd(), "debug.html"),
        review: resolve(process.cwd(), "review.html")
      }
    }
  }
});
