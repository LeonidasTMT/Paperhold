// Quest launcher server: serves the VR reader app AND proxies /api/* to a
// real Suwayomi-Server. Same-origin => no CORS, no mixed-content blocking
// once this is behind an https tunnel (see launch-quest.bat).
//
// Usage:  node quest-server.mjs [port] [target]
//   node quest-server.mjs 8090 http://192.168.1.10:4567   (proxy a Suwayomi server)
//   node quest-server.mjs 8090 D:\Manga                   (serve a local CBZ/image folder)
//   node quest-server.mjs 8090                            (mock demo library)

import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import dgram from "node:dgram";
import { networkInterfaces } from "node:os";
import { readFile } from "node:fs/promises";
import { statSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { handleMockApi } from "./mock-api.mjs";
import { scanLibrary, makeLocalApiHandler } from "./local-api.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.argv[2] || 8090);
const RAW_TARGET = process.argv[3] || "";
const TARGET = RAW_TARGET.replace(/\/+$/, "");

let localHandler = null;
const isUrl = /^https:\/\//i.test(TARGET);

// --- Session security (server-side) ---
// The key lives ONLY here and in the user's password file. It is never put
// in URLs or published anywhere. Every /api/* request must present it via
// the X-Session-Key header (or ?k= as a fallback); anything else gets 401.
// Mock mode (no TARGET) stays open for local dev.
const KEY_FILE = join(ROOT, "session-password.txt");
let SESSION_KEY = "";
try {
  SESSION_KEY = readFileSync(KEY_FILE, "utf8").trim();
} catch {}
// no password file: generate a short, typeable PIN (brute force is rate-limited below)
if (!SESSION_KEY) SESSION_KEY = String(100000 + crypto.randomInt(900000));

// crude rate limit: only FAILED key attempts count; >15 in 60s -> lock IP for 60s
const failures = new Map(); // ip -> { count, until }
function isLocked(ip) {
  const f = failures.get(ip);
  return Boolean(f && f.until > Date.now());
}
function registerFailure(ip) {
  const now = Date.now();
  let f = failures.get(ip);
  if (!f) {
    f = { count: 0, until: 0 };
    failures.set(ip, f);
  }
  f.count++;
  if (f.count > 15) {
    f.until = now + 60_000;
    f.count = 0;
  }
}
const tokenRequired = Boolean(TARGET); // folder + proxy modes are locked; mock mode open
const isFolder =
  TARGET &&
  !isUrl &&
  (() => {
    try {
      return statSync(TARGET).isDirectory();
    } catch {
      return false;
    }
  })();

// --- static-serving denylist ---
// Secrets and runtime artifacts must NEVER be reachable over http: the
// session key file, generated key handoff, tunnel logs, QR outputs, helper
// tools. Anything matching is refused with 403 before touching the disk.
const DENY_SEGMENTS = new Set([
  "tools",
  "node_modules",
  ".git",
  "session-password.txt",
  "session-key.txt",
  "qr-url.txt",
  "qr.png",
  "tunnel.log",
  "tunnel-server.log",
]);
function isDeniedPath(relPath) {
  return relPath
    .split(/[\\/]+/)
    .some((seg) => DENY_SEGMENTS.has(seg) || seg.startsWith("session-") || seg.startsWith("tunnel"));
}

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
};

function proxy(req, res) {
  const url = new URL(req.url, "http://localhost");
  const target = new URL(TARGET);
  const isHttps = target.protocol === "https:";
  const options = {
    hostname: target.hostname,
    port: Number(target.port || (isHttps ? 443 : 80)),
    path: url.pathname + url.search,
    method: req.method,
    headers: { ...req.headers, host: target.host },
  };
  delete options.headers["accept-encoding"]; // keep the response easy to stream
  const up = (isHttps ? https : http)
    .request(options, (upRes) => {
      res.writeHead(upRes.statusCode, upRes.headers);
      upRes.pipe(res);
    })
    .on("error", (err) => {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end(`proxy error: ${err.message}\n(check the Suwayomi URL and that the server is running)`);
    });
  req.pipe(up);
}

// --- mDNS announcer -------------------------------------------------------
// The browser-compatible cousin of old-LAN-game discovery: browsers cannot
// enumerate servers on a network, but they DO resolve well-known .local
// names via mDNS. While this server runs it advertises
//   paperhold.local
// so a Quest on the same wifi can simply open
//   http://paperhold.local:8090/
// with no typing, no QR, no public directory - same wifi or nothing.
const MDNS_ADDR = "224.0.0.251";
const MDNS_PORT = 5353;
const MDNS_NAME = "paperhold.local";

function mdnsNameBytes() {
  const out = [];
  for (const label of MDNS_NAME.split(".")) {
    out.push(Buffer.from([label.length]), Buffer.from(label, "ascii"));
  }
  return Buffer.concat(out);
}

function lanIps() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const it of list || []) {
      if (it.family === "IPv4" && !it.internal) out.push(it.address);
    }
  }
  return out;
}

function mdnsBuildResponse(query, ips) {
  const id = query.readUInt16BE(0);
  // walk the question section to find its end
  let off = 12;
  while (off < query.length && query[off] !== 0) {
    if (query[off] & 0xc0) {
      off += 2;
      break;
    }
    off += 1 + query[off];
  }
  off += 5; // null terminator + QTYPE + QCLASS
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x8400, 2); // response, authoritative
  header.writeUInt16BE(1, 4); // QDCOUNT
  header.writeUInt16BE(ips.length, 6); // ANCOUNT
  const question = query.subarray(12, Math.min(off, query.length));
  const parts = [header, question];
  for (const ip of ips) {
    const ttl = Buffer.alloc(4);
    ttl.writeUInt32BE(120, 0);
    const rd = Buffer.alloc(10 + 4);
    rd.writeUInt16BE(1, 0); // TYPE A
    rd.writeUInt16BE(1, 2); // CLASS IN
    ttl.copy(rd, 4);
    rd.writeUInt16BE(4, 8); // RDLENGTH
    Buffer.from(ip.split(".").map(Number)).copy(rd, 10);
    parts.push(Buffer.from([0xc0, 0x0c]), rd);
  }
  return Buffer.concat(parts);
}

function startMdns() {
  let sock;
  try {
    sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  } catch {
    return;
  }
  sock.on("error", () => {
    try {
      sock.close();
    } catch {}
  });
  sock.bind(MDNS_PORT, () => {
    try {
      sock.addMembership(MDNS_ADDR);
      sock.setMulticastTTL(2);
    } catch {}
  });
  sock.on("message", (msg, rinfo) => {
    const flags = msg.readUInt16BE(2);
    if (flags & 0x8000) return; // not a query
    if (!msg.includes(mdnsNameBytes())) return;
    if (msg.length < 4 || msg.readUInt16BE(msg.length - 4) !== 1) return; // not type A
    const ips = lanIps();
    if (!ips.length) return;
    try {
      sock.send(mdnsBuildResponse(msg, ips), MDNS_PORT, rinfo.address);
    } catch {}
  });
  console.log(`advertising ${MDNS_NAME} via mDNS (same-wifi Quests can open it directly)`);
}
// mDNS advertising is opt-in (--mdns): many headsets/routers never resolve
// .local names, and binding 5353 can trip firewall prompts for no benefit.
if (process.argv.includes("--mdns")) startMdns();

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    if (p.startsWith("/api/")) {
      // server-side gate: constant-time compare against the session key
      const presented = req.headers["x-session-key"] || url.searchParams.get("k") || "";
      const a = Buffer.from(String(presented));
      const b = Buffer.from(SESSION_KEY);
      const ip = req.socket.remoteAddress || "?";
      const ok =
        !isLocked(ip) && a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
      if (tokenRequired && !ok) {
        // only WRONG-PRESENTED keys count as brute-force attempts; keyless
        // probes (fresh device asking for the PIN screen) must never lock out
        if (!isLocked(ip) && a.length > 0) registerFailure(ip);
        const locked = isLocked(ip);
        res.writeHead(locked ? 429 : 401, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
        return res.end(locked ? "too many attempts, wait a minute" : "locked");
      }
      if (localHandler) {
        if (localHandler(req, res, p)) return;
        res.writeHead(404);
        return res.end("not found");
      }
      if (!TARGET) return handleMockApi(req, res, p);
      return proxy(req, res);
    }

    const rel = p === "/" ? "index.html" : p.slice(1);
    if (isDeniedPath(rel)) {
      res.writeHead(403, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      return res.end("forbidden");
    }
    let file = normalize(join(ROOT, p === "/" ? "index.html" : p));
    if (!file.startsWith(normalize(ROOT))) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        "Content-Type": MIME[extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store", // always serve fresh app code to the headset
        "X-Vr-Reader-Server": "1", // lets main.js tell "static host" from "my server"
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  })
  .listen(PORT, async () => {
    console.log(`VR reader on http://localhost:${PORT}/`);
    if (tokenRequired) {
      console.log(`SESSION_KEY=${SESSION_KEY}`);
      // local handoff for the launcher scripts (never web-served: denylisted)
      try {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(join(ROOT, "session-key.txt"), SESSION_KEY, "utf8");
      } catch {}
    }
    if (tokenRequired) console.log("all /api/* requests require the X-Session-Key header");
    if (isFolder) {
      console.log(`scanning local library: ${TARGET} ...`);
      const library = await scanLibrary(TARGET);
      localHandler = makeLocalApiHandler(library);
      console.log(`${library.length} manga found in local folder`);
    } else if (TARGET) {
      console.log(`proxying /api/* -> ${TARGET}`);
    } else {
      console.log("no target given: serving MOCK api (demo mode)");
    }
  });