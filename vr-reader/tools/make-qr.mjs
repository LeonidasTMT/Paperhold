// Zero-dependency QR code writer: any URL in, PNG (and optional console
// ASCII) out. Used by launch-quest.bat for every session link and by
// tools/make-demo-qr flows for the public demo URL, so a Quest's built-in
// scanner (Settings > General > Quick Controls > QR code) can open any of
// them without typing.
//
//   node tools/make-qr.mjs <url> [out.png] [--open] [--ascii]
//
//   --open    open the PNG in the default viewer once written
//   --ascii   also print a scannable ASCII QR (needs a light terminal bg)
//
// Encoder: vendored qrcode-generator (MIT, Kazuhiko Arase) in vendor/.
// PNG: written by hand (grayscale 8-bit) so node's zlib is the only dep.
import { deflateSync } from "node:zlib";
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { qrcode } from "../vendor/qrcode.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const pos = args.filter((a) => !a.startsWith("--"));
if (!pos.length) {
  console.error("usage: node tools/make-qr.mjs <url> [out.png] [--open] [--ascii]");
  process.exit(1);
}
const url = pos[0];
const out = pos[1] ? resolve(pos[1]) : join(here, "..", "qr.png");

const qr = qrcode(0, "H"); // typeNumber 0 = let it pick; H = scan-proof
qr.addData(url);
qr.make();
const n = qr.getModuleCount();

// ---- grayscale PNG (color type 0), scale so the result is ~360 px ----
const QUIET = 4;
const scale = Math.max(4, Math.floor(360 / (n + QUIET * 2)));
const W = (n + QUIET * 2) * scale;
const raw = Buffer.alloc(W * (W + 1)); // +1: filter byte per scanline
let p = 0;
for (let y = 0; y < W; y++) {
  raw[p++] = 0; // filter: none
  for (let x = 0; x < W; x++) {
    const mx = Math.floor(x / scale) - QUIET;
    const my = Math.floor(y / scale) - QUIET;
    const dark = mx >= 0 && my >= 0 && mx < n && my < n && qr.isDark(my, mx);
    raw[p++] = dark ? 0 : 255;
  }
}

const crcTable = [];
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(W, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // color type: grayscale
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
writeFileSync(out, png);
console.log(`${out} (${n} modules, scale ${scale})`);

if (flags.has("--ascii")) {
  for (let y = 0; y < n; y++) {
    let row = "";
    for (let x = 0; x < n; x++) row += qr.isDark(y, x) ? "██" : "  ";
    console.log(row);
  }
}
if (flags.has("--open")) {
  execSync(`cmd /c start "" "${out}"`, { stdio: "ignore" });
}