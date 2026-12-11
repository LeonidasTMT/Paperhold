// Dev-only: serves the VR reader app with a mock Suwayomi API on one origin,
// so you can develop/smoke-test without running the Kotlin server (needs a JDK).
//
// Usage:  node mock-server.mjs [port]     (default 4567)
// Then open http://localhost:4567/ and connect with any URL (auth is ignored).

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handleMockApi } from "./mock-api.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.argv[2] || 4567);

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    if (p.startsWith("/api/")) {
      if (handleMockApi(req, res, p)) return;
      res.writeHead(404);
      return res.end("not found");
    }

    let file = normalize(join(ROOT, p === "/" ? "index.html" : p));
    if (!file.startsWith(normalize(ROOT))) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  })
  .listen(PORT, () => console.log(`mock Suwayomi + VR reader on http://localhost:${PORT}/`));