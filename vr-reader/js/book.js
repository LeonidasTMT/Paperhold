// A physical manga volume as a 3D object: split back cover + subtle spine +
// two stacks of leaves that turn around the central spine (right-to-left,
// like real manga). Pages curve toward the viewer near the gutter, carry a
// soft gutter shadow, and show their stacked edges on the fore-edge. The
// opening angle (how wide the book is spread) is adjustable.

import * as THREE from "three";

const PAGE_W = 0.125; // meters — roughly a tankobon page
const PAGE_H = 0.178;
const COVER_MARGIN = 0.008;
const LEAF_GAP = 0.00035; // z-offset per leaf so the stacks never z-fight
const ARCH = 0.012; // convex-outward bow of soft paper, bound at the spine
const EDGE_DROP = 0.004; // fore-edge hangs slightly over the stack
const TURN_SECONDS = 0.5;
const FLUTTER_SECONDS = 0.09; // one leaf of a seek-bar flutter
const SEEK_W = 0.3; // meters — bar width under the open book
const SEEK_H = 0.022;
const MAX_TILT = 0.45; // max opening angle (radians)

function pageGeometry(side) {
  // side: +1 right page, -1 left page. SOFT paper, not a card: bound at the
  // spine, bowing convexly outward toward the reader across its width, and
  // hanging slightly over the stack at the fore-edge — the manga art is
  // mapped onto this warped surface, projection-mapping style.
  // dense enough that the mid-turn bend reads as a smooth paper curve.
  // Only the leaf in motion is re-bent per frame (~1.4k verts), so this is
  // cheap; static leaves pay nothing.
  const segsX = 40;
  const segsY = 16;
  const geo = new THREE.PlaneGeometry(PAGE_W, PAGE_H, segsX, segsY);
  geo.translate((PAGE_W / 2) * side, 0, 0);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = Math.abs(pos.getX(i)) / PAGE_W; // 0 at spine → 1 at edge
    const ny = pos.getY(i) / (PAGE_H / 2); // -1..1 across the height
    // Physically bound at the spine (x=0): the leaf then bows CONVEXLY
    // OUTWARD (toward the reader) across its width, like paper held in an
    // open book, and hangs slightly over the stack at the fore-edge.
    const arch =
      ARCH * Math.sin(Math.PI * Math.pow(x, 0.85)) * (0.85 + 0.15 * (1 - ny * ny));
    const drop = EDGE_DROP * Math.pow(x, 3);
    pos.setZ(i, arch - drop);
    const shade = 0.68 + 0.32 * Math.min(1, x / 0.22); // gutter shadow
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function placeholderMaterial(text) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 366;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1b1b22";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#555";
  ctx.font = "20px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
}

/** Front cover: hardcover-style canvas with the title, until/unless real
 *  cover art is ever wired in (no source exposes one today). */
function coverMaterial(title) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 768;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#23232e";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = "#8a734a";
  ctx.lineWidth = 6;
  ctx.strokeRect(28, 28, c.width - 56, c.height - 56);
  ctx.lineWidth = 2;
  ctx.strokeRect(40, 40, c.width - 80, c.height - 80);
  ctx.fillStyle = "#e8e2d2";
  ctx.font = "600 44px Georgia, serif";
  ctx.textAlign = "center";
  const words = String(title || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    if (line && ctx.measureText(`${line} ${w}`).width > 380) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  const startY = c.height / 2 - ((Math.min(lines.length, 6) - 1) * 56) / 2;
  lines.slice(0, 6).forEach((ln, i) => ctx.fillText(ln, c.width / 2, startY + i * 56));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
}

/** Back cover / tail: plain paper, no print. */
function plainMaterial() {
  const c = document.createElement("canvas");
  c.width = 8;
  c.height = 8;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#f5f0e6";
  ctx.fillRect(0, 0, 8, 8);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
}

export class MangaBook {
  /**
   * @param {object} opts
   * @param {number} opts.pageCount   total pages in the chapter
   * @param {(i:number)=>Promise<string>} opts.loadPage  returns an object URL
   *        for page i; used lazily so only visible/nearby pages are fetched
   * @param {string} [opts.title]     shown on the placeholder cover leaf
   */
  constructor({ pageCount, loadPage, title = "" }) {
    this.pageCount = pageCount;
    // Page sequence: [cover, content..., back cover]. Padded to an even
    // count so the sheets divide cleanly; the last slot may be blank.
    this.seqCount = pageCount + 2;
    if (this.seqCount % 2) this.seqCount += 1;
    this.loadPage = loadPage;
    this.title = title;

    this.group = new THREE.Group();
    this.group.name = "manga-book";

    this.scale = 1;
    this.openTilt = 0.32; // natural shallow V — real books never lie 180° flat
    this.leafIndex = 0; // number of leaves already turned to the left
    this._auto = null; // { t, dir } scripted button turn (a driven sweep)
    this._scrub = null; // { pivot, p } — leaf held at the edge by the trigger
    this.onChange = null; // callback(pageRightIndex)

    this._buildShell();
    this._buildLeaves();
    this._preload(0);
    this._buildSeekbar();
  }

  // ---------- construction ----------

  _buildShell() {
    // Lights travel WITH the book (children of its group) so the soft page
    // curvature gets real shading — art mapped on a lit warped surface reads
    // as paper, not as a flat sticker.
    const amb = new THREE.AmbientLight(0xffffff, 0.85);
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(0.25, 0.35, 0.55);
    const keyTarget = new THREE.Object3D();
    const fill = new THREE.DirectionalLight(0xcfd8ff, 0.4);
    fill.position.set(-0.35, 0.1, 0.45);
    key.target = keyTarget;
    this.group.add(amb, key, keyTarget, fill);

    const coverMat = new THREE.MeshLambertMaterial({ color: 0x23232e });
    const halfW = PAGE_W + COVER_MARGIN;
    const coverH = PAGE_H + COVER_MARGIN * 2;

    // Back cover split in two halves hinged at the spine so the whole book
    // can tilt open like a real one.
    this.rightCoverPivot = new THREE.Group();
    this.leftCoverPivot = new THREE.Group();
    const rc = new THREE.Mesh(new THREE.BoxGeometry(halfW, coverH, 0.005), coverMat);
    rc.position.set(halfW / 2, 0, -0.004);
    this.rightCoverPivot.add(rc);
    const lc = new THREE.Mesh(new THREE.BoxGeometry(halfW, coverH, 0.005), coverMat);
    lc.position.set(-halfW / 2, 0, -0.004);
    this.leftCoverPivot.add(lc);

    // Visible stacked page edges on each fore-edge (ivory blocks whose
    // thickness grows/shrinks with the stacks).
    const edgeMat = new THREE.MeshLambertMaterial({ color: 0xcfc8b6 });
    this.rightEdge = new THREE.Mesh(new THREE.BoxGeometry(0.006, PAGE_H * 0.985, 1), edgeMat);
    this.rightEdge.position.set(halfW - 0.003, 0, 0);
    this.rightCoverPivot.add(this.rightEdge);
    this.leftEdge = this.rightEdge.clone();
    this.leftEdge.position.x = -(halfW - 0.003);
    this.leftCoverPivot.add(this.leftEdge);

    this.group.add(this.rightCoverPivot, this.leftCoverPivot);

    // Real rounded binding: a dark half-cylinder shell wrapping the gutter
    // on the outside, joining the two cover boards like a printed spine.
    const spine = new THREE.Mesh(
      new THREE.CylinderGeometry(0.007, 0.007, coverH, 16, 1, true, Math.PI / 2, Math.PI),
      new THREE.MeshLambertMaterial({ color: 0x1b1b24, side: THREE.DoubleSide }),
    );
    this.group.add(spine);

    // Left side before any page is turned: inside front cover (blank page).
    // inside front cover: plain paper, not a dark placeholder card — the
    // title cover leaf (seq 0) is THE cover now; a second dark face here
    // read as a double cover
    this.leftBase = new THREE.Mesh(pageGeometry(-1), plainMaterial());
    this.leftBase.position.z = -LEAF_GAP * 1.5;
    this.group.add(this.leftBase);
  }

  _buildLeaves() {
    this.leaves = [];
    const leafCount = this.seqCount / 2;
    for (let i = 0; i < leafCount; i++) {
      const pivot = new THREE.Group();

      const front = new THREE.Mesh(pageGeometry(+1), placeholderMaterial(`page ${2 * i + 1}`));
      const backGeo = pageGeometry(-1);
      // One physical sheet, not two mirrors: mirror the back geometry's rest
      // bow so that, after the mesh's pi flip, BOTH faces curve the same way
      // in book space — the leaf bends as a single piece of paper instead of
      // splitting into a lens. bendSign (-1, see _bend) keeps the mid-turn
      // bend aligned too.
      {
        const p = backGeo.attributes.position;
        const n = backGeo.attributes.normal;
        for (let k = 0; k < p.count; k++) {
          p.setZ(k, -p.getZ(k));
          n.setZ(k, -n.getZ(k)); // mirror normals WITH the surface, or the
        }                        // back page lights upside-down once flipped
        p.needsUpdate = true;
        n.needsUpdate = true;
      }
      const back = new THREE.Mesh(backGeo, placeholderMaterial(`page ${2 * i + 2}`));
      back.rotation.y = Math.PI; // faces the other way once the leaf flips
      back.position.z = -0.0008; // paper thickness: the two faces never z-fight
      back.userData.bendSign = -1;
      pivot.add(front, back);

      pivot.userData = { index: i, front, back };
      this.group.add(pivot);
      this.leaves.push(pivot);
    }
    // assign stack heights only after all leaves exist (_stackZ needs the count)
    this.leaves.forEach((p, i) => (p.position.z = this._stackZ(i)));
    this._updateBlocks();
    this._applyTilt();
  }

  /**
   * Stack order, like a real book: on the right stack the next-to-read leaf is
   * on top; once a leaf flips to the left, it lands ON TOP of previously
   * flipped leaves.
   */
  _stackZ(i) {
    const n = this.leaves?.length ?? 1;
    return i < this.leafIndex
      ? LEAF_GAP * (1.5 + (i + 1) * 0.5) // left (flipped) stack
      : LEAF_GAP * (1.5 + (n - i) * 0.5); // right (unflipped) stack
  }

  /** Size/position the fore-edge blocks to match the current stacks. */
  _updateBlocks() {
    const n = this.leaves.length;
    const unflipped = n - this.leafIndex;
    if (unflipped > 0) {
      const zTop = this._stackZ(this.leafIndex);
      const zBot = this._stackZ(n - 1);
      this.rightEdge.visible = true;
      this.rightEdge.scale.z = Math.max(0.002, zTop - zBot + LEAF_GAP);
      this.rightEdge.position.z = (zTop + zBot) / 2;
    } else {
      this.rightEdge.visible = false;
    }
    if (this.leafIndex > 0) {
      const zTop = this._stackZ(0);
      const zBot = this._stackZ(this.leafIndex - 1);
      this.leftEdge.visible = true;
      this.leftEdge.scale.z = Math.max(0.002, zTop - zBot + LEAF_GAP);
      this.leftEdge.position.z = (zTop + zBot) / 2;
    } else {
      this.leftEdge.visible = false;
    }
  }

  /**
   * Opening angle: each half of the book rotates around the spine so the
   * outer edges come toward the reader (a real book's shallow V).
   */
  setOpenTilt(phi) {
    this.openTilt = THREE.MathUtils.clamp(phi, 0, MAX_TILT);
    this._applyTilt();
  }

  _applyTilt() {
    const phi = this.openTilt;
    this.rightCoverPivot.rotation.y = -phi;
    this.leftCoverPivot.rotation.y = phi;
    this.leftBase.rotation.y = phi;
    this.leaves.forEach((p, i) => {
      if (this._scrub && this._scrub.pivot === p) return; // the held leaf owns it
      const flipped = i < this.leafIndex;
      p.rotation.y = (flipped ? -Math.PI : 0) + (flipped ? phi : -phi);
      // both stacks stay convex toward the reader: a flipped leaf's rest
      // bow mirrors so its convex side faces up on the left too
      const mix = flipped ? -1 : 1;
      if (p.userData.mix !== mix) {
        p.userData.mix = mix;
        this._setLeafMix(p, mix);
      }
    });
  }

  // ---------- page textures ----------

  async _applyTexture(mesh, seq) {
    if (mesh.userData.pageLoaded === seq) return;
    mesh.userData.pageLoaded = seq;
    // seq 0 is the front cover; the tail slot is the blank back cover
    if (seq === 0) {
      mesh.material = coverMaterial(this.title);
      mesh.material.needsUpdate = true;
      return;
    }
    const content = seq - 1;
    if (content >= this.pageCount) {
      mesh.material = plainMaterial();
      mesh.material.needsUpdate = true;
      return;
    }
    try {
      const src = await this.loadPage(content);
      // loadPage may hand back a ready canvas (PDF pages rendered by pdf.js):
      // wrapping it as a CanvasTexture skips the PNG-encode → decode round
      // trip, which on a Quest CPU cost more than the render itself
      const isCanvas =
        src instanceof HTMLCanvasElement ||
        (typeof OffscreenCanvas !== "undefined" && src instanceof OffscreenCanvas);
      const tex = isCanvas
        ? new THREE.CanvasTexture(src)
        : await new Promise((resolve, reject) =>
            new THREE.TextureLoader().load(src, resolve, undefined, reject),
          );
      tex.colorSpace = THREE.SRGBColorSpace;
      // Mipmaps ON (no-mipmap sampling caused horrible scanline aliasing)
      // plus max anisotropy for angled views. Distance sharpness is instead
      // handled by supersampling the XR framebuffer in main.js.
      tex.anisotropy = 16; // three clamps to the hardware maximum
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      const mat = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
      mesh.material.map?.dispose?.();
      mesh.material.dispose?.();
      mesh.material = mat;
    } catch (err) {
      console.warn("page load failed", seq, err);
    }
  }

  _preload(aroundIndex) {
    const leaf = Math.floor(aroundIndex / 2);
    for (let i = leaf; i <= Math.min(leaf + 2, this.leaves.length - 1); i++) {
      const { front, back } = this.leaves[i].userData;
      this._applyTexture(front, 2 * i);
      this._applyTexture(back, 2 * i + 1);
    }
  }

  // ---------- state ----------

  /** Right-hand page currently readable (manga reads right → left). */
  get currentRightPage() {
    const leaf = this.leaves[this.leafIndex];
    if (!leaf) return this.seqCount;
    return 2 * leaf.userData.index;
  }

  // Button turns are scripted sweeps: the exact pose code the hand uses,
  // with the sweep progress driven by the clock. One path, one behaviour.
  next() {
    if (this._scrub || this._auto || this.leafIndex >= this.leaves.length) return;
    if (!this.beginScrub(0)) return;
    this._auto = { mode: "sweep", t: 0, dir: 1 };
  }

  prev() {
    if (this._scrub || this._auto || this.leafIndex <= 0) return;
    if (!this.beginScrub(1)) return;
    this._auto = { mode: "sweep", t: 0, dir: -1 };
  }

  // ---------- seek bar ----------
  // A thin strip under the open book: track + knob + "page / total". Faint
  // until a ray lands on it, so it never competes with the art; dragging it
  // scrubs the knob, releasing runs seekToPage with the SAME leaf-sweep pose
  // code a button turn uses (single sweep for ±1 leaf, a short rapid flutter
  // chain for bigger jumps so the book visibly flips to the page).

  _buildSeekbar() {
    this._seekCanvas = document.createElement("canvas");
    this._seekCanvas.width = 1024;
    this._seekCanvas.height = 64;
    this._seekTex = new THREE.CanvasTexture(this._seekCanvas);
    this._seekTex.colorSpace = THREE.SRGBColorSpace;
    this.seekBar = new THREE.Mesh(
      new THREE.PlaneGeometry(SEEK_W, SEEK_H),
      new THREE.MeshBasicMaterial({
        map: this._seekTex,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    );
    this.seekBar.name = "seek-bar";
    this.seekBar.scale.y = 0.55; // idle: minimal strip until a ray lands on it
    this.seekBar.position.set(0, -PAGE_H / 2 - COVER_MARGIN - 0.026, 0.014);
    this.seekBar.rotation.x = -0.42; // face tilts up toward the reader
    this._seekHover = false;
    this._seekLive = null; // knob fraction while the bar is being dragged
    this._seekLivePage = null; // page number under the knob while dragging
    this._seekShowPage = null; // plate text while hover/drag/just-committed
    this._seekPlateUntil = 0;

    // Floating page plate above the bar: the bar itself is too thin to read
    // a counter at arm's length, so the number gets its own big billboard
    // while hovering, dragging, or shortly after a jump commits.
    this._plateCanvas = document.createElement("canvas");
    this._plateCanvas.width = 512;
    this._plateCanvas.height = 200;
    this._plateTex = new THREE.CanvasTexture(this._plateCanvas);
    this._plateTex.colorSpace = THREE.SRGBColorSpace;
    this.seekPlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.11, 0.043),
      new THREE.MeshBasicMaterial({
        map: this._plateTex,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.seekPlate.position.set(0, this.seekBar.position.y + 0.052, 0.016);
    this.seekPlate.rotation.x = -0.42;
    this.seekPlate.visible = false;
    this.group.add(this.seekPlate);

    this.group.add(this.seekBar);
    this._drawSeekbar();
    this._drawPlate();
  }

  /** Current spread's page number (1-based) or 0 on the cover. */
  _seekPage() {
    const right = this.currentRightPage;
    if (right === 0) return 0;
    const content = right - 1;
    if (content >= this.pageCount) return this.pageCount + 1; // back cover
    return content + 1;
  }

  _drawSeekbar() {
    if (!this._seekCanvas) return;
    const c = this._seekCanvas;
    const ctx = c.getContext("2d");
    const W = c.width;
    const H = c.height;
    ctx.clearRect(0, 0, W, H);
    // idle state stays minimal: a thin line with the progress tint, no knob
    // and no counter; the knob/counter/plate only exist while hovered or
    // dragged so the bar never competes with the art
    const hot = this._seekHover || this._seekLive != null;
    const page = this._seekPage();
    const f =
      this._seekLive != null
        ? this._seekLive
        : page === 0
          ? 0
          : page > this.pageCount
            ? 1
            : page / this.pageCount;
    const pad = 10;
    const trackH = hot ? H * 0.3 : H * 0.14;
    const trackY = (H - trackH) / 2;
    // track
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.beginPath();
    ctx.roundRect(pad, trackY, W - pad * 2, trackH, trackH / 2);
    ctx.fill();
    // fine-scrub zone tint: the top half of the bar (uv.y >= 0.5, i.e. the
    // canvas top rows) switches from absolute dragging to delta scrubbing
    if (hot) {
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fillRect(pad, 0, W - pad * 2, trackY);
    }
    // progress fill
    const fw = Math.max(trackH, (W - pad * 2) * f);
    ctx.fillStyle = "rgba(74,158,214,0.85)";
    ctx.beginPath();
    ctx.roundRect(pad, trackY, fw, trackH, trackH / 2);
    ctx.fill();
    if (hot) {
      // knob
      const kx = pad + (W - pad * 2) * f;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(kx, trackY + trackH / 2, H * 0.4, 0, Math.PI * 2);
      ctx.fill();
      // page counter, centered over the track with a dark halo for legibility
      const label =
        page === 0 ? "cover" : page > this.pageCount ? "back cover" : `${page} / ${this.pageCount}`;
      ctx.font = "600 26px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "rgba(10,10,14,0.85)";
      ctx.strokeText(label, W / 2, H * 0.5);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, W / 2, H * 0.5);
    }
    this._seekTex.needsUpdate = true;
  }

  _drawPlate() {
    if (!this._plateCanvas) return;
    const c = this._plateCanvas;
    const ctx = c.getContext("2d");
    const W = c.width;
    const H = c.height;
    ctx.clearRect(0, 0, W, H);
    const page = this._seekShowPage;
    const label =
      page == null
        ? "–"
        : page === 0
          ? "cover"
          : page > this.pageCount
            ? "back cover"
            : `${page} / ${this.pageCount}`;
    ctx.font = "700 92px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(10,10,14,0.9)";
    ctx.strokeText(label, W / 2, H / 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, W / 2, H / 2);
    this._plateTex.needsUpdate = true;
  }

  setSeekHover(on) {
    this._seekHover = on;
    if (this.seekBar) {
      this.seekBar.material.opacity = on ? 1 : 0.4;
      // idle: half-height strip; hovered: full strip with knob + counter
      this.seekBar.scale.y = on ? 1 : 0.55;
    }
    // hovering shows the plate with the CURRENT page so pointing at the bar
    // answers "where am I?" before any drag starts
    if (on && this._seekShowPage == null) {
      this._seekShowPage = this._seekPage() || 1;
      this._drawPlate();
    }
    this._drawSeekbar();
    this._syncPlate();
  }

  /** Knob follows the dragging ray without committing a page yet. */
  setSeekFractionLive(f, page = null) {
    this._seekLive = THREE.MathUtils.clamp(f, 0, 1);
    this._seekLivePage = page;
    this._seekShowPage = page;
    this._seekPlateUntil = Date.now() + 1600; // plate lives while dragging
    this._drawSeekbar();
    this._drawPlate();
    this._syncPlate();
  }

  clearSeekLive() {
    this._seekLive = null;
    this._seekLivePage = null;
    this._drawSeekbar();
  }

  _syncPlate() {
    const show = this._seekHover || this._seekShowPage != null;
    if (this.seekPlate) this.seekPlate.visible = show;
  }

  /** Jump to a 1-based page number with the book's own turn animation. */
  seekToPage(pageNum) {
    // keep the plate on screen a moment after committing so the reader sees
    // where the book landed instead of guessing
    this._seekShowPage = pageNum;
    this._seekPlateUntil = Date.now() + 1600;
    this._drawPlate();
    this._syncPlate();
    const target = THREE.MathUtils.clamp(Math.ceil(pageNum / 2), 0, this.leaves.length);
    const delta = target - this.leafIndex;
    if (delta === 0 || this._scrub) return;
    if (Math.abs(delta) === 1) {
      if (delta > 0) this.next();
      else this.prev();
      return;
    }
    const dir = Math.sign(delta);
    const steps = Math.min(6, Math.abs(delta));
    if (!this.beginScrub(dir > 0 ? 0 : 1)) return;
    this._auto = { mode: "flutter", t: 0, dir, steps, done: 0, target };
  }

  // ---------- manual page hold (trigger grab) ----------

  /** Resting stack depth of leaf i on one given side of the spine. */
  _stackZFor(i, flipped) {
    const keep = this.leafIndex;
    this.leafIndex = flipped ? i + 1 : i;
    const z = this._stackZ(i);
    this.leafIndex = keep;
    return z;
  }

  /**
   * Grab a leaf so the reader can sweep it by hand. p0 is where the hand is
   * (0 = right stack, 1 = left stack): on the left the PREVIOUS leaf is
   * picked up and swept back right (going backwards), on the right the next
   * leaf is swept left (going forwards). Either gesture may then reverse.
   */
  beginScrub(p0) {
    if (this._scrub || this.leaves.length === 0) return false;
    this._auto = null; // a fresh grab interrupts any scripted turn
    const p = THREE.MathUtils.clamp(p0 || 0, 0, 1);
    const back = p > 0.5 && this.leafIndex > 0;
    const i = back ? this.leafIndex - 1 : this.leafIndex;
    if (i < 0 || i >= this.leaves.length) return false;
    this._scrub = { pivot: this.leaves[i], i, back, p };
    return true;
  }

  /** Drive the grabbed leaf: 0 = resting on the right stack, 1 = on the left. */
  setScrub(p) {
    const s = this._scrub;
    if (!s) return;
    s.p = THREE.MathUtils.clamp(p, 0, 1);
    const phi = this.openTilt;
    s.pivot.rotation.y = -phi + (-Math.PI + 2 * phi) * s.p;
    const zL = this._stackZFor(s.i, true);
    const zR = this._stackZFor(s.i, false);
    // same angle-driven rest shape as the turn anim; straddle clearance in
    // the bend, spine stays bound
    const rot = s.pivot.rotation.y;
    const mix =
      THREE.MathUtils.clamp((rot + Math.PI / 2) / 0.5, 0, 1) -
      THREE.MathUtils.clamp((-rot - Math.PI / 2) / 0.5, 0, 1);
    // z follows the stack the leaf's bow currently conforms to, NOT raw
    // hand progress: a linear lerp between the two rest slots drags a
    // reverse sweep down under the right stack's top page while the leaf is
    // still over it (forward hides this by starting at the high slot)
    const wR = Math.max(mix, 0);
    const wL = Math.max(-mix, 0);
    s.pivot.position.z = wR * zR + wL * zL;
    s.pivot.userData.mix = mix;
    this._setLeafMix(s.pivot, mix);
    const swp = Math.sin(Math.PI * s.p);
    // paper-scale amplitudes: a few mm of flutter and gutter arc, not sheet
    // metal (the old 22/30 mm reads as a bent tray)
    this._bend(s.pivot, swp * 0.007 + (1 - Math.abs(mix)) * 0.015, swp * 0.005);
  }

  /** Release the leaf: it falls to whichever side it is leaning toward. */
  endScrub(p, landed = false) {
    const s = this._scrub;
    if (!s) return;
    p = THREE.MathUtils.clamp(p, 0, 1);
    const commit = s.back ? p < 0.55 : p > 0.45;
    if (!landed) {
      // manual release: the book finishes the sweep from where the hand
      // left it (commit if past the threshold, otherwise carry it back)
      // resting progress of a COMMITTED turn: forward commits at p=1, a
      // return commits at p=0 — the continuation must follow the commit,
      // not a fixed end
      const doneP = s.back ? 0 : 1;
      const target = commit ? doneP : 1 - doneP;
      this._auto = {
        mode: "finish",
        t: 0,
        p0: p,
        target,
        dur: TURN_SECONDS * Math.max(0.3, Math.abs(target - p)),
      };
      return;
    }
    this._scrub = null;
    const phi = this.openTilt;
    if (commit && !s.back) {
      this.leafIndex++;
      this._preload(2 * this.leafIndex);
    } else if (commit && s.back) {
      this.leafIndex--;
    }
    // land instantly where the hand left it: no settle animation after
    // release (it read as a second, artificial page-fall)
    const flipped = s.back !== commit;
    s.pivot.rotation.y = flipped ? -Math.PI + phi : -phi;
    s.pivot.position.z = this._stackZFor(s.i, flipped);
    s.pivot.userData.mix = flipped ? -1 : 1;
    this._setLeafMix(s.pivot, flipped ? -1 : 1);
    this._bend(s.pivot, 0);
    this._updateBlocks();
    this._applyTilt();
    this._drawSeekbar();
    this.onChange?.(this.currentRightPage);
  }

  setScaleFactor(f) {
    this.scale = THREE.MathUtils.clamp(this.scale * f, 0.4, 4);
    this.group.scale.setScalar(this.scale);
  }

  get pageLabel() {
    const right = this.currentRightPage;
    if (right === 0) return "cover";
    const content = right - 1;
    if (content >= this.pageCount) return "back cover";
    return `${content + 1} / ${this.pageCount}`;
  }

  update(dt) {
    // page plate: visible while hovering/dragging, and for a beat after a
    // commit so "where did I land?" never becomes a guessing game
    if (
      this._seekShowPage != null &&
      this._seekLive == null &&
      !this._seekHover &&
      Date.now() > this._seekPlateUntil
    ) {
      this._seekShowPage = null;
      this._drawPlate();
    }
    this._syncPlate();

    // scripted button turn: advance the sweep progress, pose via setScrub,
    // land instantly like a hand release
    if (this._scrub && this._auto) {
      const a = this._auto;
      let p;
      if (a.mode === "finish") {
        // hand released early: carry the page the rest of the way at a
        // constant rate instead of skipping frames to the end
        a.t = Math.min(1, a.t + dt / a.dur);
        p = a.p0 + (a.target - a.p0) * a.t;
      } else if (a.mode === "flutter") {
        // seek-bar jump: one leaf per short sweep, chained until the visible
        // flutter runs out, then the stacks snap the remaining distance
        a.t += dt / FLUTTER_SECONDS;
        const e = a.t < 0.5 ? 2 * a.t * a.t : 1 - Math.pow(-2 * a.t + 2, 2) / 2; // easeInOutQuad
        p = a.dir > 0 ? e : 1 - e;
      } else {
        a.t = Math.min(1, a.t + dt / TURN_SECONDS);
        const e = a.t < 0.5 ? 2 * a.t * a.t : 1 - Math.pow(-2 * a.t + 2, 2) / 2; // easeInOutQuad
        p = a.dir > 0 ? e : 1 - e;
      }
      p = THREE.MathUtils.clamp(p, 0, 1);
      this.setScrub(p);
      if (a.t >= 1) {
        this._auto = null;
        this.endScrub(p, true);
        if (a.mode === "flutter") {
          a.done++;
          if (a.done >= a.steps) {
            // remaining distance: snap the stacks under the flutter and
            // preload the target so the settle lands on real pages
            this.leafIndex = a.target;
            this._preload(2 * this.leafIndex);
            this._updateBlocks();
            this._applyTilt();
            this._drawSeekbar();
            this.onChange?.(this.currentRightPage);
          } else if (this.beginScrub(a.dir > 0 ? 0 : 1)) {
            this._auto = {
              mode: "flutter",
              t: 0,
              dir: a.dir,
              steps: a.steps,
              done: a.done,
              target: a.target,
            };
          }
        }
      }
      return;
    }
    // hand scrub: main.js drives setScrub from the controller each frame
  }

  /** Soft-page flutter: add/remove a travelling bend across the leaf. */
  _bend(pivot, amount, twist = 0) {
    for (const m of [pivot.userData.front, pivot.userData.back]) {
      const g = m.geometry;
      const s = m.userData.bendSign ?? 1; // back mesh is pi-flipped: bend mirrored
      const pos = g.attributes.position;
      if (!g.userData.base) g.userData.base = Float32Array.from(pos.array);
      const base = g.userData.base;
      for (let i = 0; i < pos.count; i++) {
        const x = Math.min(1, Math.abs(base[i * 3]) / PAGE_W);
        const ny = base[i * 3 + 1] / (PAGE_H / 2);
        // 1-D bow plus a hyperbolic-paraboloid twist: the free edge's top
        // leads/lags the bottom mid-turn, so the leaf turns as a 3-D
        // surface instead of a flat 1-D arc
        pos.setZ(
          i,
          base[i * 3 + 2] +
            s * amount * Math.sin(Math.PI * x) * (1 - 0.35 * ny * ny) +
            s * twist * ny * x, // twist mirrors with the back mesh too,
        );                    // or the two faces split mid-turn
      }
      pos.needsUpdate = true;
      g.computeVertexNormals();
    }
  }

  /** Rest-shape blend: +1 = convex toward the reader (right stack), -1 = the
   *  flipped leaf is convex toward the reader on the LEFT stack too (both
   *  sides bow outward, joined at the spine). Mid-turn it passes through 0,
   *  leaving the leaf flat in flight like real paper. */
  _setLeafMix(pivot, mix) {
    for (const m of [pivot.userData.front, pivot.userData.back]) {
      const g = m.geometry;
      if (!g.userData.baked) {
        g.userData.baked = Float32Array.from(g.attributes.position.array);
      }
      const pos = g.attributes.position;
      const baked = g.userData.baked;
      for (let i = 0; i < pos.count; i++) {
        pos.array[i * 3 + 2] = baked[i * 3 + 2] * mix;
      }
      pos.needsUpdate = true;
      g.userData.base = Float32Array.from(pos.array);
      g.computeVertexNormals();
    }
  }

  dispose() {
    this.group.traverse((o) => {
      o.geometry?.dispose?.();
      if (o.material) {
        o.material.map?.dispose?.();
        o.material.dispose?.();
      }
    });
    this.group.removeFromParent();
  }
}