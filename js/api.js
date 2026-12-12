// Minimal Suwayomi-Server client: GraphQL for metadata, REST for page images.
// Auth: HTTP Basic (server setting "Authentication scheme: Basic auth").
// CORS: server allows all origins on /api/*, so a static page works from any host.

export class SuwayomiClient {
  constructor(baseUrl, username = "", password = "") {
    this.base = baseUrl.replace(/\/+$/, "");
    this.username = username;
    this.password = password;
    this._pageCache = new Map(); // "manga/chapter/page" -> blob URL
  }

  get _authHeader() {
    if (!this.username) return {};
    const token = btoa(`${this.username}:${this.password}`);
    return { Authorization: `Basic ${token}` };
  }

  /** session key sent as a header on every API request (validated server-side) */
  get _sessionHeaders() {
    const k = localStorage.getItem("vr-key") || "";
    return k ? { "X-Session-Key": k } : {};
  }

  async graphql(query, variables = {}) {
    const res = await fetch(`${this.base}/api/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this._authHeader, ...this._sessionHeaders },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
    const json = await res.json();
    if (json.errors) throw new Error(json.errors.map((e) => e.message).join("; "));
    return json.data;
  }

  /** Library manga (only ones marked in-library). */
  async library(limit = 100) {
    // folder drives shelf grouping in local-folder mode; real Suwayomi
    // schemas don't know the field, so fall back to the base selection
    const mk = (fields) => `query ($first: Int) {
      mangas(filter: { inLibrary: { equalTo: true } }, first: $first) {
        nodes { ${fields} }
      }
    }`;
    try {
      const data = await this.graphql(mk("id title author folder"), { first: limit });
      return data.mangas.nodes;
    } catch {
      const data = await this.graphql(mk("id title author"), { first: limit });
      return data.mangas.nodes;
    }
  }

  /** Chapters of a manga, in source order. */
  async chapters(mangaId) {
    const q = `query ($id: ID!) {
      manga(id: $id) {
        id
        title
        chapters(order: [{ by: SOURCE_ORDER, byType: ASC }]) {
          nodes { id sourceOrder name chapterNumber pageCount read }
        }
      }
    }`;
    const data = await this.graphql(q, { id: String(mangaId) });
    return data.manga;
  }

  /**
   * Fetch a page image as a blob URL (fetch() lets us attach the Basic-auth
   * header, which a plain <img src> cannot). Caches per page.
   * Passing updateProgress=true tells the server to record reading progress.
   */
  async pageUrl(mangaId, sourceOrder, pageIndex, { updateProgress = false } = {}) {
    const key = `${mangaId}/${sourceOrder}/${pageIndex}${updateProgress ? "+p" : ""}`;
    const cacheKey = `${mangaId}/${sourceOrder}/${pageIndex}`;
    if (this._pageCache.has(cacheKey) && !updateProgress) return this._pageCache.get(cacheKey);
    let url = `${this.base}/api/manga/${mangaId}/chapter/${sourceOrder}/page/${pageIndex}`;
    if (updateProgress) url += "?updateProgress=true";
    const res = await fetch(url, { headers: { ...this._authHeader, ...this._sessionHeaders } });
    if (!res.ok) throw new Error(`page ${mangaId}/${sourceOrder}/${pageIndex}: HTTP ${res.status}`);
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    if (!updateProgress) {
      this._pageCache.set(cacheKey, objectUrl);
    }
    void key;
    return objectUrl;
  }
}