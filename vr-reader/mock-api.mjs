// Mock Suwayomi-Server API (dev/demo mode).
// Used by both mock-server.mjs (PC-only dev) and quest-server.mjs
// (demo mode when no real server URL is configured).

// Demo library: one public-domain work, five chapters. Public domain keeps
// the shipped demo legally safe (no real titles, no bundled art — pages are
// procedural placeholders). For a "real comic" demo, point local mode at a
// folder of public-domain CBZs instead (e.g. from Wikimedia Commons).
const MANGA = [
  { id: 1, title: "Little Nemo in Slumberland", author: "Winsor McCay · public domain", chapters: 5 },
];

const svgPage = (label) => `
<svg xmlns="http://www.w3.org/2000/svg" width="600" height="848">
  <rect width="600" height="848" fill="#f5f0e6"/>
  <rect x="20" y="20" width="560" height="808" fill="none" stroke="#999"/>
  <text x="300" y="400" font-size="72" text-anchor="middle" font-family="sans-serif">${label}</text>
  <text x="300" y="480" font-size="30" text-anchor="middle" fill="#666" font-family="sans-serif">mock page</text>
</svg>`;

const json = (res, obj, code = 200) => {
  res.writeHead(code, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(obj));
};

/**
 * Handle a mock API request. Returns true if the path was handled.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} p request pathname
 */
export function handleMockApi(req, res, p) {
  if (p === "/api/graphql") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = "{}";
      try {
        body = Buffer.concat(chunks).toString();
      } catch {}
      try {
        const q = JSON.parse(body).query || "";
        if (q.includes("mangas(")) {
          json(res, {
            data: {
              mangas: { nodes: MANGA.map(({ chapters, ...m }) => ({ ...m, inLibrary: true })) },
            },
          });
        } else if (q.includes("manga(id")) {
          const id = Number(JSON.parse(body).variables?.id || 1);
          const m = MANGA.find((x) => x.id === id) || MANGA[0];
          json(res, {
            data: {
              manga: {
                id: m.id,
                title: m.title,
                chapters: {
                  nodes: Array.from({ length: Math.min(m.chapters, 30) }, (_, i) => ({
                    id: id * 1000 + i,
                    sourceOrder: i,
                    name: `Chapter ${i + 1}`,
                    chapterNumber: i + 1,
                    pageCount: 16 + (i % 3) * 4,
                    read: false,
                  })),
                },
              },
            },
          });
        } else {
          json(res, { data: {} });
        }
      } catch {
        json(res, { data: {} }, 400);
      }
    });
    return true;
  }

  const pageMatch = p.match(/^\/api\/manga\/(\d+)\/chapter\/(\d+)\/page\/(\d+)/);
  if (pageMatch) {
    const idx = Number(pageMatch[3]);
    res.writeHead(200, {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "max-age=86400",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(svgPage(`Page ${idx + 1}`));
    return true;
  }

  if (/^\/api\/manga\/\d+\/thumbnail/.test(p)) {
    res.writeHead(200, { "Content-Type": "image/svg+xml", "Access-Control-Allow-Origin": "*" });
    res.end(svgPage("cover"));
    return true;
  }

  return false;
}