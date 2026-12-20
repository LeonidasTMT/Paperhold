# Paperhold

> **Your comics. Your headset. Your rules.**
> Because your library shouldn't need a subscription.

Hold manga as a **physical 3D book** in VR/AR — turn pages by hand on Meta
Quest (any WebXR browser), grab leaves mid-turn, resize and place the book
with the controllers — or read the same library in 2D on desktop. Built for
one-handed use from either side. Fully standalone: no build step, no
dependencies to install, no coupling to any server, account, or hosting page.

![Paperhold demo QR — scan on the Quest (Settings > General > Quick Controls > QR code)](vr-reader/demo-qr.png)

**Public demo** (public-domain comics, no install, no PIN, no account):
<https://leonidastmt.github.io/Paperhold/>

## Gameplay

![Paperhold gameplay — full 48 s](vr-reader/video/gameplay.gif)

## Contents

- [Setup](#setup)
- [Quick start (PC)](#quick-start-pc)
- [Opening it on the Quest](#opening-it-on-the-quest)
- [Suggested manga folder structure](#suggested-manga-folder-structure)
- [Controls](#controls)
- [How it gets into the headset](#how-it-gets-into-the-headset)
- [Public demo](#public-demo)
- [Lineage & license](#lineage--license)

---

## Setup

One prerequisite: **Node.js ≥ 18**. Then get the repo:

```
git clone https://github.com/LeonidasTMT/Paperhold.git
cd Paperhold\vr-reader
```

## Quick start (PC)

Prerequisite: **Node.js ≥ 18**. Nothing else.

1. Open **cmd** — press `Win + R`, type `cmd`, press Enter.
2. Change into the reader folder:
   ```
   cd "C:\path\to\Paperhold\vr-reader"
   ```
3. Launch a session pointed at your library:
   ```
   launch-quest.bat "C:\path\to\your\manga"
   ```
4. **What happens next:** three things open — a server window (the
   zero-dependency Node server on port 8090), a cloudflared tunnel window,
   and a **QR image window on your desktop** showing the session URL. The
   server window prints a 6-digit **PIN** and writes it to
   `session-key.txt` *on your machine only* (the static server refuses to
   serve that file over http). Wait for the `TUNNEL URL` line (~10–20 s).
5. Grab the headset and follow the next section.

## Opening it on the Quest

1. **One-time:** `Settings → General → Quick Controls → QR code` — switch
   the built-in QR reader on; it adds a scan entry to the quick-controls
   menu.
2. Open the QR reader and **point it at the QR window on the PC screen**.
   The session URL opens in the Quest browser and the library loads.
3. Folder/live sessions ask for the **PIN** printed in the server window
   (demo mode has no PIN). The device remembers it afterwards.
4. Press **Enter VR** (or **Enter AR**), then point at a cover on the
   library wall and pull the trigger to open a book.
5. When done, close the server and tunnel windows on the PC.

No QR handy? Type the printed
`trycloudflare.com` URL in the Quest browser.

## Suggested manga folder structure

The folder scanner walks your library recursively; any layout of `.cbz` /
`.zip` archives, loose-image folders and `.pdf` files works. A tidy convention:

```
Manga/
├── Some Series/
│   ├── chapter-01.cbz      a folder whose archives ALL carry chapter
│   └── chapter-02.cbz      markers collapses into ONE entry with one
│                           chapter per archive, ordered by the numbers
├── Another Series/
│   ├── ch. 01.cbz          markers: chapter / ch / episode / ep / # plus
│   └── episode-02.cbz      a number, any case, any spacing
└── Loose Image Series/
    ├── 001.jpg             a folder holding images directly = one entry
    └── 002.png
```

- Chapter-marked folders become a single entry (the chapter wall lists the
  archives as chapters). On the shelf these wear a gold "SERIES" ribbon so
  they never read as one-shots; plain subfolder groups wear the same gold
  frame with a "FOLDER" ribbon and their work count. Only single loose
  works keep the plain white frame.
- Everything else stays flat: each `.cbz`/`.zip` = one entry presented as
  a single "Full" chapter, and a folder holding images directly = one
  entry. Mixed folders (some markers, some not) never collapse.
- `.pdf` files are one entry each, read as the same physical book: pages
  rasterize in the headset through the vendored pdf.js (no server-side
  conversion), so novels, artbooks and anthologies fit right in.
- Subfolders otherwise act as shelf groups: one card per folder (with a
  work count), trigger descends into it; loose root files sit beside the
  folder cards. The landing page shows the same arrangement.
- Title = file name without extension (archives), folder name (series and
  image folders); pages sort naturally inside an archive or folder (`2.jpg`
  before `10.jpg`).
- Supported inside archives: stored and deflate entries (plain Node ZIP
  reader, no external tool); page formats: jpg / png / webp / gif / bmp.

## Controls

Quest controllers, either hand:

| Input | Action |
|---|---|
| Stick ←/→ | snap turn 30° |
| Stick click | library wall / back |
| Trigger tap | next page (on the library wall: open the aimed cover) |
| Trigger **hold**, move hand | grab the page edge; lifting/lowering your hand sweeps the leaf back and forth like real paper; release and it falls to whichever side it leans |
| Grip + stick ↑/↓ | resize the book |
| Grip + stick ←/→ | open angle ∠ |
| A / B | next / prev page |
| Point + trigger at the seek bar | the thin bar under the open book shows page / total; drag the knob and release to flip to that page (±1 page uses the normal turn, longer jumps flutter the leaves like a hand-flick) |

## Public demo

This repo hosts a zero-install demo: the reader plus public-domain comics,
served entirely from GitHub Pages — no server, no PIN, no account. The QR
at the top of this README encodes it; regenerate any QR with
`node vr-reader/tools/make-qr.mjs <url> <out.png>`.

The `gh-pages` branch Pages serves is a derived artifact, not a second
source: the **publish demo branch** workflow rebuilds it from `main` on
every push that touches the reader, so the demo can never drift behind the
live code. `node vr-reader/tools/build-demo-branch.mjs` still works as a
manual one-off deploy.

Library content (scans-only, no self-made filler):

- **Mickey Mouse — 1930 book** (the Steamboat Willie era) — faithful scan,
  CC Public Domain Mark, archive.org `mickey-mousenineteenthirtybook`
- **Felix the Cat — 1919** (Pat Sullivan, Gunston Classics) — CC PDM,
  archive.org `felix-the-cat-pat-sullivan-gunston-classics`

Both US-era titles are public domain there because they were published
before 1931 (95-year term expired); the scans are faithful reproductions
and carry the archive.org items' CC PDM marks.

- URL: <https://leonidastmt.github.io/Paperhold/>
- How: `vr-reader/js/static-api.js` (`StaticClient`) serves the library
  from `demo/manifest.json`; page URLs are plain relative paths beside it.
  GitHub Pages is https, which is what WebXR requires.
- `demo/manifest.json` is the whole library: point it at any image set you
  have the rights to and the same reader plays it.
- Regenerate the scan pages with `vr-reader/tools/make-demo-scans.py`
  (needs Pillow with JPEG2000: a fresh `python -m venv` + `pip install
  pillow` provides it; resizes pages to 900 px JPEGs and rewrites the
  manifest).

## Lineage & license

This repo began as a branch inside a fork of Suwayomi-Server (MPL-2.0). The
upstream tree has been removed: Paperhold is independent original code
under MIT. The optional live mode speaks a Suwayomi server's public API the
way any reader client does; nothing else depends on it.

MIT — see [LICENSE](LICENSE). Vendored third-party code is noted in
[vr-reader/vendor/THIRD-PARTY-NOTICES.md](vr-reader/vendor/THIRD-PARTY-NOTICES.md).
Manga content is whatever you own: folder mode reads your own files; the
demo's scans are public domain.
