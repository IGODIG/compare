#!/usr/bin/env python3
"""Validate MAGNET's unified PWA manifest, offline shell, and deployment guardrails."""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"


def fail(message: str) -> None:
    raise SystemExit(f"PWA validation failed: {message}")


def main() -> None:
    manifest_path = ROOT / "manifest.webmanifest"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        fail(f"manifest invalid: {error}")

    if manifest.get("name") != "MAGNET" or manifest.get("short_name") != "MAGNET":
        fail("root manifest must identify one app named MAGNET")
    if manifest.get("start_url") != "/echipa/" or manifest.get("scope") != "/":
        fail("MAGNET must start at /echipa/ and own the root scope")
    if manifest.get("display") != "standalone":
        fail("display must be standalone")

    expected_icons = {
        "icon-192.png": (192, 192),
        "icon-512.png": (512, 512),
        "icon-512-maskable.png": (512, 512),
        "apple-touch-icon.png": (180, 180),
    }
    try:
        from PIL import Image
    except ImportError:
        fail("Pillow is required to validate generated MAGNET PNG icons")

    for filename, dimensions in expected_icons.items():
        icon_path = ROOT / "assets" / "pwa" / filename
        if not icon_path.is_file():
            fail(f"official MAGNET PNG icon is missing: {icon_path}")
        try:
            with Image.open(icon_path) as icon_image:
                if icon_image.format != "PNG" or icon_image.size != dimensions:
                    fail(f"{filename} must be a {dimensions[0]}x{dimensions[1]} PNG")
        except OSError as error:
            fail(f"{filename} cannot be opened as an image: {error}")

    for icon in manifest.get("icons", []):
        icon_path = ROOT / icon.get("src", "").lstrip("/")
        if not icon_path.is_file():
            fail(f"manifest icon is missing: {icon.get('src')}")

    if not (ROOT / "offline.html").is_file():
        fail("offline.html is missing")
    sw = (ROOT / "sw.js").read_text(encoding="utf-8")
    if "magnet-pwa-v3" not in sw or 'caches.match("/offline.html")' not in sw:
        fail("service worker cache version or route-safe offline fallback is missing")
    if not re.search(r"rapoarte-z|salariu|vanzari|reparatii", sw):
        fail("operational API cache exclusions are not declared")
    if "cache.put(request" not in sw or "isSensitiveOrApiPath" not in sw:
        fail("cache guard is missing")

    hub = (ROOT / "echipa" / "index.html").read_text(encoding="utf-8")
    if 'href="/manifest.webmanifest"' not in hub or 'href="../"' not in hub or "beforeinstallprompt" not in hub:
        fail("hub must link the root manifest, COMPARE and Android install prompt")
    if 'href="../"' not in hub or "tile-compare" not in hub:
        fail("COMPARE tile is missing from the MAGNET hub")

    sales = (ROOT / "vanzari" / "index.html").read_text(encoding="utf-8")
    if 'rel="manifest"' in sales:
        fail("secondary Vânzări manifest link must be removed")

    workflow = (ROOT / ".github" / "workflows" / "deploy-compare.yml").read_text(encoding="utf-8")
    if "branches: [feature/pwa-install]" not in workflow:
        fail("Cloudflare automatic deployment must be limited to the test branch")
    if "python3 scripts/validate_pwa.py" not in workflow:
        fail("PWA validator is not wired into CI")

    if DIST.exists():
        required = [
            "index.html", "offline.html", "manifest.webmanifest", "sw.js",
            "echipa/index.html", "vanzari/index.html", "rapoarte-z/index.html",
            "reparatii/index.html", "reparatii/status/index.html",
            "salariu/index.html", "servicii/index.html", "taxe/index.html",
            "data/models.json", "data/phone-images.json",
            "data/image-fallbacks.json", "data/model-codes.json",
        ]
        missing = [path for path in required if not (DIST / path).is_file()]
        if missing:
            fail("Cloudflare dist is missing: " + ", ".join(missing))
        for entry in re.findall(r'"(/(?:echipa|vanzari|rapoarte-z|reparatii|salariu|servicii|taxe)/)"', sw):
            if not (DIST / entry.lstrip("/") / "index.html").is_file():
                fail(f"pre-cached route missing from dist: {entry}")

    print("OK: one MAGNET manifest, hub entry point, official PNG icons, offline fallback, public-data-only caching and test-only deployment.")


if __name__ == "__main__":
    main()
