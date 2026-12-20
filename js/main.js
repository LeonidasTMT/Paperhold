// Paperhold — browse your library in 2D, then read a chapter as a
// physical manga volume you hold in AR/VR (Quest browser, or desktop fallback).
//
// Controls:
//   AR (Quest passthrough): grip button = hold/release the book in that hand,
//     trigger = next page, thumbstick Y = resize, DOM overlay buttons.
//   VR: same controller mapping; book floats in front of you if not held.
//   Desktop: drag to rotate, mouse wheel / +− buttons to resize,
//     arrow keys / buttons to turn pages.

import * as THREE from "three";
import { SuwayomiClient } from "./api.js";
import { StaticClient } from "./static-api.js?v=49";
import { MangaBook } from "./book.js";
import { buildEnvironment, updateEnvironmentVisibility, tickEnvironment } from "./environment.js?v=50";

// Crash guard: any exception shows on the 2D overlay instead of silently
// freezing the session.
let lastVrErr = "";
window.addEventListener("error", (e) => {
  lastVrErr = e.message || e.type;
  const el = document.getElementById("error");
  if (el) {
    el.textContent = `VR error: ${lastVrErr}`;
    el.classList.add("visible");
  }
});

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const browserEl = $("browser");
const viewerBar = $("viewer-bar");
const xrOverlay = $("xr-overlay");
const statusEl = $("status");

// ---------- three.js scene ----------
const canvas = $("app-canvas");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
// Quest foveates (blurs the periphery) by default — render everything sharp
renderer.xr.setFoveation?.(0);
// Supersample the XR framebuffer: more pixels per page means the GPU picks
// higher-res mip levels, so pages stay sharper at distance without aliasing.
// The scene is a few flat quads, so the extra fill rate is cheap.
renderer.xr.setFramebufferScaleFactor(1.5);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101014);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 50);
camera.position.set(0, 0, 0.6);
scene.add(camera);

let stickMax = 0.1; // observed max stick deflection — thresholds adapt to it
let tiltSaveTimer = 0;
let sizeSaveTimer = 0;
let triggerHold = 0; // seconds the trigger has been held down
let scrubbing = false; // trigger-hold is holding the page edge
let scrubP = 0; // smoothed progress of the held leaf (0..1)
let scrubTarget = 0; // where the hand is driving the held leaf
let wasTrig = false;
const HOLD_TO_GRAB = 0.25; // hold longer than this = grab the page edge

/** Page progress (0..1) implied by the grabbing hand's position around the
 *  spine: the grabbed edge tracks the controller like a point on a circle
 *  centred on the spine — swing the hand from the right side, over the top,
 *  to the left and the leaf follows, exactly like real paper pinned at your
 *  thumb. Returns null when no trigger is held. */
function leafAngle(frame, session, book) {
  if (!frame || !book) return null;
  const ref = renderer.xr.getReferenceSpace();
  if (!ref) return null;
  for (const src of session.inputSources) {
    if (!isDown(src.gamepad?.buttons?.[0])) continue;
    const pose = frame.getPose(src.gripSpace || src.targetRaySpace, ref);
    if (!pose) continue;
    const t = pose.transform.position;
    const v = new THREE.Vector3(t.x, t.y, t.z);
    book.group.updateWorldMatrix(true, false);
    book.group.worldToLocal(v);
    const phi = book.openTilt;
    // angle of the hand in the book's XZ plane around the spine;
    // the leaf's sweep runs from +phi to PI-phi through the top (+Z)
    let alpha = Math.atan2(v.z, v.x);
    if (alpha < 0) alpha = 0;
    if (alpha > Math.PI) alpha = Math.PI;
    return THREE.MathUtils.clamp((alpha - phi) / (Math.PI - 2 * phi), 0, 1);
  }
  return null;
}

// Locomotion moves the WORLD (room + shelves) under your head; the book
// stays anchored in world space so you can walk around it / away from it.
const worldRoot = new THREE.Group();
scene.add(worldRoot);
try {
  const w = JSON.parse(localStorage.getItem("vr-world") || "null");
  if (w) {
    if (Array.isArray(w)) worldRoot.position.fromArray(w);
    else {
      worldRoot.position.fromArray(w.p || [0, 0, 0]);
      worldRoot.rotation.y = w.ry || 0;
    }
  }
} catch {}

// Cozy reading room (shared with the controller test page); hidden in AR.
const env = buildEnvironment(scene);
worldRoot.add(env); // reparent the room under worldRoot

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- app state ----------
let client = null;
let book = null;
let heldBy = null; // controller object currently holding the book, or null
const savedWorld = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };

// Book placement when not held: fixed in front of the viewer's head.
const holder = new THREE.Group(); // follows head in XR when not held
scene.add(holder);

function placeBookInFront() {
  if (!book || heldBy) return;
  const xrOn = renderer.xr.isPresenting;
  const wPos = new THREE.Vector3();
  const wQuat = new THREE.Quaternion();
  const X = new THREE.Vector3(1, 0, 0);
  if (xrOn) {
    const cam = renderer.xr.getCamera();
    const pos = new THREE.Vector3();
    const dir = new THREE.Vector3();
    cam.getWorldPosition(pos);
    cam.getWorldDirection(dir);
    wPos.copy(pos).addScaledVector(dir, 0.45).add(new THREE.Vector3(0, -0.08, 0));
    wQuat.copy(cam.quaternion);
    // tilt top toward the reader, like holding a book at chest height
    wQuat.multiply(new THREE.Quaternion().setFromAxisAngle(X, -0.5));
  } else {
    wPos.set(0, 0, 0);
    wQuat.setFromAxisAngle(X, -0.25);
  }
  // the book lives in worldRoot (room space): convert world → room-local
  worldRoot.updateWorldMatrix(true, false);
  book.group.position.copy(worldRoot.worldToLocal(wPos));
  const rq = worldRoot.getWorldQuaternion(new THREE.Quaternion()).invert();
  book.group.quaternion.copy(rq).multiply(wQuat);
}

// ---------- controllers ----------
let seekDrag = null; // { c, frac } while the trigger drags the book's seek bar
let bookSeekHover = false; // a controller ray landed on the bar this frame
let bookSeekFrac = 0;
const controllers = [];
for (let i = 0; i < 2; i++) {
  const c = renderer.xr.getController(i);
  // simple ray + tip so the controller is visible without model loading
  const rayGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -1),
  ]);
  const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0x4a9eda }));
  ray.scale.z = 0.15;
  const tip = new THREE.Mesh(
    new THREE.SphereGeometry(0.008, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x4a9eda }),
  );
  c.userData.ray = ray;
  c.add(ray, tip);

  c.addEventListener("connected", (e) => {
    c.userData.hand = e.data.handedness;
  });
  // Trigger is SELECT-only (opens covers on the shelf wall); pages are A/B.
  // While reading, a trigger press that lands on the seek bar drags the knob
  // instead of turning a page; releasing commits the jump.
  c.addEventListener("selectstart", () => {
    if (shelfGroup.visible) {
      hoveredCover?.userData.item?.activate?.();
      return;
    }
    if (book && book.group.visible && bookSeekHover) {
      const pc = book.pageCount;
      seekDrag = {
        c,
        frac: bookSeekFrac,
        page: Math.max(1, Math.min(pc, Math.round(bookSeekFrac * pc))),
        fine: false,
        ax: 0,
        ap: 0,
      };
    }
  });
  c.addEventListener("selectend", () => {
    if (!seekDrag || seekDrag.c !== c) return;
    const page = seekDrag.page;
    seekDrag = null;
    if (book) {
      book.clearSeekLive();
      book.seekToPage(Math.max(1, Math.min(book.pageCount, page)));
    }
  });
  c.addEventListener("squeezestart", () => {
    if (!book) return;
    if (heldBy === c) return;
    // grip: grab the book into this hand
    worldRoot.attach(book.group); // keep world transform momentarily
    c.add(book.group);
    book.group.position.set(0, -0.06, -0.18);
    book.group.rotation.set(-0.9, 0, 0); // rest on the palm, angled toward the face
    heldBy = c;
  });
  c.addEventListener("squeezeend", () => {
    if (heldBy !== c) return;
    worldRoot.attach(book.group); // drop back into room space; stays where you left it
    heldBy = null;
    savePlacement();
  });

  scene.add(c);
  controllers.push(c);
}

// ---- XR controller buttons ----
// Quest controllers do NOT follow the standard gamepad index layout, so the
// mapping is learned on padtest.html (saved in localStorage "vr-btnmap") and
// only defaults are guessed here. Edge-detected so holds don't spam.
// Verified on Quest (probe, 2026-06): Meta's gamepad layout is NOT standard —
//   face buttons: [4]=A/X, [5]=B/Y   stick click: [3]   trigger: [0]   grip: [1]
// Both controllers report the same indices, so left X=next, left Y=prev too.
const BTN_DEFAULT = { next: 4, prev: 5, library: 3 };
let btnMap = { ...BTN_DEFAULT };
try {
  const saved = JSON.parse(localStorage.getItem("vr-btnmap") || "null");
  if (saved && Number.isInteger(saved.next) && Number.isInteger(saved.prev) && Number.isInteger(saved.library)) {
    btnMap = saved;
  }
} catch {}

const wasPressed = new Map();
const isDown = (b) => Boolean(b && (b.pressed || (b.value ?? 0) > 0.5));

function updateXRInput() {
  const session = renderer.xr.getSession();
  if (!session) return;
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp?.buttons?.length) continue;
    gp.buttons.forEach((b, i) => {
      const key = `${src.handedness}:${i}`;
      const down = isDown(b);
      const before = wasPressed.get(key) || false;
      if (down && !before) {
        if (shelfGroup.visible) {
          if (i === btnMap.next) shelfNext();
          else if (i === btnMap.prev) shelfPrev();
          else if (i === btnMap.library) enterLibraryWall(0);
        } else {
          // A (btnMap.next) tap = next page; trigger tap/hold in the poll loop
          if (i === btnMap.next) book?.next();
          else if (i === btnMap.prev) book?.prev();
          else if (i === btnMap.library) goLibrary();
        }
      }
      wasPressed.set(key, down);
    });
  }
}

// Thumbsticks: ←/→ = snap turn (30° per push); ↑/↓ = teleport jump
// forward/back 2.5 m (floor-raycast); click = library;
// grip + stick = resize the book.
let turnArmed = true;

function rotateWorldAroundHead(theta) {
  const UP = new THREE.Vector3(0, 1, 0);
  const head = _headPos();
  const pivot = new THREE.Vector3(head.x, 0, head.z);
  const off = worldRoot.position.clone().sub(pivot);
  off.applyAxisAngle(UP, theta);
  worldRoot.position.copy(pivot).add(off);
  worldRoot.rotation.y += theta;
}

function snapTurn(theta) {
  rotateWorldAroundHead(theta);
  saveWorld();
  savePlacement();
}

function pollThumbsticks(dt, frame) {
  const session = renderer.xr.getSession();
  if (!session || !renderer.xr.isPresenting) return;
  try {
    pollThumbsticksInner(session, dt, frame);
  } catch (err) {
    console.error("pollThumbsticks:", err);
  }
}

function pollThumbsticksInner(session, dt, frame) {
  let gripping = false;
  let rx = 0;
  let ry = 0;
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp) continue;
    if (isDown(gp.buttons?.[1])) gripping = true; // grip (verified index 1)
    // Verified on Quest via padtest: the thumbstick is axes[2] (left/right,
    // left negative → right positive) and axes[3] (up/down, up negative →
    // down positive). axes[0]/[1] are some other input — do NOT read them.
    const x = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] ?? 0;
    const y = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] ?? 0;
    if (Math.abs(x) > Math.abs(rx)) rx = x;
    if (Math.abs(y) > Math.abs(ry)) ry = y;
  }
  stickMax = Math.max(stickMax, Math.abs(rx), Math.abs(ry));

  // Trigger: tap = next page; HOLD = grab the page edge, then move your
  // HAND up/down to sweep the leaf back and forth like real paper.
  // Release lets it fall to whichever side it is leaning toward.
  let trig = false;
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (gp && isDown(gp.buttons?.[0])) trig = true;
  }
  if (trig && book && book.group.visible) {
    if (seekDrag) {
      // the seek bar owns the trigger while dragging: no page scrub and no
      // tap-turn underneath it
      wasTrig = true;
      return;
    }
    triggerHold += dt;
    if (!scrubbing && triggerHold > HOLD_TO_GRAB) {
      // start at the hand's current angle, not at 0: grabbing mid-sweep
      // never snaps the page, and a left-side grab picks up the previous
      // page so the sweep can run backwards too
      const a0 = leafAngle(frame, session, book);
      scrubbing = book.beginScrub(a0);
      scrubTarget = a0 == null ? 0 : a0;
      scrubP = scrubTarget;
    }
    if (scrubbing) {
      // the grabbed edge follows the hand around the spine circle
      const a = leafAngle(frame, session, book);
      if (a != null) scrubTarget = a;
      scrubP += (scrubTarget - scrubP) * Math.min(1, dt * 12);
      book.setScrub(scrubP);
    }
    wasTrig = true;
    return; // the held page owns the stick: no turns/teleports/resizes
  }
  const prevTrig = wasTrig;
  wasTrig = trig;
  if (scrubbing) {
    // release: the leaf falls to whichever side it is leaning toward
    book?.endScrub(scrubP);
    scrubbing = false;
    triggerHold = 0;
  } else if (prevTrig && triggerHold > 0 && triggerHold <= HOLD_TO_GRAB) {
    book?.next(); // quick tap: one page
  }
  if (!trig) {
    triggerHold = 0;
  }

  if (gripping) {
    turnArmed = true; // no turns/teleports while resizing
    if (book && Math.abs(ry) > Math.max(0.1, stickMax * 0.35)) {
      book.setScaleFactor(1 - ry * 0.03);
      sizeSaveTimer -= dt;
      if (sizeSaveTimer <= 0) {
        sizeSaveTimer = 0.5; // throttled, same cadence as the tilt save
        savePlacement();
      }
    }
    // grip + stick ←/→ = open angle, adjusted while watching the book
    if (book && Math.abs(rx) > 0.25) {
      book.setOpenTilt(book.openTilt + rx * 0.9 * dt);
      tiltSaveTimer -= dt;
      if (tiltSaveTimer <= 0) {
        tiltSaveTimer = 0.5;
        savePlacement();
      }
    }
    return;
  }
  // dominant axis, edge-triggered with center re-arm
  const th = Math.max(0.15, stickMax * 0.45);
  if (Math.abs(rx) >= Math.abs(ry)) {
    if (Math.abs(rx) > th) {
      if (turnArmed) {
        turnArmed = false;
        snapTurn(rx > 0 ? Math.PI / 6 : -Math.PI / 6); // 30° per push
      }
    } else if (Math.abs(rx) < th * 0.45) {
      turnArmed = true;
    }
  } else if (Math.abs(ry) < th * 0.45) {
    turnArmed = true;
  }
}

// ---------- VR shelf wall: browse the library inside VR ----------
// Covers render as titled cards on a floating wall; point a controller at
// one and pull the trigger to open it. B pages back, stick-click = home.
const shelfGroup = new THREE.Group();
shelfGroup.visible = false;
worldRoot.add(shelfGroup); // lives IN the room, so it is always within the scene

// The shelf is a FIXED place in the room (north wall), not something that
// spawns in your face — you walk/teleport to it, like a real library.
const SHELF_ANCHOR = new THREE.Vector3(0, 1.5, -6.4);
shelfGroup.position.copy(SHELF_ANCHOR);
shelfGroup.lookAt(0, 1.5, 0);

// Glowing "LIBRARY" beacon above the shelf so you can always find it.
{
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 512, 128);
  ctx.fillStyle = "#ffd479";
  ctx.font = "bold 64px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("LIBRARY", 256, 84);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const beacon = new THREE.Mesh(
    new THREE.PlaneGeometry(1.4, 0.35),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide }),
  );
  beacon.position.set(0, 2.6, -6.4);
  beacon.lookAt(0, 2.6, 0);
  worldRoot.add(beacon); // part of the room
}

let SHELF_COLS = 4;
let SHELF_ROWS = 3;
const CARD_W = 0.21;
const CARD_H = 0.3;
const GAP_X = 0.26;
const GAP_Y = 0.36;

// shelf density: large / regular / dense, shared by the VR wall and the
// landing grid (column width); "regular" is the historical 4x3 wall
const DENSITIES = {
  large: { cols: 3, rows: 2, col: 200 },
  regular: { cols: 4, rows: 3, col: 150 },
  dense: { cols: 6, rows: 4, col: 110 },
};
let densityKey = "regular";
try {
  densityKey = localStorage.getItem("vr-density") || "regular";
  if (!DENSITIES[densityKey]) densityKey = "regular";
} catch {}
function applyDensity() {
  const d = DENSITIES[densityKey] || DENSITIES.regular;
  SHELF_COLS = d.cols;
  SHELF_ROWS = d.rows;
  document.documentElement.style.setProperty("--shelf-col", d.col + "px");
  for (const k of Object.keys(DENSITIES)) {
    $("den-" + k)?.classList.toggle("seg-on", k === densityKey);
  }
}
function setDensity(k) {
  if (!DENSITIES[k]) return;
  densityKey = k;
  try {
    localStorage.setItem("vr-density", k);
  } catch {}
  applyDensity();
  renderLanding();
  if (renderer.xr.isPresenting && wallItems) buildWall(wallItems, wallLevel);
}
const raycaster = new THREE.Raycaster();
const _m4 = new THREE.Matrix4();

let libraryManga = [];
let wallItems = [];
let wallCovers = [];
let wallLevel = null; // "library" | "chapters"
let wallPage = 0;
let hoveredCover = null;
let wallBackFn = null; // shelfPrev/back-button target for the current wall

const HINT_READ =
  "stick ←→ turn · click library · grip+stick ↑↓ size ←→ ∠ · A/B or trigger tap page · hold trigger + move hand = sweep page · point + trigger at the bar = jump";

function setHint(text) {
  $("xr-hint").textContent = text;
}

// Swap in the real cover art (first page of the CBZ) once it loads; the
// title card stays visible until then so the wall never looks empty.
// Artwork + frame/ribbon composited into one card texture: swapping the raw
// page image in would cover the gold group frame, so the page is drawn into
// a card-sized canvas first and the frame stamped on top. crossOrigin keeps
// servers without CORS headers failing the load (falling back to the
// generated card) instead of tainting the canvas.
function composeCard(img, item) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 360;
  const ctx = c.getContext("2d");
  const ir = img.width / img.height;
  const cr = 256 / 360;
  let sw = img.width,
    sh = img.height,
    sx = 0,
    sy = 0;
  if (ir > cr) {
    sw = img.height * cr;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / cr;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 256, 360);
  const gold = item.kind === "series" || item.kind === "folder";
  ctx.strokeStyle = gold ? "#ffd479" : "rgba(255,255,255,.35)";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 250, 354);
  if (gold) {
    ctx.fillStyle = "#ffd479";
    ctx.fillRect(3, 3, 250, 40);
    ctx.fillStyle = "#14141a";
    ctx.font = "bold 24px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(item.kind === "series" ? "SERIES" : "FOLDER", 128, 31);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// ---------- PDF support (vendored pdf.js, lazy-loaded) ----------
// PDF items rasterize client-side: each page renders to a canvas and becomes
// a PNG blob URL, so it flows through the exact same texture pipeline as
// comic pages — book.js and the TextureLoader path stay untouched.
const pdfDocs = new Map(); // mangaId -> Promise<pdf.js document>
const pdfPageUrls = new Map(); // "mangaId/page" -> blob URL

async function getPdfDoc(mangaId) {
  if (!pdfDocs.has(mangaId)) {
    pdfDocs.set(
      mangaId,
      (async () => {
        const pdfjs = await import("../vendor/pdf.min.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "../vendor/pdf.worker.min.mjs",
          import.meta.url,
        ).href;
        const data = await client.pdfData(mangaId);
        return pdfjs.getDocument({ data }).promise;
      })(),
    );
    // a failed load must not poison the cache for the next attempt
    pdfDocs.get(mangaId).catch(() => pdfDocs.delete(mangaId));
  }
  return pdfDocs.get(mangaId);
}

const pdfPageCanvases = new Map(); // "mangaId/page" -> rendered canvas

/** Render one PDF page to a canvas (cached). The book's loadPage consumes
 *  these directly as CanvasTextures; covers/hover thumbs still need URLs. */
async function pdfPageCanvas(mangaId, page) {
  const key = `${mangaId}/${page}`;
  if (!pdfPageCanvases.has(key)) {
    pdfPageCanvases.set(
      key,
      (async () => {
        const doc = await getPdfDoc(mangaId);
        const p = await doc.getPage(page + 1);
        const base = p.getViewport({ scale: 1 });
        // ~1280px wide is plenty for a held book page; cap the scale so huge
        // scan pages don't explode memory
        const scale = Math.min(3, Math.max(1, 1280 / base.width));
        const viewport = p.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await p.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        return canvas;
      })(),
    );
    pdfPageCanvases.get(key).catch(() => pdfPageCanvases.delete(key));
  }
  return pdfPageCanvases.get(key);
}

async function pdfPageUrl(mangaId, page) {
  const key = `${mangaId}/${page}`;
  if (pdfPageUrls.has(key)) return pdfPageUrls.get(key);
  const canvas = await pdfPageCanvas(mangaId, page);
  const url = URL.createObjectURL(await new Promise((r) => canvas.toBlob(r, "image/png")));
  pdfPageUrls.set(key, url);
  return url;
}

/** First-page URL for any card/cover: PDFs rasterize through pdf.js, everything
 *  else goes through the regular image pipeline. */
function coverUrl(item, page = 0) {
  return item.pdf
    ? pdfPageUrl(item.mangaId, page)
    : client.pageUrl(item.mangaId, item.coverOrder ?? 0, page);
}

function tryCoverImage(mesh, item) {
  if (!client || !item.mangaId) return;
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin("anonymous");
  coverUrl(item)
    .then((url) =>
      loader.load(url, (tex) => {
        if (!mesh.parent) {
          tex.dispose(); // wall was rebuilt while loading
          return;
        }
        const composed = composeCard(tex.image, item);
        tex.dispose();
        mesh.material.map?.dispose?.();
        mesh.material.map = composed;
        mesh.material.needsUpdate = true;
      }),
    )
    .catch(() => {});
}

function coverTexture(item) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 360;
  const ctx = c.getContext("2d");
  let h = 0;
  for (const ch of String(item.title ?? "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  ctx.fillStyle = `hsl(${h % 360}, 30%, 24%)`;
  ctx.fillRect(0, 0, 256, 360);
  // anything that is not a one-shot gets the gold frame + top ribbon so it
  // reads as a group at a glance: SERIES = chapter-marked folders collapsed
  // into one entry, FOLDER = plain subfolder groups; one-shots stay plain
  const isSeries = item.kind === "series";
  const isFolder = item.kind === "folder";
  const gold = isSeries || isFolder;
  ctx.strokeStyle = gold ? "#ffd479" : "rgba(255,255,255,.25)";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 250, 354);
  if (gold) {
    ctx.fillStyle = "#ffd479";
    ctx.fillRect(3, 3, 250, 40);
    ctx.fillStyle = "#14141a";
    ctx.font = "bold 24px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(isSeries ? "SERIES" : "FOLDER", 128, 31);
  }
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.font = "bold 26px sans-serif";
  const words = String(item.title ?? "").split(/\s+/);
  let line = "";
  let y = 130;
  for (const w of words) {
    if (ctx.measureText(`${line} ${w}`).width > 216 && line) {
      ctx.fillText(line, 128, y);
      y += 32;
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  ctx.fillText(line, 128, y);
  ctx.font = "17px sans-serif";
  ctx.fillStyle = "rgba(255,255,255,.6)";
  ctx.fillText(String(item.author ?? "").slice(0, 26), 128, 332);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function buildWall(items, level) {
  for (const m of wallCovers) {
    m.material.map?.dispose();
    m.material.dispose();
    m.geometry.dispose();
  }
  shelfGroup.clear();
  wallCovers = [];
  wallItems = items;
  wallLevel = level;
  hoveredCover = null;
  hoverPanelFor = null;
  if (hoverPanel) hoverPanel.visible = false;
  wallIndicator = null; // cleared above; rebuilt at the end
  const perPage = SHELF_COLS * SHELF_ROWS;
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  wallPage = ((wallPage % pages) + pages) % pages;
  items.slice(wallPage * perPage, (wallPage + 1) * perPage).forEach((item, i) => {
    const col = i % SHELF_COLS;
    const row = Math.floor(i / SHELF_COLS);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(CARD_W, CARD_H),
      new THREE.MeshBasicMaterial({ map: coverTexture(item), side: THREE.DoubleSide }),
    );
    mesh.position.set(
      (col - (SHELF_COLS - 1) / 2) * GAP_X,
      ((SHELF_ROWS - 1) / 2 - row) * GAP_Y,
      0,
    );
    mesh.userData.item = item;
    shelfGroup.add(mesh);
    wallCovers.push(mesh);
    tryCoverImage(mesh, item);
  });
  // top-left BACK button on nested walls (folder / chapter), point+trigger
  if (wallBackFn) {
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.2),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    const bc = document.createElement("canvas");
    bc.width = 340;
    bc.height = 200;
    const bx = bc.getContext("2d");
    bx.fillStyle = "rgba(10,10,14,.85)";
    bx.fillRect(0, 0, 340, 200);
    bx.strokeStyle = "#ffd479";
    bx.lineWidth = 6;
    bx.strokeRect(3, 3, 334, 194);
    bx.fillStyle = "#ffd479";
    bx.font = "bold 64px sans-serif";
    bx.textAlign = "center";
    bx.fillText("‹ BACK", 170, 122);
    const btex = new THREE.CanvasTexture(bc);
    btex.colorSpace = THREE.SRGBColorSpace;
    back.material.map = btex;
    back.position.set(
      -((SHELF_COLS - 1) / 2) * GAP_X - CARD_W / 2 - 0.2,
      ((SHELF_ROWS - 1) / 2) * GAP_Y + 0.05,
      0.02,
    );
    back.userData.isBack = true;
    back.userData.item = { activate: () => wallBackFn && wallBackFn() };
    shelfGroup.add(back);
    wallCovers.push(back);
  }
  updateWallIndicator(items.length);
}

// Hover preview: a large panel to the RIGHT of the wall - first-page
// thumbnail above, title + author plate below - because card textures show
// no text once real cover art loads. Folder cards preview the first comic
// inside them (they carry its id as mangaId).
let hoverPanel = null;
let hoverPanelFor = null;
let hoverPanelReq = 0;
function updateHoverLabel(mesh) {
  if (mesh === hoverPanelFor) return;
  hoverPanelFor = mesh;
  const req = ++hoverPanelReq;
  if (!hoverPanel) {
    hoverPanel = new THREE.Group();
    hoverPanel.userData.thumb = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.56),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, color: "#20202a" }),
    );
    hoverPanel.userData.plate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.46, 0.34),
      new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide }),
    );
    hoverPanel.add(hoverPanel.userData.thumb, hoverPanel.userData.plate);
  }
  if (!mesh || mesh.userData.isBack) {
    hoverPanel.visible = false;
    return;
  }
  const item = mesh.userData.item || {};
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 380;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "rgba(10,10,14,.88)";
  ctx.fillRect(0, 0, 512, 380);
  ctx.fillStyle = "#ffd479";
  ctx.font = "bold 44px sans-serif";
  ctx.textAlign = "center";
  // fixed layout so the plate never jumps between hovers: title block is
  // always 4 lines tall (ellipsis on overflow), author pinned to the bottom
  const words = String(item.title ?? "").split(/\s+/);
  let line = "";
  const lines = [];
  for (const w of words) {
    if (ctx.measureText(`${line} ${w}`).width > 470 && line) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, 4);
  if (lines.length > 4 && shown.length) shown[3] = shown[3].slice(0, 18) + "…";
  shown.forEach((L, i) => ctx.fillText(L, 256, 70 + i * 52));
  if (item.author) {
    ctx.fillStyle = "rgba(255,255,255,.75)";
    ctx.font = "30px sans-serif";
    ctx.fillText(String(item.author).slice(0, 34), 256, 352);
  }
  hoverPanel.userData.plate.material.map?.dispose();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  hoverPanel.userData.plate.material.map = tex;
  hoverPanel.userData.plate.material.needsUpdate = true;
  // thumbnail loads async; a stale response must not overwrite a newer hover
  const thumb = hoverPanel.userData.thumb;
  thumb.material.map?.dispose();
  thumb.material.map = null;
  thumb.material.color.set("#20202a");
  thumb.material.needsUpdate = true;
  if (client && item.mangaId) {
    coverUrl(item)
      .then((url) => {
        if (req !== hoverPanelReq) return;
        new THREE.TextureLoader().load(url, (t) => {
          if (req !== hoverPanelReq) {
            t.dispose();
            return;
          }
          t.colorSpace = THREE.SRGBColorSpace;
          thumb.material.map = t;
          thumb.material.color.set("#ffffff");
          thumb.material.needsUpdate = true;
        });
      })
      .catch(() => {});
  }
  // pinned to the BOTTOM of the wall, right side: panel foot aligns with
  // the shelf's bottom edge instead of hanging off the top
  const panelBot = -((SHELF_ROWS - 1) / 2) * GAP_Y - CARD_H / 2;
  hoverPanel.userData.plate.position.y = panelBot + 0.17;
  hoverPanel.userData.thumb.position.y = panelBot + 0.34 + 0.03 + 0.28;
  hoverPanel.position.set(
    ((SHELF_COLS - 1) / 2) * GAP_X + CARD_W / 2 + 0.16 + 0.23,
    0,
    0.02,
  );
  hoverPanel.visible = true;
  if (!hoverPanel.parent) shelfGroup.add(hoverPanel); // shelfGroup.clear() dropped it
}

// Floating "2 / 4 · A/B = more" counter above the wall so paging is obvious.
let wallIndicator = null;
function updateWallIndicator(total) {
  if (!wallIndicator) {
    wallIndicator = new THREE.Mesh(
      new THREE.PlaneGeometry(1.0, 0.18),
      new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide }),
    );
    wallIndicator.position.set(0, ((SHELF_ROWS - 1) / 2) * GAP_Y + 0.34, 0.01);
    shelfGroup.add(wallIndicator);
  }
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 92;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 512, 92);
  ctx.fillStyle = "#ffd479";
  ctx.font = "bold 42px sans-serif";
  ctx.textAlign = "center";
  const pages = Math.max(1, Math.ceil(total / (SHELF_COLS * SHELF_ROWS)));
  ctx.fillText(`${wallPage + 1} / ${pages}  ·  A/B = more`, 256, 60);
  wallIndicator.material.map?.dispose();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  wallIndicator.material.map = tex;
  wallIndicator.material.needsUpdate = true;
}

// Teleport helpers: shift the world so your head lands somewhere specific.
// The book is NOT part of worldRoot, so it stays anchored in the room.
function _headPos() {
  const head = new THREE.Vector3();
  renderer.xr.getCamera().getWorldPosition(head);
  return head;
}

// Teleports slide the ROOM under your fixed head so a room-fixed spot
// (shelf front, your book, the rug) ends up right where you stand.
function _shiftWorldSo(spotWorld) {
  const head = _headPos();
  worldRoot.position.x += head.x - spotWorld.x;
  worldRoot.position.z += head.z - spotWorld.z;
  saveWorld();
  savePlacement();
}

function teleportToShelf() {
  // 1) slide the room so the spot 1.7 m in front of the shelf is under you
  worldRoot.updateWorldMatrix(true, false);
  const shelfWorld = worldRoot.localToWorld(SHELF_ANCHOR.clone());
  const UP = new THREE.Vector3(0, 1, 0);
  const front = new THREE.Vector3(0, 0, 1).applyAxisAngle(UP, worldRoot.rotation.y);
  _shiftWorldSo(shelfWorld.addScaledVector(front, 1.7));
  // 2) rotate the room so the shelf lands in FRONT of wherever you are
  //    already looking (we can't turn your head, so we turn the world)
  const head = _headPos();
  const facing = new THREE.Vector3();
  renderer.xr.getCamera().getWorldDirection(facing);
  facing.y = 0;
  if (facing.lengthSq() < 1e-6) facing.set(0, 0, -1);
  facing.normalize();
  worldRoot.updateWorldMatrix(true, false);
  const toShelf = worldRoot.localToWorld(SHELF_ANCHOR.clone()).sub(head);
  toShelf.y = 0;
  if (toShelf.lengthSq() > 1e-6) {
    toShelf.normalize();
    const theta = Math.atan2(
      toShelf.z * facing.x - toShelf.x * facing.z,
      toShelf.x * facing.x + toShelf.z * facing.z,
    );
    rotateWorldAroundHead(theta);
  }
  saveWorld();
  savePlacement();
}

function teleportToBook() {
  worldRoot.updateWorldMatrix(true, false);
  if (!book) {
    _shiftWorldSo(worldRoot.localToWorld(new THREE.Vector3(0, 0, 0))); // the rug
    return;
  }
  // stand back in front of the book, facing it
  const bookWorld = worldRoot.localToWorld(book.group.position.clone());
  const facing = new THREE.Vector3(
    0,
    0,
    1,
  ).applyQuaternion(book.group.getWorldQuaternion(new THREE.Quaternion()));
  facing.y = 0;
  if (facing.lengthSq() < 1e-6) facing.set(0, 0, 1);
  facing.normalize();
  _shiftWorldSo(bookWorld.addScaledVector(facing, 0.55));
}

// ONE item factory for every surface: the VR wall and the landing grid both
// render these, so folder cards, covers and drill-down can never drift apart
// again. kind:"folder" cards carry the first work's id as mangaId so they
// wear its cover everywhere.
// Returns { all, root }: `all` materializes EVERY work (folder-tagged) plus
// folder cards; `root` is what the library wall / landing show at top level
// (folder cards + loose works). Folder shelves and the landing drill-down
// filter `all` - before this returned only folder+loose items, so drilling
// into a folder filtered an empty set and showed nothing but BACK.
function libraryShelfItems() {
  const groups = new Map();
  for (const m of libraryManga) {
    const f = m.folder ?? "";
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(m);
  }
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  const grouped = names.length > 1 || names[0] !== "";
  const toLibrary = () => enterLibraryWall(0);
  const work = (m, back) => ({
    kind: m.kind === "series" ? "series" : "work",
    folder: m.folder ?? "",
    title: m.title,
    author: m.kind === "series" ? `${m.chapters.length} chapters` : m.author,
    mangaId: m.id,
    coverOrder: 0,
    pdf: m.kind === "pdf",
    m,
    activate: () => enterChapterWall(m, back),
  });
  const all = [];
  for (const f of names) {
    const back = f === "" ? toLibrary : () => enterFolderWall(f);
    for (const m of groups.get(f)) all.push(work(m, back));
  }
  const folderCards = grouped
    ? names
        .filter((f) => f !== "")
        // a folder that collapsed into a single series is represented by the
        // series card itself, not a redundant folder card
        .filter((f) => !(groups.get(f).length === 1 && groups.get(f)[0].kind === "series"))
        .map((f) => ({
          kind: "folder",
          folder: f,
          title: f,
          author: `${groups.get(f).length} work${groups.get(f).length === 1 ? "" : "s"}`,
          mangaId: groups.get(f)[0].id, // folder card wears the first comic's cover
          coverOrder: 0,
          pdf: groups.get(f)[0].kind === "pdf",
          activate: () => enterFolderWall(f),
        }))
    : [];
  const root = grouped
    ? folderCards.concat(all.filter((it) => it.folder === "" || it.kind === "series"))
    : all;
  return { all, root, grouped };
}

function enterLibraryWall(page = 0) {
  wallPage = page;
  wallBackFn = null; // top level: nowhere back to
  teleportToShelf(); // take you to the library, it doesn't come to you
  buildWall(libraryShelfItems().root, "library");
  shelfGroup.visible = true;
  if (book) book.group.visible = false;
  setHint("Point + trigger = open · A/B = page · stick-click = this wall");
}

// One shelf per subfolder: the works inside, titled by file, open as usual.
function enterFolderWall(folder) {
  wallPage = 0;
  wallBackFn = () => enterLibraryWall(0);
  buildWall(
    libraryShelfItems().all.filter((it) => it.kind === "work" && it.folder === folder),
    "folder",
  );
  shelfGroup.visible = true;
  if (book) book.group.visible = false;
  setHint("Point + trigger = open · B = back · A/B = page");
}

async function enterChapterWall(m, backFn = null) {
  wallPage = 0;
  wallBackFn = backFn;
  try {
    const data = await client.chapters(m.id);
    const chapters = data.chapters.nodes.slice().reverse(); // newest first
    buildWall(
      chapters.map((ch) => ({
        title: ch.name || `Ch. ${ch.chapterNumber}`,
        author: m.title,
        mangaId: m.id,
        coverOrder: ch.sourceOrder ?? 0,
        activate: () => openChapter(m, ch),
      })),
      "chapters",
    );
    shelfGroup.visible = true;
    setHint("Point + trigger = read · B = back · stick-click = library");
  } catch (err) {
    console.warn("chapter wall failed", err);
  }
}

function shelfNext() {
  wallPage++;
  buildWall(wallItems, wallLevel);
}

function shelfPrev() {
  if (wallPage > 0) {
    wallPage--;
    buildWall(wallItems, wallLevel);
  } else if (wallLevel === "chapters" || wallLevel === "folder") {
    const f = wallBackFn;
    if (f) f();
    else enterLibraryWall(0);
  }
  // B on page 1 of the library does NOTHING (no accidental book-opening)
}

function updateShelfHover() {
  try {
    updateShelfHoverInner();
  } catch (err) {
    console.error("updateShelfHover:", err);
  }
}

/** While reading: ray-vs-seek-bar hover + live knob drag. The bar is the
 *  only 3D target in read mode; the shelf wall is hidden then. */
function updateSeekHover() {
  bookSeekHover = false;
  if (!book || !book.group.visible || shelfGroup.visible || !book.seekBar) {
    book?.setSeekHover?.(false);
    return;
  }
  for (const c of controllers) {
    _m4.identity().extractRotation(c.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(c.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_m4);
    const hits = raycaster.intersectObject(book.seekBar, false);
    if (hits.length) {
      bookSeekHover = true;
      const uv = hits[0].uv;
      if (uv) {
        bookSeekFrac = THREE.MathUtils.clamp(uv.x, 0, 1);
        if (seekDrag) {
          const pc = book.pageCount;
          // lower half = absolute position; upper half = delta scrubbing
          // anchored at the point where the ray entered the fine zone
          if (uv.y >= 0.5) {
            if (!seekDrag.fine) {
              seekDrag.fine = true;
              seekDrag.ax = uv.x;
              seekDrag.ap = seekDrag.page;
            }
            // a full-width sweep in fine mode moves ~7% of the book: page-
            // level scrubbing instead of whole-shelf jumps
            seekDrag.page = Math.max(
              1,
              Math.min(pc, Math.round(seekDrag.ap + (uv.x - seekDrag.ax) * pc * 0.07)),
            );
          } else {
            seekDrag.fine = false;
            seekDrag.page = Math.max(1, Math.min(pc, Math.round(uv.x * pc)));
          }
          book.setSeekFractionLive(seekDrag.page / pc, seekDrag.page);
        }
      }
      if (c.userData.ray) c.userData.ray.scale.z = Math.min(hits[0].distance, 4);
      break;
    }
  }
  book.setSeekHover(bookSeekHover || Boolean(seekDrag));
}

function updateShelfHoverInner() {
  if (!shelfGroup.visible) {
    for (const c of controllers) if (c.userData.ray) c.userData.ray.scale.z = 0.15;
    return;
  }
  let hit = null;
  for (const c of controllers) {
    _m4.identity().extractRotation(c.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(c.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_m4);
    const hits = raycaster.intersectObjects(wallCovers, false);
    if (hits.length) {
      hit = hits[0].object;
      if (c.userData.ray) c.userData.ray.scale.z = Math.min(hits[0].distance, 4);
      break;
    }
    if (c.userData.ray) c.userData.ray.scale.z = 2.5;
  }
  hoveredCover = hit; // trigger-tap opens whatever the ray lands on
  updateHoverLabel(hit);
}

// ---------- persistent placement ----------
const PLACE_KEY = "vr-place";

function saveWorld() {
  try {
    localStorage.setItem(
      "vr-world",
      JSON.stringify({ p: worldRoot.position.toArray(), ry: worldRoot.rotation.y }),
    );
  } catch {}
}

function savePlacement() {
  saveWorld();
  if (!book || heldBy) return;
  try {
    localStorage.setItem(
      PLACE_KEY,
      JSON.stringify({
        p: book.group.position.toArray(),
        q: book.group.quaternion.toArray(),
        s: book.scale,
        tilt: book.openTilt,
      }),
    );
  } catch {}
}

function restorePlacement() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(PLACE_KEY) || "null");
  } catch {}
  if (!saved || !book || heldBy) return false;
  book.group.position.fromArray(saved.p);
  book.group.quaternion.fromArray(saved.q);
  book.setScaleFactor(saved.s || 1);
  book.setOpenTilt(saved.tilt || 0.32); // natural shallow V, never flat
  return true;
}

// Deferred placement: the XR camera pose is only valid a few frames into the
// session, so anchor on frame ~10 instead of at sessionstart.
let placeBookPending = false;
let settleFrames = 0;

// ---------- XR sessions ----------
async function startAR() {
  if (!navigator.xr) return alert("WebXR not available in this browser");
  try {
    const session = await navigator.xr.requestSession("immersive-ar", {
      optionalFeatures: ["dom-overlay", "local-floor", "hand-tracking"],
      domOverlay: { root: xrOverlay },
    }).catch(async () => {
      console.warn("dom-overlay refused, retrying plain AR session");
      return navigator.xr.requestSession("immersive-ar", {
        optionalFeatures: ["local-floor", "hand-tracking"],
      });
    });
    scene.background = null;
    session.addEventListener("end", onXREnd);
    await renderer.xr.setSession(session);
  } catch (err) {
    alert("Could not start AR: " + err.message);
  }
}

function goLibrary() {
  if (renderer.xr.isPresenting) {
    enterLibraryWall(0); // in-headset: swap to the shelf wall, stay in VR
    return;
  }
  viewerBar.classList.add("hidden");
  xrOverlay.classList.add("hidden");
  browserEl.classList.remove("hidden");
  renderer.xr.getSession()?.end();
}

async function startVR() {
  if (!navigator.xr) return alert("WebXR not available in this browser");
  try {
    const session = await navigator.xr.requestSession("immersive-vr", {
      // dom-overlay REQUESTED (not optional): if the browser refuses it the
      // promise rejects and we retry without it, so the retry path is reliable
      optionalFeatures: ["local-floor"],
      domOverlay: { root: xrOverlay },
    }).catch(async () => {
      console.warn("dom-overlay refused, retrying plain VR session");
      return navigator.xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor"] });
    });
    session.addEventListener("end", onXREnd);
    await renderer.xr.setSession(session);
  } catch (err) {
    alert("Could not start VR: " + err.message);
  }
}

function onXREnd() {
  savePlacement();
  updateEnvironmentVisibility(env, renderer);
  scene.background = new THREE.Color(0x101014);
  xrOverlay.classList.add("hidden");
  // the book stays exactly where it was — no re-placement on exit
}

renderer.xr.addEventListener("sessionstart", () => {
  renderer.xr.setFoveation?.(0); // keep the whole book sharp (no foveation)
  updateEnvironmentVisibility(env, renderer); // hide the room in AR passthrough
  // show the DOM overlay controls in BOTH AR and VR sessions
  xrOverlay.classList.remove("hidden");
  settleFrames = 0;
  if (book) {
    if (!restorePlacement()) placeBookPending = true; // anchor once, then stay
  } else {
    enterLibraryWall(0); // browse the library inside VR
  }
});

// ---------- 2D browsing UI ----------
function setStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.style.color = isError ? "#fc8181" : "#f6ad55";
}

// ---------- session-key gate ----------
// The server validates X-Session-Key on every API request. If a stored key
// works, proceed silently; if the server answers 401, show the gate.
async function ensureUnlocked() {
  client = makeClient();
  try {
    await client.library(1); // cheap probe
    return true;
  } catch (err) {
    if (/401/.test(err.message)) {
      showGate();
      return false;
    }
    return true; // server unreachable etc. — let connect() report it
  }
}

// Public demo build (GitHub Pages): when a static manifest sits next to
// this page - or ?demo=static is present - content comes from it: no
// server, no PIN, works from any https host. quest-server.mjs marks every
// response it sends, so a manifest sitting in the served folder (it ships
// in the repo) can never hijack folder/live mode into demo-land.
const SERVER_MARKED = await fetch("./", { cache: "no-store", method: "HEAD" })
  .then((r) => r.headers.get("x-vr-reader-server") === "1")
  .catch(() => false);
const STATIC_MODE =
  /[?&]demo=static/.test(location.search) ||
  (!SERVER_MARKED &&
    (await fetch("./demo/manifest.json", { cache: "no-store" })
      .then((r) => r.ok)
      .catch(() => false)));

function makeClient() {
  if (STATIC_MODE) return new StaticClient();
  const url = $("server-url").value.trim();
  return new SuwayomiClient(url, $("server-user").value.trim(), $("server-pass").value);
}

function showGate() {
  localStorage.removeItem("vr-key"); // stale PIN from a previous session
  $("gate").classList.remove("hidden");
  $("gate-key").value = "";
  $("gate-key").focus();
  $("gate-btn").onclick = async () => {
    const key = $("gate-key").value.trim();
    if (!key) return;
    localStorage.setItem("vr-key", key);
    client = makeClient();
    try {
      await client.library(1);
      $("gate").classList.add("hidden");
      connect();
    } catch (err) {
      localStorage.removeItem("vr-key");
      $("gate-err").textContent =
        /401/.test(err.message)
          ? "Wrong PIN — check the PC screen"
          : /429/.test(err.message)
            ? "Too many attempts — wait a minute"
            : err.message;
      $("gate-key").value = "";
      $("gate-key").focus();
    }
  };
  $("gate-key").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("gate-btn").click();
  });
}

async function connect() {
  // blank URL = same origin: this page's own host proxies /api/* (quest-server.mjs)
  client = makeClient();
  setStatus("Connecting…");
  try {
    const manga = await client.library(200);
    localStorage.setItem(
      "paperhold",
      JSON.stringify({ url: $("server-url").value.trim(), user: $("server-user").value.trim(), pass: $("server-pass").value }),
    );
    libraryManga = manga;
    setStatus(`${manga.length} manga in library`);
    renderLibrary(manga);
  } catch (err) {
    setStatus("Connection failed: " + err.message, true);
  }
}

let landingFolder = null; // drill-down state of the landing grid

function renderLibrary(manga) {
  libraryManga = manga;
  landingFolder = null;
  renderLanding();
  // prefetch PDF bytes in the background: opening a book then only pays the
  // render cost, not the transfer, and repeat opens hit the memory cache
  for (const m of manga) {
    if (m.kind === "pdf") client.pdfData(m.id).catch(() => {});
  }
}

// Landing grid = the VR shelf's items with covers, same factory, same order:
// folder cards first (first comic's cover), then loose works. Clicking a
// folder card drills in; clicking a work opens its chapters.
function renderLanding() {
  const list = $("library-list");
  list.innerHTML = "";
  list.classList.add("shelf");
  const s = libraryShelfItems();
  const items = landingFolder
    ? s.all.filter((it) => it.kind === "work" && it.folder === landingFolder)
    : s.root;
  if (landingFolder !== null) {
    const head = document.createElement("div");
    head.className = "folder-head back";
    head.textContent = `← ${landingFolder}`;
    head.onclick = () => {
      landingFolder = null;
      renderLanding();
    };
    list.appendChild(head);
  }
  for (const it of items) {
    const card = document.createElement("div");
    card.className = it.kind !== "work" ? "card shelf-card series" : "card shelf-card";
    const img = document.createElement("img");
    img.className = "shelf-thumb";
    img.alt = "";
    card.appendChild(img);
    const t = document.createElement("div");
    t.className = "card-title";
    t.textContent = it.title;
    card.appendChild(t);
    const s = document.createElement("div");
    s.className = "sub";
    s.textContent = it.author || "";
    card.appendChild(s);
    card.onclick = () => {
      if (it.kind === "folder") {
        landingFolder = it.folder;
        renderLanding();
      } else if (it.m) {
        openManga(it.m);
      }
    };
    if (it.mangaId) {
      coverUrl(it)
        .then((u) => {
          img.src = u;
        })
        .catch(() => {});
    }
    list.appendChild(card);
  }
  $("library-section").classList.remove("hidden");
  $("chapters-section").classList.add("hidden");
}

async function openManga(m) {
  setStatus("Loading chapters…");
  try {
    const data = await client.chapters(m.id);
    $("chapters-title").textContent = data.title;
    const list = $("chapter-list");
    list.innerHTML = "";
    const chapters = data.chapters.nodes.slice().reverse(); // newest first
    // PDF page counts from the server's byte scan are best-effort; ask pdf.js
    let pdfPages = null;
    if (m.kind === "pdf") {
      try {
        pdfPages = (await getPdfDoc(m.id)).numPages;
      } catch {}
    }
    for (const ch of chapters) {
      const card = document.createElement("div");
      card.className = "card";
      card.innerHTML = `<div>${escapeHtml(ch.name || `Ch. ${ch.chapterNumber}`)}</div>
        <div class="sub">${pdfPages ?? ch.pageCount} pages${ch.read ? " · read" : ""}</div>`;
      card.onclick = () => openChapter(m, ch);
      list.appendChild(card);
    }
    $("library-section").classList.add("hidden");
    $("chapters-section").classList.remove("hidden");
    setStatus("");
  } catch (err) {
    setStatus("Failed to load chapters: " + err.message, true);
  }
}

async function openChapter(manga, chapter) {
  book?.dispose();
  if (heldBy) {
    heldBy.remove(book?.group);
    heldBy = null;
  }

  let ch = chapter;
  let loadPage;
  if (manga.kind === "pdf") {
    // the true page count comes from pdf.js, not the server's byte scan
    const doc = await getPdfDoc(manga.id);
    ch = { ...chapter, pageCount: doc.numPages };
    loadPage = (i) => pdfPageCanvas(manga.id, i);
  } else {
    loadPage = (i) => client.pageUrl(manga.id, ch.sourceOrder, i, { updateProgress: false });
  }

  book = new MangaBook({
    pageCount: ch.pageCount,
    title: manga.title,
    loadPage,
  });
  book.onChange = updatePageLabel;
  worldRoot.add(book.group); // the book is part of the room
  window.__book = book; // dev/debug handle
  shelfGroup.visible = false;
  if (!restorePlacement()) placeBookPending = true; // same spot as last time
  if (renderer.xr.isPresenting) teleportToBook(); // walk back to your reading spot
  setHint(HINT_READ);

  browserEl.classList.add("hidden");
  viewerBar.classList.remove("hidden");
  updatePageLabel();
}

function exitViewer() {
  savePlacement();
  viewerBar.classList.add("hidden");
  browserEl.classList.remove("hidden");
  const session = renderer.xr.getSession();
  session?.end();
}

function updatePageLabel() {
  $("page-label").textContent = book ? book.pageLabel : "– / –";
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]};`);
}

// wire buttons
$("connect-btn").onclick = connect;
$("back-to-library").onclick = () => {
  $("library-section").classList.remove("hidden");
  $("chapters-section").classList.add("hidden");
};
$("exit-btn").onclick = exitViewer;
$("library-btn").onclick = goLibrary;
$("ar-btn").onclick = startAR;
$("vr-btn").onclick = startVR;
$("landing-ar-btn").onclick = startAR;
$("landing-vr-btn").onclick = startVR;
$("den-large").onclick = () => setDensity("large");
$("den-regular").onclick = () => setDensity("regular");
$("den-dense").onclick = () => setDensity("dense");
applyDensity();
$("prev-btn").onclick = () => book?.prev();
$("next-btn").onclick = () => book?.next();
// every size change persists, so the book opens at the size you left it
function bumpScale(f) {
  book?.setScaleFactor(f);
  savePlacement();
}
$("grow-btn").onclick = () => bumpScale(1.15);
$("shrink-btn").onclick = () => bumpScale(1 / 1.15);
$("xr-next").onclick = () => book?.next();
$("xr-prev").onclick = () => book?.prev();
$("xr-grow").onclick = () => bumpScale(1.15);
$("xr-shrink").onclick = () => bumpScale(1 / 1.15);
$("xr-exit").onclick = exitViewer;
$("xr-tilt-up").onclick = () => book?.setOpenTilt(book.openTilt + 0.08);
$("xr-tilt-dn").onclick = () => book?.setOpenTilt(book.openTilt - 0.08);
$("xr-place").onclick = () => {
  placeBookInFront();
  savePlacement();
};

// desktop: drag to rotate the book, wheel to resize
let dragging = false;
let lastX = 0;
canvas.addEventListener("pointerdown", (e) => {
  dragging = true;
  lastX = e.clientX;
});
window.addEventListener("pointerup", () => (dragging = false));
window.addEventListener("pointermove", (e) => {
  if (!dragging || !book || renderer.xr.isPresenting) return;
  book.group.rotation.y += (e.clientX - lastX) * 0.01;
  lastX = e.clientX;
});
canvas.addEventListener(
  "wheel",
  (e) => {
    if (!book || renderer.xr.isPresenting) return;
    bumpScale(e.deltaY < 0 ? 1.08 : 1 / 1.08);
  },
  { passive: true },
);
window.addEventListener("keydown", (e) => {
  if (!book) return;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") book.next();
  if (e.key === "ArrowLeft" || e.key === "ArrowUp") book.prev();
  if (e.key === "+" || e.key === "=") book.setScaleFactor(1.1);
  if (e.key === "-") book.setScaleFactor(1 / 1.1);
});

// restore last server settings
try {
  // one-time key migration from the Suwayomi-branded builds
  if (localStorage.getItem("paperhold") === null && localStorage.getItem("suwayomi-vr") !== null) {
    localStorage.setItem("paperhold", localStorage.getItem("suwayomi-vr"));
    localStorage.removeItem("suwayomi-vr");
  }
  const saved = JSON.parse(localStorage.getItem("paperhold") || "null");
  if (saved) {
    $("server-url").value = saved.url || "";
    $("server-user").value = saved.user || "";
    $("server-pass").value = saved.pass || "";
  }
} catch {}

// ---------- render loop ----------
let prevTime = 0;
renderer.setAnimationLoop((time, frame) => {
  try {
    animateFrame(time, frame);
  } catch (err) {
    console.error(err);
    lastVrErr = err && err.message ? err.message : String(err);
    const el = document.getElementById("error");
    if (el) {
      el.textContent = "VR error: " + lastVrErr;
      el.classList.add("visible");
    }
  }
});

function animateFrame(time, frame) {
  const dt = prevTime ? (time - prevTime) / 1000 : 0.016;
  prevTime = time;
  book?.update(dt);
  updateXRInput();
  pollThumbsticks(dt, frame);
  updateShelfHover();
  updateSeekHover();
  tickEnvironment(env, time / 1000);
  if (renderer.xr.isPresenting && ++settleFrames > 8) {
    if (placeBookPending) {
      placeBookInFront();
      placeBookPending = false;
    }
  }
  // NOTE: no per-frame placeBookInFront() — the book must stay where you
  // left it (it was only re-anchored on session start / chapter open).
  renderer.render(scene, camera);
}

if (STATIC_MODE) {
  // the server fields mean nothing without a server
  for (const id of ["server-url", "server-user", "server-pass"]) {
    const el = $(id);
    if (el) el.style.display = "none";
  }
  setStatus("Public demo — static content, no server needed");
}

// gate check on load; if already unlocked, go straight to the library
ensureUnlocked().then((ok) => {
  if (ok) connect();
});

// AR overlay taps shouldn't also fire XR "select" (page turn)
xrOverlay.addEventListener("beforexrselect", (e) => e.preventDefault());

// dev/test handle
window.__dev = { enterLibraryWall, enterChapterWall, shelfGroup, worldRoot, get book() { return book; } };