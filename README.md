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

![Paperhold gameplay preview](vr-reader/video/gameplay.gif)

Full clip (48 s, 7 MB): [gameplay.mp4 on the media-1 release](https://github.com/LeonidasTMT/Paperhold/releases/download/media-1/gameplay.mp4)
— the working copy lives in the repo at `vr-reader/video/gameplay.mp4`.

Why a gif and not a playable mp4 in this spot: GitHub's README sanitizer
strips `<video>` tags unless the src is a `github.com/user-attachments`
URL, and those links can only be created by uploading through the web UI
(verified empirically: release-asset and repo-local URLs both get stripped).
For the true inline player: open any issue here, drag `gameplay.mp4` into
the comment box, copy the `user-attachments` link it produces, and swap the
gif line for `<video src="<that link>" width="640" controls></video>`.
Until then the gif autoplays inline and the release link carries full
quality. Updating the clip: overwrite `video/gameplay.mp4`, re-render the
gif with the ffmpeg palette recipe (in git history), and upload a new
release asset (`media-2`) so any old embeds keep working.

## Contents

- [Setup](#setup)
- [Quick start (PC)](#quick-start-pc)
- [Opening it on the Quest](#opening-it-on-the-quest)
- [Suggested manga folder structure](#suggested-manga-folder-structure)
- [Controls](#controls)
- [How it gets into the headset](#how-it-gets-into-the-headset)
- [Public demo](#public-demo)
- [Strangers joining](#strangers-joining)
- [Security model](#security-model)
- [Deploying the demo](#deploying-the-demo)
- [Lineage & license](#lineage--license)

---

## Setup

One prerequisite: **Node.js ≥ 18**. Then get the repo:

```
git clone https://github.com/LeonidasTMT/Paperhold.git
cd Paperhold\vr-reader
```

Nothing else to install, no account, no GitHub Pages, no publishing. What
follows is per-session work: [Quick start](#quick-start-pc). Strangers who
want a permanent bookmark page (pure convenience) see
[Strangers joining](#strangers-joining).

## Quick start (PC)

Prerequisite: **Node.js ≥ 18**. Nothing else.

1. Open **cmd** — press `Win + R`, type `cmd`, press Enter.
2. Change into the reader folder:
   ```
   cd /d "C:\path\to\Paperhold\vr-reader"
   ```
3. Launch a session pointed at your library:
   ```
   launch-quest.bat "C:\path\to\your\manga"
   ```
   (No argument → demo mode with a mock library. An `http(s)://host`
   argument → live mode, proxying your own Suwayomi server.)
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

No QR handy? Alternatives, in order of effort: type the printed
`trycloudflare.com` URL in the Quest browser; `adb reverse tcp:8090
tcp:8090` then open `http://localhost:8090/` on the Quest; or the
bookmarked launcher page from [Strangers joining](#strangers-joining).

## Suggested manga folder structure

The folder scanner walks your library recursively; any layout of `.cbz` /
`.zip` archives and loose-image folders works. A tidy convention:

```
Manga/
├── Some Series/
│   ├── chapter-01.cbz      each .cbz/.zip = one library entry
│   └── chapter-02.cbz      one archive per chapter; order = natural
│                           sort of the file names
└── Loose Image Series/
    ├── 001.jpg             a folder holding images directly = one entry
    └── 002.png
```

- Title = file name without extension (archives), or folder name (image
  folders); pages sort naturally inside an archive or folder (`2.jpg`
  before `10.jpg`).
- A whole `.cbz` is presented as one chapter; split multi-chapter works
  into `chapter-01.cbz`, `chapter-02.cbz`, … and name them in reading
  order.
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

Desktop: drag to rotate the book, wheel or +/− buttons to resize, arrow
keys and +/− for pages.

## How it gets into the headset

WebXR requires a **secure context**: `https://…` or `http://localhost`.
The launcher handles this for you, in this order:

1. **adb localhost — nothing to configure.** If `adb` is on your PC (Quest
   developer mode + USB/Wi-Fi debugging, one-time), the launcher runs
   `adb reverse` automatically and you simply open
   `http://localhost:8090/` **on the Quest**.
2. **Https tunnel — on by default.** The launcher spins up a temporary
   [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
   tunnel and prints a `https://….trycloudflare.com` URL. Pass `notunnel`
   to skip it.
3. **Bookmarked launcher page — optional convenience.** See
   [Strangers joining](#strangers-joining).

Your own https reverse proxy (caddy/nginx/Traefik) still works if you
prefer it — the server is plain http on your LAN. The app never talks to
anything but *this* server (same origin); credentials for a live-mode
Suwayomi instance stay between your headset and your own server.

## Public demo

This repo hosts a zero-install demo: the reader plus public-domain comics,
served entirely from GitHub Pages — no server, no PIN, no account. The QR
at the top of this README encodes it; regenerate any QR with
`node vr-reader/tools/make-qr.mjs <url> <out.png>`.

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

## Strangers joining

**No GitHub setup required.** The whole procedure is: clone, launch, scan
the QR window that opens on the PC. No account, no Pages, no publishing —
the bookmark page in step 2 is a convenience (a permanent redirect to your
running session), never a requirement. The public demo on GitHub Pages is
maintained by the repo owner alone; nothing about it is needed to run your
own library.

1. You already have the repo — see [Setup](#setup) above.
2. **Optional but recommended — your own bookmark page** (never a public
   directory: it is *your* repo and it only ever contains *your* session
   link):
   ```
   powershell -ExecutionPolicy Bypass -File vr-reader\tools\create-link-repo.ps1 -Repo yourname/vr-session
   ```
   It creates the repo (via the GitHub API, using the credentials your
   `git` already works with), seeds the launcher page, enables Pages and
   writes `vr-reader/config.json` for you, then prints the URL to
   bookmark. (No stored git credentials? Create an empty repo named
   `vr-session` on github.com first, then re-run.)
3. Bookmark the printed `https://yourname.github.io/vr-session/` on your
   Quest — once, forever.
4. Every session: `launch-quest.bat "C:\path\to\your\manga"`, then scan
   the QR window on the PC (or open your bookmark), and type the PIN.

**This page is per-user, on purpose.** The bookmark reads *your* repo's
`latest.json`, so it can only ever redirect to *your* session. Sharing
somebody's bookmarked page would send visitors to that person's PC.

## Security model

- The session key never appears in URLs, logs, or published pages. It is
  shown once on your PC and stored in a file that the static server
  **refuses to serve** (denylist: `session-*`, `tunnel*`, `qr-*`, `tools/`).
- Every `/api/*` request must present the key (`X-Session-Key` header).
  Wrong keys are rate-limited: >15 failures/minute per IP → 60 s lockout.
- In **demo mode** (no target) the gate is open by design — there is
  nothing to protect; pass a target to lock it.
- Static serving is path-traversal safe and `Cache-Control: no-store` so
  the headset always runs current code.

## Deploying the demo

- Rebuild/publish: `node vr-reader/tools/build-demo-branch.mjs`
  (force-pushes the `gh-pages` branch; the demo is a build artifact, not a
  second codebase). If Pages 404s or serves stale content, push any commit
  to `gh-pages` to re-trigger the build.
- QR codes: `node vr-reader/tools/make-qr.mjs <url> <out.png> [--open]` —
  zero dependencies (vendored MIT qrcode-generator + hand-rolled PNG
  writer); `launch-quest.bat` calls it for every session link.

## Lineage & license

This repo began as a branch inside a fork of Suwayomi-Server (MPL-2.0). The
upstream tree has been removed: Paperhold is independent original code
under MIT. The optional live mode speaks a Suwayomi server's public API the
way any reader client does; nothing else depends on it.

MIT — see [LICENSE](LICENSE). Vendored third-party code is noted in
[vr-reader/vendor/THIRD-PARTY-NOTICES.md](vr-reader/vendor/THIRD-PARTY-NOTICES.md).
Manga content is whatever you own: folder mode reads your own files; the
demo's scans are public domain.