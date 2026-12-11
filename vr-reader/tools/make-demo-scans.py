# Fetch era-appropriate public-domain comic scans into the demo library.
#
#   python tools/make-demo-scans.py     (needs: pip install pillow,
#                                        a build with JPEG2000 support -
#                                        check PIL.features.check("jpg_2000"))
#
# Sources (all CC Public Domain Mark, faithful scans of works that are
# public domain in the US: published before 1931):
#   - Mickey Mouse, 1930 book            archive.org/mickey-mousenineteenthirtybook
#   - Felix the Cat, 1919 (Pat Sullivan) archive.org/felix-the-cat-pat-sullivan-gunston-classics
# Pages arrive as JP2 (archive.org _jp2.zip); they are resized to 900 px wide
# JPEGs (~150 KB each) so the gh-pages branch stays light.
# The script also (re)writes demo/manifest.json entries for these titles,
# keeping whatever else the manifest already lists (e.g. the CC0 vector set
# from make-demo-comic.mjs) after them.
import io
import json
import os
import re
import tempfile
import urllib.request
import zipfile

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
DEMO = os.path.join(HERE, "..", "demo")
PAGES = os.path.join(DEMO, "pages")
MANIFEST = os.path.join(DEMO, "manifest.json")

SOURCES = [
    {
        "id": "mickey-1930",
        "title": "Mickey Mouse - 1930 Book (Steamboat Willie era)",
        "author": "Public-domain scan: archive.org mickey-mousenineteenthirtybook (CC PDM)",
        "zip": "https://archive.org/download/mickey-mousenineteenthirtybook/mickey%20mouse%20page%20unlknown%20game_jp2.zip",
    },
    {
        "id": "felix-1919",
        "title": "Felix the Cat - 1919 (Pat Sullivan, Gunston Classics)",
        "author": "Public-domain scan: archive.org felix-the-cat-pat-sullivan-gunston-classics (CC PDM)",
        "zip": "https://archive.org/download/felix-the-cat-pat-sullivan-gunston-classics/FELIX%20THE%20CAT-PAT%20SULLIVAN-GUNSTON%20CLASSICS_jp2.zip",
    },
]

WIDTH = 900
QUALITY = 80


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "vr-reader-demo/1.0"})
    with urllib.request.urlopen(req, timeout=300) as r, open(dest, "wb") as f:
        f.write(r.read())


def num(name):
    m = re.search(r"_(\d+)\.jp2$", name)
    return int(m.group(1)) if m else 0


def main():
    os.makedirs(PAGES, exist_ok=True)
    entries = []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        for src in SOURCES:
            zpath = os.path.join(tmp, src["id"] + ".zip")
            print("downloading", src["id"])
            download(src["zip"], zpath)
            zf = zipfile.ZipFile(zpath)
            names = sorted(
                (n for n in zf.namelist() if n.lower().endswith(".jp2")), key=num
            )
            pages = []
            for i, n in enumerate(names, 1):
                # open() keeps a file handle on Windows until closed explicitly
                im = Image.open(io.BytesIO(zf.read(n)))
                im.load()
                im = im.convert("RGB")
                if im.width > WIDTH:
                    im = im.resize(
                        (WIDTH, round(im.height * WIDTH / im.width)), Image.LANCZOS
                    )
                out = os.path.join(PAGES, f"{src['id']}-{i:02d}.jpg")
                im.save(out, "JPEG", quality=QUALITY)
                im.close()
                pages.append(f"pages/{src['id']}-{i:02d}.jpg")
                print("  ", os.path.basename(out), f"{os.path.getsize(out)//1024} KB")
            zf.close()
            entries.append(
                {
                    "id": src["id"],
                    "title": src["title"],
                    "author": src["author"],
                    "cover": pages[0],
                    "chapters": [{"name": "The whole book", "pages": pages}],
                }
            )

    manifest = {"name": "Suwayomi VR Reader public demo", "license": "mixed - see per-title credit", "library": []}
    if os.path.exists(MANIFEST):
        with open(MANIFEST, encoding="utf-8") as f:
            old = json.load(f)
        keep = [m for m in old.get("library", []) if m["id"] not in {e["id"] for e in entries}]
        manifest["license"] = old.get("license", manifest["license"])
    else:
        keep = []
    manifest["library"] = entries + keep
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("manifest:", [m["id"] for m in manifest["library"]])


if __name__ == "__main__":
    main()