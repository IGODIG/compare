#!/usr/bin/env python3
"""Build a portable single-file copy from the fast, modular GitHub Pages app."""

from __future__ import annotations

import base64
import json
import mimetypes
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def compact(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def asset_data_uri(value: str) -> str:
    if not value.startswith("assets/"):
        return value
    path = (ROOT / value).resolve()
    if ROOT.resolve() not in path.parents or not path.is_file():
        raise SystemExit(f"Imagine locală lipsă: {value}")
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def inline_local_images(value: object) -> object:
    if isinstance(value, str):
        return asset_data_uri(value)
    if isinstance(value, list):
        return [inline_local_images(item) for item in value]
    if isinstance(value, dict):
        return {key: inline_local_images(item) for key, item in value.items()}
    return value


def main() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "assets" / "css" / "styles.css").read_text(encoding="utf-8")
    css += "\n" + (ROOT / "assets" / "css" / "team-views.css").read_text(encoding="utf-8")
    app = (ROOT / "src" / "app.js").read_text(encoding="utf-8")
    matching = (ROOT / "src" / "matching.mjs").read_text(encoding="utf-8")
    search = (ROOT / "src" / "search.mjs").read_text(encoding="utf-8")
    identity = (ROOT / "src" / "model-identity.mjs").read_text(encoding="utf-8")
    # Only the login-expiry part: app.js has its own API address and esc().
    # Renamed instead of cut out, so the result does not depend on how the code is formatted.
    common = re.sub(r"\bexport const (API|esc)\b", r"const _common_\1", (ROOT / "assets" / "js" / "common.mjs").read_text(encoding="utf-8"))
    data = json.loads((ROOT / "data" / "models.json").read_text(encoding="utf-8"))
    model_codes = json.loads((ROOT / "data" / "model-codes.json").read_text(encoding="utf-8"))
    fallbacks = json.loads((ROOT / "data" / "image-fallbacks.json").read_text(encoding="utf-8"))
    manifest = json.loads((ROOT / "data" / "phone-images.json").read_text(encoding="utf-8"))
    evidence = json.loads((ROOT / "data" / "compatibility-evidence.json").read_text(encoding="utf-8"))
    bundles = {
        path.stem: json.loads(path.read_text(encoding="utf-8"))
        for path in (ROOT / "assets" / "image-bundles").glob("*.json")
    }

    fallbacks = inline_local_images(fallbacks)
    bundles = inline_local_images(bundles)
    manifest["images"] = {
        uid: {**record, "file": asset_data_uri(record["file"])}
        for uid, record in manifest.get("images", {}).items()
    }
    base_css = (ROOT / "assets/css/base.css").read_text(encoding="utf-8")
    for font in ("assets/fonts/manrope-latin.woff2", "assets/fonts/manrope-latin-ext.woff2"):
        name = font.rsplit("/", 1)[1]
        base_css = base_css.replace(f"url('../fonts/{name}')", f"url('{asset_data_uri(font)}')")

    # Imports are dropped (the modules are inlined below); renamed ones ("x as y") keep their local name.
    aliases = [m for imp in re.findall(r"^import\b[^;]*;", app, flags=re.MULTILINE) for m in re.findall(r"\b(\w+)\s+as\s+(\w+)\b", imp)]
    app = re.sub(r"^import\b[^;]*;\s*", "", app, flags=re.MULTILINE)
    app = "".join(f"const {local} = {name};\n" for name, local in aliases) + app
    core = "\n".join(re.sub(r"\bexport\s+(?=function\s|const\s)", "", module) for module in (common, matching, search, identity))
    app = core + "\n" + app
    # Plan and the dashboard: a separate module on the site, inlined here (no imports from a file:// page).
    views = (ROOT / "src" / "team-views.mjs").read_text(encoding="utf-8").replace("export function install", "function install", 1)
    views = re.sub(r"export const styles\s*=\s*new Promise\(.*?\n\}\);\n", "const styles=Promise.resolve();\n", views, count=1, flags=re.S)
    app, views_count = re.subn(r"await import\(\s*['\"]\./team-views\.mjs(?:\?v=[^'\"]*)?['\"]\s*\)", lambda _m: "(()=>{" + views + "\nreturn {install,styles}})()", app, count=1)
    if views_count != 1:
        raise SystemExit("Nu am putut încorpora team-views.mjs în aplicația autonomă.")
    magnet_logo = asset_data_uri("assets/magnet-logo.jpg")
    app = app.replace("./assets/magnet-logo.jpg", magnet_logo)
    brand_logos = {
        name: asset_data_uri(f"assets/brands/{name}.svg")
        for name in ("apple", "samsung", "xiaomi", "oppo", "realme", "honor", "huawei", "oneplus")
    }
    app, logo_map_count = re.subn(
        r"const BRAND_LOGOS\s*=\s*\{[^}]+\};",
        f"const BRAND_LOGOS={compact(brand_logos)};",
        app,
        count=1,
    )
    if logo_map_count != 1:
        raise SystemExit("Nu am putut încorpora siglele brandurilor în aplicația autonomă.")
    data_init = re.search(r"const \[\s*EMBEDDED_DATA,\s*MODEL_CODES,\s*IMAGE_FALLBACKS,\s*IMAGE_MANIFEST\s*\]\s*=", app)
    if not data_init:
        raise SystemExit("Nu am găsit încărcarea catalogului în app.js.")
    data_start = data_init.start()
    data_end = re.search(r"\n\s*const EMBEDDED_BUNDLES", app[data_start:]).start() + data_start
    app = app[:data_start] + (
        f"const [EMBEDDED_DATA,MODEL_CODES,IMAGE_FALLBACKS,IMAGE_MANIFEST]="
        f"[{compact(data)},{compact(model_codes)},{compact(fallbacks)},{compact(manifest)}];"
    ) + app[data_end:]
    app, bundles_count = re.subn(r"const EMBEDDED_BUNDLES\s*=\s*\{\};", lambda _m: f"const EMBEDDED_BUNDLES={compact(bundles)};", app, count=1)
    if bundles_count != 1:
        raise SystemExit("Nu am putut încorpora pachetele de imagini în aplicația autonomă.")

    app = app.replace(
        "loadJSON('./data/compatibility-evidence.json')",
        f"Promise.resolve({compact(evidence)})",
    )
    if any(f"loadJSON('{path}')" in app for path in ('./data/models.json', './data/model-codes.json', './data/image-fallbacks.json', './data/phone-images.json')):
        raise SystemExit("Nu am putut încorpora toate fișierele JSON în aplicația autonomă.")

    html = re.sub(r'<link rel="stylesheet" href="\./assets/css/styles\.css(?:\?[^"]*)?">', f"<style>\n{css}\n</style>", html, count=1)
    html = re.sub(r'<link rel="stylesheet" href="\./assets/css/base\.css(?:\?[^"]*)?">', lambda _m: f"<style>\n{base_css}\n</style>", html, count=1)
    login_css = (ROOT / "assets/css/login.css").read_text(encoding="utf-8")
    html = re.sub(r'<link rel="stylesheet" href="\./assets/css/login\.css(?:\?[^"]*)?">', lambda _m: f"<style>\n{login_css}\n</style>", html, count=1)
    html = re.sub(r'<link rel="preload" href="\./assets/fonts/[^\"]+" as="font" type="font/woff2" crossorigin>\n?', "", html)
    html = re.sub(r'<script type="module" src="\./src/app\.js(?:\?[^"]*)?"></script>', lambda _: f"<script type=\"module\">\n{app}\n</script>", html, count=1)
    html = html.replace("./assets/magnet-logo.jpg", magnet_logo)
    output = ROOT / "index-complet.html"
    output.write_text(html, encoding="utf-8", newline="\n")
    print(f"Creat {output.name}: {output.stat().st_size:,} bytes.")


if __name__ == "__main__":
    main()
