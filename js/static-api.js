// Static, server-free content source for the public demo build (GitHub
// Pages). Same three-method surface as SuwayomiClient, so main.js can swap
// one for the other: library() / chapters() / pageUrl().
//
// Content lives in demo/manifest.json next to the page; every page is a
// plain relative URL (SVG/PNG/JPG all fine) the browser resolves itself.
export class StaticClient {
  constructor(manifestUrl = "./demo/manifest.json") {
    this._url = manifestUrl;
    this._manifest = null;
  }

  async _load() {
    if (!this._manifest) {
      const res = await fetch(this._url, { cache: "no-store" });
      if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
      this._manifest = await res.json();
      this._base = new URL(this._url, location.href); // absolute: page URLs resolve against this
    }
    return this._manifest;
  }

  async library(limit = 100) {
    const m = await this._load();
    return (m.library || []).slice(0, limit).map((x) => ({
      id: x.id,
      title: x.title,
      author: x.author || "",
    }));
  }

  async chapters(mangaId) {
    const m = await this._load();
    const x = (m.library || []).find((e) => e.id === String(mangaId));
    if (!x) throw new Error(`unknown manga ${mangaId}`);
    return {
      id: x.id,
      title: x.title,
      chapters: {
        nodes: (x.chapters || []).map((c, i) => ({
          id: i,
          sourceOrder: i,
          name: c.name,
          chapterNumber: i + 1,
          pageCount: (c.pages || []).length,
          read: false,
        })),
      },
    };
  }

  async pageUrl(mangaId, sourceOrder, pageIndex, _opts = {}) {
    const m = await this._load();
    const x = (m.library || []).find((e) => e.id === String(mangaId));
    const c = x && (x.chapters || [])[Number(sourceOrder)];
    const p = c && (c.pages || [])[Number(pageIndex)];
    if (!p) throw new Error(`no page ${mangaId}/${sourceOrder}/${pageIndex}`);
    // resolve against the MANIFEST, not the document: pages live beside it
    return new URL(p, this._base).href;
  }
}