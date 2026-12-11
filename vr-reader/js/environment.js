// A cozy reading room shared by the reader and the controller test page.
// Everything is unlit (MeshBasicMaterial) so it looks the same everywhere,
// with no lighting setup required.
import * as THREE from "three";

// deterministic pseudo-random so the shelves look the same every load
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WOOD = 0x3a2c22;
const WALL = 0x1d1826;
const FOG = 0x14121a;

export function buildEnvironment(scene) {
  const group = new THREE.Group();
  group.name = "environment";

  scene.background = new THREE.Color(FOG);
  scene.fog = new THREE.Fog(FOG, 4, 16);

  // floor + rug
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(8, 48),
    new THREE.MeshBasicMaterial({ color: WOOD }),
  );
  floor.rotation.x = -Math.PI / 2;
  group.add(floor);

  const rug = new THREE.Mesh(
    new THREE.CircleGeometry(1.7, 40),
    new THREE.MeshBasicMaterial({ color: 0x542433 }),
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.y = 0.005;
  group.add(rug);

  const rugRing = new THREE.Mesh(
    new THREE.RingGeometry(1.55, 1.7, 40),
    new THREE.MeshBasicMaterial({ color: 0x8a5a30 }),
  );
  rugRing.rotation.x = -Math.PI / 2;
  rugRing.position.y = 0.006;
  group.add(rugRing);

  // surrounding wall
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(8, 8, 4.2, 48, 1, true),
    new THREE.MeshBasicMaterial({ color: WALL, side: THREE.BackSide }),
  );
  wall.position.y = 2.1;
  group.add(wall);

  // warm trim ring where wall meets floor
  const trim = new THREE.Mesh(
    new THREE.TorusGeometry(8, 0.05, 8, 64),
    new THREE.MeshBasicMaterial({ color: 0x6a4a2e }),
  );
  trim.rotation.x = Math.PI / 2;
  trim.position.y = 0.05;
  group.add(trim);

  // bookshelves around the perimeter
  const rnd = mulberry32(20240601);
  const spineColors = [0x8a3b3b, 0x3b6a8a, 0x3b8a5a, 0x8a7a3b, 0x6a3b8a, 0xa05a2c, 0x2c7a7a];
  for (let s = 0; s < 5; s++) {
    const angle = (s / 5) * Math.PI * 2 + 0.5;
    const shelf = new THREE.Group();
    shelf.position.set(Math.sin(angle) * 7.2, 0, Math.cos(angle) * 7.2);
    shelf.lookAt(0, 0, 0);

    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 2.4, 0.35),
      new THREE.MeshBasicMaterial({ color: 0x2c211a }),
    );
    frame.position.y = 1.2;
    shelf.add(frame);

    for (let row = 0; row < 4; row++) {
      let x = -0.95;
      while (x < 0.9) {
        const w = 0.07 + rnd() * 0.09;
        const h = 0.34 + rnd() * 0.14;
        const spine = new THREE.Mesh(
          new THREE.BoxGeometry(w, h, 0.22),
          new THREE.MeshBasicMaterial({ color: spineColors[Math.floor(rnd() * spineColors.length)] }),
        );
        spine.position.set(x + w / 2, 0.35 + row * 0.55 + h / 2, 0.09);
        shelf.add(spine);
        x += w + 0.015;
      }
    }
    group.add(shelf);
  }

  // floor lamp with a warm glow ball
  const lamp = new THREE.Group();
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.02, 0.03, 1.5, 8),
    new THREE.MeshBasicMaterial({ color: 0x555044 }),
  );
  pole.position.y = 0.75;
  lamp.add(pole);
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(0.14, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xffd9a0 }),
  );
  glow.position.y = 1.55;
  lamp.add(glow);
  lamp.position.set(1.6, 0, -1.2);
  group.add(lamp);

  // a small side table
  const table = new THREE.Group();
  const top = new THREE.Mesh(
    new THREE.CylinderGeometry(0.35, 0.35, 0.04, 20),
    new THREE.MeshBasicMaterial({ color: 0x4a382a }),
  );
  top.position.y = 0.5;
  table.add(top);
  const leg = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.06, 0.5, 10),
    new THREE.MeshBasicMaterial({ color: 0x3a2c22 }),
  );
  leg.position.y = 0.25;
  table.add(leg);
  table.position.set(-1.3, 0, -0.9);
  group.add(table);

  // ---------- detail pass ----------
  // procedural canvas textures keep the unlit look and need no assets
  const tex = (w, h, draw) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    draw(c.getContext("2d"), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  // attach something flat to the wall ring at a given angle, facing centre
  const onWall = (angle, obj, y) => {
    obj.position.set(Math.sin(angle) * 7.85, y, Math.cos(angle) * 7.85);
    obj.lookAt(0, y, 0);
    group.add(obj);
    return obj;
  };
  // angles halfway between the five bookshelves
  const gapA = (i) => 0.5 + Math.PI / 5 + (i * Math.PI * 2) / 5;

  // rug: woven borders and a centre motif instead of two flat discs
  rug.material.map = tex(512, 512, (g, w, h) => {
    g.fillStyle = "#542433";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#8a5a30";
    g.lineWidth = 14;
    g.strokeRect(28, 28, w - 56, h - 56);
    g.strokeStyle = "#d9b44a";
    g.lineWidth = 4;
    g.strokeRect(48, 48, w - 96, h - 96);
    g.fillStyle = "#8a5a30";
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      g.save();
      g.translate(w / 2 + Math.cos(a) * 120, h / 2 + Math.sin(a) * 120);
      g.rotate(a);
      g.fillRect(-14, -14, 28, 28);
      g.restore();
    }
    g.fillStyle = "#d9b44a";
    g.beginPath();
    g.arc(w / 2, h / 2, 46, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#542433";
    g.beginPath();
    g.arc(w / 2, h / 2, 30, 0, Math.PI * 2);
    g.fill();
  });
  rug.material.color.set(0xffffff);
  rugRing.visible = false; // the pattern carries the ring now

  // wall: faint vertical damask stripes so the cylinder is not one flat colour
  wall.material.map = tex(128, 128, (g, w, h) => {
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "rgba(0,0,0,0.16)";
    for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 6, h);
    g.fillStyle = "rgba(255,255,255,0.05)";
    for (let y = 8; y < h; y += 32)
      for (let x = 16; x < w; x += 32) {
        g.beginPath();
        g.arc(x, y, 3, 0, Math.PI * 2);
        g.fill();
      }
  });
  wall.material.map.wrapS = THREE.RepeatWrapping;
  wall.material.map.repeat.set(28, 1);

  // window onto a night sky, with a pale moon pool on the floor
  const night = tex(256, 320, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#0a0f2e");
    grad.addColorStop(0.7, "#1a2450");
    grad.addColorStop(1, "#2a3462");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    const r = mulberry32(77);
    g.fillStyle = "#ffffff";
    for (let i = 0; i < 70; i++) {
      g.globalAlpha = 0.3 + r() * 0.7;
      g.fillRect(r() * w, r() * h * 0.7, 2, 2);
    }
    g.globalAlpha = 1;
    g.fillStyle = "#f4ecd8";
    g.beginPath();
    g.arc(w * 0.68, h * 0.26, 26, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#1a2450";
    g.beginPath();
    g.arc(w * 0.68 - 10, h * 0.26 - 6, 22, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#101426";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.8);
    g.quadraticCurveTo(w * 0.3, h * 0.68, w * 0.55, h * 0.82);
    g.quadraticCurveTo(w * 0.8, h * 0.94, w, h * 0.78);
    g.lineTo(w, h);
    g.fill();
  });
  const win = new THREE.Group();
  const pane = new THREE.Mesh(
    new THREE.PlaneGeometry(1.5, 1.9),
    new THREE.MeshBasicMaterial({ map: night }),
  );
  pane.position.z = 0.02;
  win.add(pane);
  const frameM = new THREE.MeshBasicMaterial({ color: 0x6a4a2e });
  for (const [fw, fh, fx, fy] of [
    [1.7, 0.1, 0, 0.95],
    [1.7, 0.1, 0, -0.95],
    [0.1, 2.0, -0.85, 0],
    [0.1, 2.0, 0.85, 0],
    [0.06, 1.9, 0, 0],
    [1.5, 0.06, 0, 0],
  ]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, 0.08), frameM);
    bar.position.set(fx, fy, 0.06);
    win.add(bar);
  }
  onWall(gapA(0), win, 1.8);
  const pool = new THREE.Mesh(
    new THREE.CircleGeometry(1.1, 32),
    new THREE.MeshBasicMaterial({
      color: 0x9fb8ff,
      transparent: true,
      opacity: 0.07,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.set(Math.sin(gapA(0)) * 5.6, 0.012, Math.cos(gapA(0)) * 5.6);
  group.add(pool);

  // two framed prints: sunset hills, and a moonlit sea
  const rnd2 = mulberry32(4242);
  const art = (draw) => {
    const gph = new THREE.Group();
    const canvasM = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.7),
      new THREE.MeshBasicMaterial({ map: tex(256, 200, draw) }),
    );
    canvasM.position.z = 0.03;
    gph.add(canvasM);
    const fr = new THREE.Mesh(
      new THREE.BoxGeometry(1.02, 0.82, 0.05),
      new THREE.MeshBasicMaterial({ color: 0x8a5a30 }),
    );
    gph.add(fr);
    return gph;
  };
  onWall(
    gapA(1),
    art((g, w, h) => {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#2c1a4a");
      grad.addColorStop(0.55, "#c4562e");
      grad.addColorStop(0.75, "#e8a04a");
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#f4d06a";
      g.beginPath();
      g.arc(w * 0.5, h * 0.62, 22, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#1a1030";
      g.beginPath();
      g.moveTo(0, h);
      g.lineTo(0, h * 0.7);
      g.lineTo(w * 0.35, h * 0.5);
      g.lineTo(w * 0.6, h * 0.72);
      g.lineTo(w * 0.8, h * 0.58);
      g.lineTo(w, h * 0.75);
      g.lineTo(w, h);
      g.fill();
    }),
    1.7,
  );
  onWall(
    gapA(2),
    art((g, w, h) => {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#0e2a33");
      grad.addColorStop(1, "#06121a");
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#e8e0d0";
      g.beginPath();
      g.arc(w * 0.5, h * 0.3, 16, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "#cfd8e8";
      g.globalAlpha = 0.5;
      for (let y = h * 0.45; y < h; y += 10) {
        const off = rnd2() * 20;
        g.beginPath();
        g.moveTo(w * 0.5 - 30 + off, y);
        g.lineTo(w * 0.5 + 30, y);
        g.stroke();
      }
      g.globalAlpha = 1;
    }),
    1.7,
  );

  // wall clock whose hands follow real time (tickEnvironment)
  const clock = new THREE.Group();
  const face = new THREE.Mesh(
    new THREE.CircleGeometry(0.26, 32),
    new THREE.MeshBasicMaterial({ color: 0xe8e0d0 }),
  );
  face.position.z = 0.03;
  clock.add(face);
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.26, 0.03, 8, 32),
    new THREE.MeshBasicMaterial({ color: 0x6a4a2e }),
  );
  rim.position.z = 0.03;
  clock.add(rim);
  for (let i = 0; i < 12; i++) {
    const tick = new THREE.Mesh(
      new THREE.BoxGeometry(0.015, 0.05, 0.01),
      new THREE.MeshBasicMaterial({ color: 0x2c211a }),
    );
    const a = (i / 12) * Math.PI * 2;
    tick.position.set(Math.sin(a) * 0.21, Math.cos(a) * 0.21, 0.04);
    tick.rotation.z = -a;
    clock.add(tick);
  }
  const hand = (len, wid) => {
    const geo = new THREE.BoxGeometry(wid, len, 0.01);
    geo.translate(0, len / 2, 0); // pivot at the centre, tip at len
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x2c211a }));
    m.position.z = 0.05;
    clock.add(m);
    return m;
  };
  const hourHand = hand(0.12, 0.025);
  const minuteHand = hand(0.19, 0.018);
  onWall(gapA(3), clock, 2.5);

  // armchair facing the reading spot
  const chair = new THREE.Group();
  const fabric = new THREE.MeshBasicMaterial({ color: 0x6a3b3b });
  const chairWood = new THREE.MeshBasicMaterial({ color: 0x3a2c22 });
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.18, 0.65), fabric);
  seat.position.y = 0.42;
  chair.add(seat);
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.14), fabric);
  back.position.set(0, 0.82, -0.28);
  chair.add(back);
  for (const sx of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.3, 0.6), fabric);
    arm.position.set(sx * 0.38, 0.62, 0);
    chair.add(arm);
  }
  for (const [lx, lz] of [
    [-0.3, -0.26],
    [0.3, -0.26],
    [-0.3, 0.26],
    [0.3, 0.26],
  ]) {
    const legC = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, 0.06), chairWood);
    legC.position.set(lx, 0.17, lz);
    chair.add(legC);
  }
  chair.position.set(-2.1, 0, 0.9);
  chair.lookAt(-1.3, 0, -0.9);
  group.add(chair);

  // a leaning tower of books at the foot of one shelf
  const stack = new THREE.Group();
  let sy = 0;
  for (let i = 0; i < 4; i++) {
    const bk = new THREE.Mesh(
      new THREE.BoxGeometry(0.5 - i * 0.04, 0.07, 0.36 - i * 0.03),
      new THREE.MeshBasicMaterial({ color: spineColors[Math.floor(rnd2() * spineColors.length)] }),
    );
    bk.position.y = sy + 0.035;
    bk.rotation.y = (rnd2() - 0.5) * 0.5;
    sy += 0.07;
    stack.add(bk);
  }
  stack.position.set(Math.sin(4.269) * 6.4, 0, Math.cos(4.269) * 6.4);
  group.add(stack);

  // mug on the side table
  const mug = new THREE.Group();
  const cup = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.045, 0.1, 14),
    new THREE.MeshBasicMaterial({ color: 0xd9b44a }),
  );
  cup.position.y = 0.05;
  mug.add(cup);
  const handle = new THREE.Mesh(
    new THREE.TorusGeometry(0.032, 0.01, 6, 14),
    new THREE.MeshBasicMaterial({ color: 0xd9b44a }),
  );
  handle.position.set(0.055, 0.05, 0);
  mug.add(handle);
  mug.position.set(-1.18, 0.52, -0.82);
  group.add(mug);

  // dust motes in the lamplight
  const dustN = 140;
  const dustPos = new Float32Array(dustN * 3);
  const dr = mulberry32(1234);
  for (let i = 0; i < dustN; i++) {
    const a = dr() * Math.PI * 2;
    const r = 1 + dr() * 5.5;
    dustPos[i * 3] = Math.sin(a) * r;
    dustPos[i * 3 + 1] = 0.3 + dr() * 2.6;
    dustPos[i * 3 + 2] = Math.cos(a) * r;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({
      color: 0xffe9c0,
      size: 0.02,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  group.add(dust);

  group.userData.clock = { hour: hourHand, minute: minuteHand };
  group.userData.dust = dust;

  scene.add(group);
  return group;
}

// Per-frame life: the wall clock follows real time, dust drifts slowly.
export function tickEnvironment(env, time) {
  if (!env) return;
  const { clock, dust } = env.userData || {};
  if (clock) {
    const now = new Date();
    const m = now.getMinutes() + now.getSeconds() / 60;
    const h = (now.getHours() % 12) + m / 60;
    clock.minute.rotation.z = -(m / 60) * Math.PI * 2;
    clock.hour.rotation.z = -(h / 12) * Math.PI * 2;
  }
  if (dust) {
    dust.rotation.y = time * 0.01;
    dust.position.y = Math.sin(time * 0.35) * 0.04;
  }
}

// Hide the room during AR passthrough (real world replaces it) and bring it
// back when the session ends or returns to opaque VR.
export function updateEnvironmentVisibility(env, renderer) {
  if (!env) return;
  const session = renderer.xr.getSession();
  const passthrough = Boolean(
    session && session.environmentBlendMode && session.environmentBlendMode !== "opaque",
  );
  env.visible = !passthrough;
}