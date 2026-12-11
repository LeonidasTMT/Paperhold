// Controller mapping test for the VR reader.  v3 — HUD style.
//
// The info panel is attached to the camera (HUD), so it is ALWAYS in view —
// no world-space placement involved. A version tag on the panel confirms
// which build the headset actually loaded.

import * as THREE from "three";
import { buildEnvironment, updateEnvironmentVisibility } from "./js/environment.js";

const VERSION = "v6";

const $ = (id) => document.getElementById(id);
const menu = $("menu");
const mirror = $("mirror");

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ canvas: $("c"), antialias: true, alpha: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setFoveation?.(0);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.01, 50);
scene.add(camera); // needed so camera-attached children render
const env = buildEnvironment(scene); // same cozy room as the reader

// ---------- HUD info panel ----------
const panelCanvas = document.createElement("canvas");
panelCanvas.width = 1024;
panelCanvas.height = 768;
const pctx = panelCanvas.getContext("2d");
const panelTex = new THREE.CanvasTexture(panelCanvas);
panelTex.colorSpace = THREE.SRGBColorSpace;
const panel = new THREE.Mesh(
  new THREE.PlaneGeometry(1.1, 0.82),
  new THREE.MeshBasicMaterial({ map: panelTex, side: THREE.DoubleSide }),
);
panel.position.set(0, 0, -1.2); // locked to the camera, 1.2 m away
camera.add(panel);

function drawPanel(lines) {
  try {
    pctx.fillStyle = "#111118";
    pctx.fillRect(0, 0, 1024, 768);
    pctx.strokeStyle = "#3a5";
    pctx.lineWidth = 6;
    pctx.strokeRect(6, 6, 1012, 756);
    lines.forEach((text, i) => {
      pctx.fillStyle = i === 0 ? "#ffd479" : "#cfe8cf";
      pctx.font = i === 0 ? "bold 44px monospace" : "36px monospace";
      pctx.fillText(String(text).slice(0, 44), 34, 84 + i * 60);
    });
    panelTex.needsUpdate = true;
    mirror.textContent = lines.join("\n");
    mirror.style.display = "block";
  } catch (e) {
    console.error(e);
  }
}

// ---------- state ----------
let mode = "probe"; // probe | assign
const assignSteps = [
  { action: "next", label: "Press your NEXT button (e.g. A)" },
  { action: "prev", label: "Press your PREV button (e.g. B)" },
  { action: "catalog", label: "Press STICK CLICK (catalog)" },
];
let assignStep = 0;
const mapping = {};
const wasPressed = new Map();
const events = [];

function pushEvent(text) {
  events.unshift(text);
  if (events.length > 9) events.pop();
}

function render() {
  const lines = [`padtest ${VERSION} — ${mode.toUpperCase()}`];
  if (mode === "assign") {
    if (assignStep < assignSteps.length) lines.push(assignSteps[assignStep].label);
    for (const [k, v] of Object.entries(mapping)) lines.push(`${k} = button ${v}`);
    if (assignStep >= assignSteps.length) lines.push("Saved ✓  reopen the reader");
  } else {
    lines.push("press buttons / TILT STICKS:");
    if (events.length === 0) lines.push("(nothing yet)");
    lines.push(...events.slice(0, 4));
    // live axes readout: tells us whether Quest reports stick axes at all
    const session = renderer.xr.getSession();
    if (session) {
      for (const src of session.inputSources) {
        const gp = src.gamepad;
        if (!gp) continue;
        lines.push(
          gp.axes?.length
            ? `${src.handedness} axes: ${gp.axes.map((a) => a.toFixed(2)).join(" ")}`
            : `${src.handedness}: NO AXES`,
        );
      }
    }
  }
  drawPanel(lines);
}

function isDown(b) {
  return Boolean(b && (b.pressed || (b.value ?? 0) > 0.5));
}

function poll() {
  const session = renderer.xr.getSession();
  if (!session) return;
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp) continue;
    const hand = src.handedness || "?";
    (gp.buttons || []).forEach((b, i) => {
      const key = `${hand}:${i}`;
      const down = isDown(b);
      const before = wasPressed.get(key) || false;
      if (down && !before) {
        pushEvent(`${hand} btn[${i}] v=${(b.value ?? 1).toFixed(2)}`);
        if (mode === "assign" && assignStep < assignSteps.length) {
          mapping[assignSteps[assignStep].action] = i;
          assignStep++;
          if (assignStep >= assignSteps.length) {
            localStorage.setItem("vr-btnmap", JSON.stringify(mapping));
          }
        }
      }
      wasPressed.set(key, down);
    });
  }
}

let last = 0;
renderer.setAnimationLoop((t) => {
  try {
    if (t - last > 100) {
      last = t;
      poll();
      render(); // repaint the panel texture
    }
    renderer.render(scene, camera); // ← THE SCENE: was missing, hence the black void
  } catch (e) {
    drawPanel([`padtest ${VERSION} — ERROR`, String(e && e.message ? e.message : e)]);
  }
});

// ---------- session lifecycle ----------
renderer.xr.addEventListener("sessionstart", () => {
  menu.classList.add("hidden");
  updateEnvironmentVisibility(env, renderer);
});
renderer.xr.addEventListener("sessionend", () => {
  menu.classList.remove("hidden");
  mirror.style.display = "none";
  updateEnvironmentVisibility(env, renderer);
});

async function start(kind) {
  mode = "probe";
  events.length = 0;
  try {
    const session = await navigator.xr.requestSession(
      kind === "ar" ? "immersive-ar" : "immersive-vr",
      { optionalFeatures: ["dom-overlay", "local-floor"], domOverlay: { root: mirror } },
    );
    if (kind === "ar") scene.background = null;
    await renderer.xr.setSession(session);
  } catch (err) {
    alert("Could not start " + kind + ": " + err.message);
    drawPanel([`padtest ${VERSION}`, "start failed:", String(err.message)]);
  }
}

$("vr-btn").onclick = () => start("vr");
$("ar-btn").onclick = () => start("ar");

window.addEventListener("keydown", (e) => {
  if (e.key === "a") { mode = "assign"; assignStep = 0; }
  if (e.key === "p") { mode = "probe"; events.length = 0; }
});
mirror.addEventListener("click", () => {
  mode = mode === "probe" ? "assign" : "probe";
  assignStep = 0;
});

render(); // draw immediately so the 2D page already shows something