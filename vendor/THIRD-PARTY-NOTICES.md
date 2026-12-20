# Third-party notices

## three.js

`vendor/three.module.js` is three.js r169, vendored verbatim (no bundler, no
modifications). three.js is MIT licensed:

```
/**
 * @license
 * Copyright 2010-2024 Three.js Authors
 * SPDX-License-Identifier: MIT
 */
```

Full license text: https://github.com/mrdoob/three.js/blob/dev/LICENSE

## qrcode-generator

`vendor/qrcode.mjs` is the ESM build of qrcode-generator by Kazuhiko Arase,
vendored verbatim (MIT): https://github.com/kazuhikoarase/qrcode-generator
It is used only by `tools/make-qr.mjs` (server-side QR writing for session
and demo links); the reader page itself never loads it.

## pdf.js

`vendor/pdf.min.mjs` + `vendor/pdf.worker.min.mjs` are pdf.js 4.10.38 (Mozilla
Foundation), vendored verbatim from the npm `pdfjs-dist` build. Apache-2.0
licensed; full text in `vendor/pdfjs-LICENSE.txt`. Used only when a library
item is a .pdf: pages are rendered client-side to canvas and fed through the
same texture pipeline as comic pages. https://github.com/mozilla/pdf.js

## cloudflared (optional, launcher only)

`launch-quest.bat` may download the official Cloudflare `cloudflared` binary
into `tools/` (gitignored) when the optional `tunnel` argument is used.
cloudflared is Apache-2.0 licensed and obtained directly from Cloudflare's
public releases; it is not distributed with this project.