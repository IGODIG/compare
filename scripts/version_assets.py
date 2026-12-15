#!/usr/bin/env python3
"""Stamp every local CSS/JS link in the site's HTML pages with ?v=<content hash>.

Browsers then load a fresh copy exactly when a file changes, with no manual
?v= bumps. Run it before committing; `--check` (used in CI) fails if a stamp
is out of date.
"""
import hashlib
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SKIP = {"index-complet.html"}
# Every folder with site scripts, found by itself so a new page (e.g. servicii/) is never missed.
NOT_SITE = {"node_modules", "worker", "tests", "scripts", "docs", "data"}
SCRIPT_DIRS = tuple(
    sorted(
        str(d.relative_to(ROOT))
        for d in [ROOT / "assets" / "js", *ROOT.iterdir()]
        if d.is_dir() and not d.name.startswith(".") and d.name not in NOT_SITE and d.name != "assets"
    )
)
IMPORT = re.compile(r'''(?P<attr>(?:from|import|URL)\s*\(?(?P<q>['"]))(?P<path>\.\.?/[^'"?#]+\.(?:m?js|css))(?:\?v=[^'"#]*)?(?P<end>(?P=q))''')
REF = re.compile(r'''(?P<attr>(?:href|src)=")(?P<path>(?!https?:|//|data:)[^"?#]+\.(?:css|js|mjs))(?:\?v=[^"#]*)?(?P<end>")''')


def stamp(html_path: pathlib.Path, text: str, pattern: re.Pattern = REF) -> str:
    def repl(m: re.Match) -> str:
        target = (html_path.parent / m["path"]).resolve()
        if not target.is_file():
            return m[0]
        digest = hashlib.sha256(target.read_bytes()).hexdigest()[:10]
        return f'{m["attr"]}{m["path"]}?v={digest}{m["end"]}'
    return pattern.sub(repl, text)


def main() -> int:
    check = "--check" in sys.argv
    stale = []
    scripts = [f for d in SCRIPT_DIRS for f in sorted((ROOT / d).rglob("*")) if f.suffix in (".js", ".mjs")]
    for _ in range(5):  # imports inside scripts first; repeat so chains settle
        changed = False
        for script in scripts:
            text = script.read_text(encoding="utf-8")
            new = stamp(script, text, IMPORT)
            if new != text:
                changed = True
                if script.relative_to(ROOT) not in stale:
                    stale.append(script.relative_to(ROOT))
                if check:
                    continue
                script.write_text(new, encoding="utf-8")
        if check or not changed:
            break
    for page in sorted(ROOT.rglob("*.html")):
        if page.name in SKIP or any(part.startswith(".") or part == "node_modules" for part in page.relative_to(ROOT).parts):
            continue
        text = page.read_text(encoding="utf-8")
        new = stamp(page, text)
        if new != text:
            stale.append(page.relative_to(ROOT))
            if not check:
                page.write_text(new, encoding="utf-8")
    if check and stale:
        print("Versiuni ?v= învechite în:", *stale, sep="\n  ")
        print("Rulează: python3 scripts/version_assets.py")
        return 1
    print("Verificat: OK" if check else f"Actualizat: {len(stale)} fișiere")
    return 0


if __name__ == "__main__":
    sys.exit(main())
