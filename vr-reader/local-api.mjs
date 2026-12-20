// Local-folder API: serves a directory of CBZ/ZIP/image-folders/PDFs as a
// manga library through the same API shape the app already speaks
// (GraphQL for metadata, REST for pages), with zero dependencies.
//
// A .cbz/.zip file = one manga (one chapter = the whole book).
// A folder containing loose images = one manga.
// A .pdf file = one manga; the CLIENT rasterizes pages via vendored pdf.js
// (the server only exposes the raw file + a best-effort page count).
// Other files (mp4 etc.) are ignored.

import { readFile, readdir, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import zlib from "node:zlib";

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif"]);
const CH_RE = /(?:\b(?:chapter|chap|ch|episode|ep)\b|[#№])\s*[-_. ]?(\d{1,4}(?:\.\d+)?)/i;

const ARCHIVE_EXT = new Set([".cbz", ".zip"]);
const PDF_EXT = new Set([".pdf"]);

/** Best-effort page count from the raw PDF bytes: prefers the /Pages tree
 *  /Count, falls back to counting /Type /Page objects. Compressed object
 *  streams can defeat both — the client re-reads the true count through
 *  pdf.js when a PDF book is opened, so this only feeds cosmetic labels. */
function countPdfPages(buf) {
  const s = buf.toString("latin1");
  const cm = s.match(/\/Type\s*\/Pages[\s\S]{0,300}?\/Count\s+(\d+)/);
  if (cm) return Number(cm[1]);
  let n = 0;
  const re = /\/Type\s*\/Page[^s]/g;
  while (re.exec(s)) n++;
  return n;
}
const PAGE_CACHE_MAX = 400; // decompressed pages kept in memory

// ---------- minimal ZIP reader (CBZ is a ZIP) ----------

function readZip(buf) {
  // locate End Of Central Directory (scan back up to 64KB)
  let eocd = -1;
  const scanStart = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= scanStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip: EOCD not found");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);

  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    entries.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }

  return {
    /** @returns {Buffer} decompressed file contents */
    extract(entry) {
      const lo = entry.localOff;
      const fnLen = buf.readUInt16LE(lo + 26);
      const exLen = buf.readUInt16LE(lo + 28);
      const start = lo + 30 + fnLen + exLen;
      const data = buf.subarray(start, start + entry.compSize);
      if (entry.method === 0) return Buffer.from(data); // stored
      if (entry.method === 8) return zlib.inflateRawSync(data); // deflate
      throw new Error(`unsupported zip method ${entry.method}`);
    },
    entries,
  };
}

const naturalSort = (a, b) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

// ---------- library scan ----------

async function collectImages(dir) {
  const out = [];
  for (const name of await readdir(dir)) {
    const full = join(dir, name);
    const st = await stat(full);
    if (st.isFile() && IMAGE_EXT.has(extname(name).toLowerCase())) out.push(full);
  }
  return out.sort((a, b) => naturalSort(basename(a), basename(b)));
}

/** Relative parent-directory path of `file` under `root`, slash-separated;
 *  "" when the file sits directly in root. Drives library folder grouping. */
function relFolder(root, file) {
  const rel = dirname(file).slice(root.length).replace(/^[\\/]+|[\\/]+$/g, "");
  return rel ? rel.split(/[\\/]+/).join("/") : "";
}

/**
 * Scan a folder and build the library index.
 * @returns {Promise<Array<{id:number,title:string,kind:'archive'|'images',path:string,zip?:object,images?:string[]}>>}
 */
export async function scanLibrary(root) {
  const items = [];
  let id = 1;

  const walk = async (dir) => {
    let names;
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    let dirHasImages = false;
    const dirArchives = [];
    for (const name of names.sort(naturalSort)) {
      const full = join(dir, name);
      const st = await stat(full);
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile()) {
        const ext = extname(name).toLowerCase();
        if (ARCHIVE_EXT.has(ext)) {
          try {
            const buf = await readFile(full);
            const zip = readZip(buf); // parse central directory only; buf is dropped after
            const pages = zip.entries
              .filter((e) => IMAGE_EXT.has(extname(e.name).toLowerCase()) && !e.name.endsWith("/"))
              .sort((a, b) => naturalSort(a.name, b.name));
            if (pages.length) {
              // store only the entry table; pages are extracted from disk on demand
              dirArchives.push({ name, full, pages });
            }
          } catch (err) {
            console.warn(`skipping ${name}: ${err.message}`);
          }
        } else if (PDF_EXT.has(ext)) {
          try {
            const buf = await readFile(full);
            items.push({
              id: id++,
              title: name.replace(/\.pdf$/i, ""),
              kind: "pdf",
              path: full,
              folder: relFolder(root, full),
              pageCount: countPdfPages(buf),
            });
          } catch (err) {
            console.warn(`skipping ${name}: ${err.message}`);
          }
        }
      }
    }
    // a folder whose archives ALL carry chapter markers collapses into ONE
    // series entry (chapters ordered by the parsed numbers); mixed folders
    // keep the plain one-archive-per-entry behavior
    const chNums = dirArchives.map((a) => a.name.match(CH_RE));
    const pushArchive = (a) =>
      items.push({
        id: id++,
        title: a.name.replace(/\.(cbz|zip)$/i, ""),
        kind: "archive",
        path: a.full,
        folder: relFolder(root, a.full),
        pages: a.pages,
      });
    if (dirArchives.length >= 2 && chNums.every(Boolean)) {
      const withNum = dirArchives.map((a, i) => ({ a, n: Number(chNums[i][1]), label: chNums[i][1] }));
      if (new Set(withNum.map((x) => x.n)).size === withNum.length) {
        withNum.sort((x, y) => x.n - y.n || naturalSort(x.a.name, y.a.name));
        items.push({
          id: id++,
          title: basename(dir),
          kind: "series",
          path: dir,
          folder: relFolder(root, withNum[0].a.full),
          chapters: withNum.map(({ a, label }) => ({ name: `Ch. ${label}`, path: a.full, pages: a.pages })),
        });
      } else {
        for (const a of dirArchives) pushArchive(a);
      }
    } else {
      for (const a of dirArchives) pushArchive(a);
    }
    // loose-image folders become a manga themselves (skip if we already descended
    // and found nothing usable — keep it simple: check direct images)
    const loose = await collectImages(dir);
    if (loose.length) dirHasImages = true;
    if (dirHasImages && dir !== root) {
      items.push({
        id: id++,
        title: basename(dir),
        kind: "images",
        path: dir,
        folder: relFolder(root, loose[0]),
        images: loose,
      });
    }
  };

  await walk(root);
  items.sort((a, b) => naturalSort(a.title, b.title));
  // re-id after sort so ids are stable per session
  items.forEach((it, i) => (it.id = i + 1));
  return items;
}

// ---------- page serving with a small memory cache ----------

const pageCache = new Map(); // key -> Buffer (insertion-ordered LRU)

function cacheGet(key) {
  if (!pageCache.has(key)) return null;
  const v = pageCache.get(key);
  pageCache.delete(key);
  pageCache.set(key, v);
  return v;
}

function cacheSet(key, value) {
  pageCache.set(key, value);
  while (pageCache.size > PAGE_CACHE_MAX) {
    pageCache.delete(pageCache.keys().next().value);
  }
}

/** @returns {{buf: Buffer, type: string} | null} */
export function getPage(item, pageIndex) {
  const key = `${item.id}:${pageIndex}`;
  const hit = cacheGet(key);
  if (hit) return { buf: hit, type: mimeFor(item, pageIndex) };
  let buf;
  if (item.kind === "pdf") return null; // client rasterizes via pdf.js
  if (item.kind === "archive") {
    const entry = item.pages[pageIndex];
    if (!entry) return null;
    // sync read is fine: only cache-miss pages hit the disk
    buf = readZip(readFileSync(item.path)).extract(entry);
  } else {
    const file = item.images[pageIndex];
    if (!file) return null;
    buf = readFileSync(file);
  }
  cacheSet(key, buf);
  return { buf, type: mimeFor(item, pageIndex) };
}

function mimeFromName(name) {
  const ext = extname(name).toLowerCase();
  return (
    {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".gif": "image/gif",
      ".webp": "image/webp",
      ".bmp": "image/bmp",
      ".avif": "image/avif",
    }[ext] || "application/octet-stream"
  );
}

function mimeFor(item, pageIndex) {
  const name =
    item.kind === "archive" ? item.pages[pageIndex]?.name || "" : item.images[pageIndex] || "";
  return mimeFromName(name);
}

/** Pages of a series chapter (ci), extracted from that chapter's archive. */
function getPageSeries(item, ci, pageIndex) {
  const ch = item.chapters[ci];
  const entry = ch && ch.pages[pageIndex];
  if (!entry) return null;
  const key = `${item.id}:${ci}:${pageIndex}`;
  let buf = cacheGet(key);
  if (buf == null) {
    buf = readZip(readFileSync(ch.path)).extract(entry);
    cacheSet(key, buf);
  }
  return { buf, type: mimeFromName(entry.name) };
}

// ---------- API handler (same URL shapes as Suwayomi) ----------

const json = (res, obj, code = 200) => {
  res.writeHead(code, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(obj));
};

/**
 * @param {Array} library result of scanLibrary()
 * @returns {(req, res, p: string) => boolean} handler; true if handled
 */
export function makeLocalApiHandler(library) {
  const byId = (p) => {
    const m = p.match(/^\/api\/manga\/(\d+)/);
    return m ? library.find((x) => x.id === Number(m[1])) : null;
  };

  return (req, res, p) => {
    // GraphQL metadata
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
                mangas: {
                  nodes: library.map((m) => ({
                    id: m.id,
                    title: m.title,
                    folder: m.folder,
                    kind: m.kind,
                    inLibrary: true,
                  })),
                },
              },
            });
          } else if (q.includes("manga(id")) {
            const id = Number(JSON.parse(body).variables?.id || 0);
            const m = library.find((x) => x.id === id);
            if (!m) return json(res, { data: { manga: null } });
            const pageCount =
              m.kind === "archive"
                ? m.pages.length
                : m.kind === "pdf"
                  ? (m.pageCount || 1)
                  : (m.images?.length ?? 0);
            const nodes =
              m.kind === "series"
                ? m.chapters.map((c, i) => ({
                    id: m.id * 1000 + i + 1,
                    sourceOrder: i,
                    name: c.name,
                    chapterNumber: i + 1,
                    pageCount: c.pages.length,
                    read: false,
                  }))
                : [
                    {
                      id: m.id * 1000,
                      sourceOrder: 0,
                      name: "Full",
                      chapterNumber: 1,
                      pageCount,
                      read: false,
                    },
                  ];
            json(res, {
              data: {
                manga: {
                  id: m.id,
                  title: m.title,
                  chapters: { nodes },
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

    // raw PDF file: the client hands the bytes to pdf.js (session key rides
    // the X-Session-Key header like every other /api route)
    const fileReq = p.match(/^\/api\/manga\/(\d+)\/file$/);
    if (fileReq) {
      const item = library.find((x) => x.id === Number(fileReq[1]));
      if (!item || item.kind !== "pdf") {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Cache-Control": "max-age=86400",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(readFileSync(item.path));
      return true;
    }

    // cover thumbnail = first page (PDFs have no server-side raster: the
    // client renders their covers through pdf.js instead)
    const thumb = p.match(/^\/api\/manga\/(\d+)\/thumbnail/);
    if (thumb) {
      const item = library.find((x) => x.id === Number(thumb[1]));
      const page = item && (item.kind === "series" ? getPageSeries(item, 0, 0) : getPage(item, 0));
      if (!page) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": page.type, "Cache-Control": "max-age=86400" });
      res.end(page.buf);
      return true;
    }

    // pages
    const pageReq = p.match(/^\/api\/manga\/(\d+)\/chapter\/(\d+)\/page\/(\d+)/);
    if (pageReq) {
      const item = byId(p);
      const page =
        item &&
        (item.kind === "series"
          ? getPageSeries(item, Number(pageReq[2]), Number(pageReq[3]))
          : getPage(item, Number(pageReq[3])));
      if (!page) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": page.type, "Cache-Control": "max-age=86400" });
      res.end(page.buf);
      return true;
    }

    return false;
  };
}