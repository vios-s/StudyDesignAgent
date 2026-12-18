#!/usr/bin/env python3
"""Download the pinned third-party files this scaffold needs.

The scaffold ships no binaries and no third-party runtime code. This script
fetches them from their official sources, checks every file against a pinned
SHA-256, and saves each licence next to the files it covers:

    vendor/gsap.min.js, vendor/Observer.min.js     GSAP 3.15.1 (npm tarball)
    vendor/GSAP-LICENSE.txt                         licence notice (see below)
    assets/fonts/Geist-Variable.woff2               Geist 1.10.0 (npm tarball)
    assets/fonts/GeistMono-Variable.woff2           Geist Mono 1.10.0
    assets/fonts/OFL-Geist.txt
    tools/.cache/BricolageGrotesque-VF.ttf          google/fonts (display face)
    assets/fonts/OFL-BricolageGrotesque.txt
    tools/.cache/NotoSansSC-VF.ttf                  google/fonts (17 MB, the
    assets/fonts/OFL-NotoSansSC.txt                 source for the CJK subset)

Then, if fontTools and brotli are importable, it converts Bricolage
Grotesque to assets/fonts/BricolageGrotesque-Variable.woff2 (Latin subset,
all axes kept) and runs tools/build-cjk-subset.py to make
assets/fonts/NotoSansSC-500-subset.woff2 (Chinese headings). Without them it
prints how to do those steps.

Usage (Python 3.8+, standard library only):

    python tools/fetch-deps.py              # everything
    python tools/fetch-deps.py --no-cjk     # skip the 17 MB CJK source font
    python tools/fetch-deps.py --force      # download again even if present

Files already present with the right hash are skipped. A file whose hash
does not match is never written. To move to a newer version, change the URL
and the SHA-256 together, after checking the new licence.
"""

import argparse
import base64
import hashlib
import io
import pathlib
import subprocess
import sys
import tarfile
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
UA = {"User-Agent": "project-page-fetch-deps/1.0"}

GSAP_VERSION = "3.15.1"
GSAP_TGZ = "https://registry.npmjs.org/gsap/-/gsap-3.15.1.tgz"
GSAP_TGZ_SHA512 = "63yjWRFWj3QRP1UOuD8kcidCcy3nxb1mMRpwHr/xJRvPfm9GtWOXFAYUiL0ro1fgPq2nY53LR+98pAgy9BumBg=="

GEIST_VERSION = "1.10.0"
GEIST_TGZ = "https://registry.npmjs.org/geist/-/geist-1.10.0.tgz"
GEIST_TGZ_SHA256 = "99d857a86c158a2b509beabc19cf3a2fc06526baf915a39d760a2a7f8c450d56"

GOOGLE_FONTS_COMMIT = "8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5"
GOOGLE_FONTS_RAW = "https://raw.githubusercontent.com/google/fonts/" + GOOGLE_FONTS_COMMIT + "/"

# (member inside the npm tarball, destination, sha256)
GSAP_FILES = [
    ("package/dist/gsap.min.js", "vendor/gsap.min.js",
     "3d1bea374ab1b703cc5c4105358eec63c4465efdc573931dc116e34a0a190c1b"),
    ("package/dist/Observer.min.js", "vendor/Observer.min.js",
     "280fc4a647871104a193cdbccd936654b00a6a3ae95f23249490a5d71157cf06"),
]
GEIST_FILES = [
    ("package/dist/fonts/geist-sans/Geist-Variable.woff2", "assets/fonts/Geist-Variable.woff2",
     "67bf41ef6cef0fc7d3e1e5abe1e04e1e1d4ba0792ae2da13658b72c1b6b7c2ef"),
    ("package/dist/fonts/geist-mono/GeistMono-Variable.woff2", "assets/fonts/GeistMono-Variable.woff2",
     "a3046bc79f8898944237f1a313717eb814d269de934e00f8ab9501d473f84c6e"),
    ("package/LICENSE.txt", "assets/fonts/OFL-Geist.txt",
     "930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137"),
]
# (paths relative to a base URL list, destination, sha256)
DISPLAY_FILES = [
    ("ofl/bricolagegrotesque/BricolageGrotesque%5Bopsz,wdth,wght%5D.ttf", "tools/.cache/BricolageGrotesque-VF.ttf",
     "413e7357809ddd12fd80a96a8a396de0e401638d4acd3cb3e37532f0472ac682"),
    ("ofl/bricolagegrotesque/OFL.txt", "assets/fonts/OFL-BricolageGrotesque.txt",
     "4b5a7d8f37f5602621c8a8d7358a6a2e71317e6c231c661e15aef0275d3e07ba"),
]
CJK_FILES = [
    ("ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf", "tools/.cache/NotoSansSC-VF.ttf",
     "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da"),
    ("ofl/notosanssc/OFL.txt", "assets/fonts/OFL-NotoSansSC.txt",
     "1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9"),
]

GSAP_NOTICE = """GSAP {version} (gsap.min.js, Observer.min.js)
Source: {url}

GSAP is not open-source software. It is distributed under GreenSock's
"Standard 'no charge' license" (the npm package declares:
"Standard 'no charge' license: https://gsap.com/standard-license.").
The package README states: "Copyright (c) 2008-2026, GreenSock. All rights
reserved." The file headers say: "Subject to the terms at
https://gsap.com/standard-license."

The licence text is published only on that web page and may be revised
there. Read it before you deploy. As published at the time this scaffold was
written (effective 30 April 2025, Copyright 2025 Webflow), it grants a
non-exclusive, worldwide licence to use GSAP on any website, web application
or digital interface ("Permitted Uses"), and forbids using it in visual,
no-code animation builders that compete with Webflow, reverse engineering it
to build such products, and removing its proprietary notices.
"""


def say(msg):
    print(msg, flush=True)


def get(urls):
    """Return the bytes of the first URL that answers."""
    last = None
    for url in urls:
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except Exception as exc:  # network errors: try the next mirror
            last = exc
            say(f"    could not fetch {url}: {exc}")
    raise SystemExit(f"error: all sources failed ({last})")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def present(dest, digest, force):
    p = ROOT / dest
    return (not force) and p.exists() and sha256(p.read_bytes()) == digest


def write(dest, data, digest):
    got = sha256(data)
    if got != digest:
        raise SystemExit(f"error: SHA-256 mismatch for {dest}\n  expected {digest}\n  got      {got}\nNothing was written.")
    p = ROOT / dest
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    say(f"  ok  {dest} ({len(data) / 1024:.0f} KB)")


def from_tarball(url, check, members, force, label):
    if all(present(d, h, force) for _, d, h in members):
        say(f"  skip {label}: already present")
        return
    say(f"  get {label}: {url}")
    blob = get([url])
    algo, expected = check
    if algo == "sha512":
        got = base64.b64encode(hashlib.sha512(blob).digest()).decode()
    else:
        got = sha256(blob)
    if got != expected:
        raise SystemExit(f"error: {algo} mismatch for {url}\n  expected {expected}\n  got      {got}")
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        for member, dest, digest in members:
            f = tar.extractfile(member)
            if f is None:
                raise SystemExit(f"error: {member} not found in {url}")
            write(dest, f.read(), digest)


def from_urls(bases, files, force, label):
    for path, dest, digest in files:
        if present(dest, digest, force):
            say(f"  skip {dest}: already present")
            continue
        say(f"  get {label}: {path}")
        write(dest, get([b + path for b in bases]), digest)


def write_gsap_notice(force):
    dest = ROOT / "vendor" / "GSAP-LICENSE.txt"
    if dest.exists() and not force:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(GSAP_NOTICE.format(version=GSAP_VERSION, url=GSAP_TGZ), encoding="utf-8")
    say("  ok  vendor/GSAP-LICENSE.txt")


DISPLAY_OUT = ROOT / "assets" / "fonts" / "BricolageGrotesque-Variable.woff2"
DISPLAY_UNICODES = (list(range(0x20, 0x7F)) + list(range(0xA0, 0x250)) + list(range(0x2000, 0x2070))
                    + [0x20AC, 0x2122, 0x2190, 0x2191, 0x2192, 0x2193, 0x2212, 0x2713, 0x2715])


def build_display(force):
    """Bricolage Grotesque TTF -> woff2, Latin subset, every axis kept."""
    if DISPLAY_OUT.exists() and not force:
        say("  skip assets/fonts/BricolageGrotesque-Variable.woff2: already present")
        return
    try:
        from fontTools import subset
        from fontTools.ttLib import TTFont
        import brotli  # noqa: F401
    except ImportError:
        say("  Bricolage Grotesque woff2 not built: pip install fonttools brotli, then rerun")
        return
    font = TTFont(ROOT / "tools" / ".cache" / "BricolageGrotesque-VF.ttf")
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    opts.hinting = False
    sub = subset.Subsetter(options=opts)
    sub.populate(unicodes=DISPLAY_UNICODES)
    sub.subset(font)
    font.flavor = "woff2"
    font.save(DISPLAY_OUT)
    say(f"  ok  assets/fonts/BricolageGrotesque-Variable.woff2 ({DISPLAY_OUT.stat().st_size / 1024:.0f} KB)")


def build_cjk():
    try:
        import fontTools  # noqa: F401
        import brotli  # noqa: F401
    except ImportError:
        if (ROOT / "assets" / "fonts" / "NotoSansSC-500-subset.woff2").exists():
            say("\nCJK heading subset left as it is (fontTools and brotli are not installed).")
            say("Rebuild it after changing Chinese copy: pip install fonttools brotli,")
            say("then python tools/build-cjk-subset.py")
            return
        say("\nCJK heading font not built: fontTools and brotli are not installed.")
        say("  pip install fonttools brotli")
        say("  python tools/build-cjk-subset.py")
        say("Until then Chinese headings fall back to the system sans and the")
        say("browser logs a 404 for NotoSansSC-500-subset.woff2 on ?lang=zh.")
        return
    say("\nBuilding the CJK heading subset")
    subprocess.run([sys.executable, str(ROOT / "tools" / "build-cjk-subset.py")], check=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-cjk", action="store_true", help="skip the Noto Sans SC source font and the subset build")
    ap.add_argument("--force", action="store_true", help="download again even if the files are present")
    args = ap.parse_args()

    say(f"GSAP {GSAP_VERSION}")
    from_tarball(GSAP_TGZ, ("sha512", GSAP_TGZ_SHA512), GSAP_FILES, args.force, "gsap")
    write_gsap_notice(args.force)

    say(f"Geist {GEIST_VERSION}")
    from_tarball(GEIST_TGZ, ("sha256", GEIST_TGZ_SHA256), GEIST_FILES, args.force, "geist")

    say(f"Bricolage Grotesque @ google/fonts {GOOGLE_FONTS_COMMIT[:7]}")
    from_urls([GOOGLE_FONTS_RAW], DISPLAY_FILES, args.force, "bricolage grotesque")
    build_display(args.force)

    if not args.no_cjk:
        say(f"Noto Sans SC @ google/fonts {GOOGLE_FONTS_COMMIT[:7]}")
        from_urls([GOOGLE_FONTS_RAW], CJK_FILES, args.force, "noto sans sc")
        build_cjk()

    say("\nDone. Commit vendor/ and assets/fonts/ with the site (the Pages")
    say("workflow publishes what is in the repository).")


if __name__ == "__main__":
    main()
