#!/usr/bin/env python3
"""Generate platform-ready MAGNET PWA icons from the official repository logo."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "magnet-logo.jpg"
OUT = ROOT / "assets" / "pwa"
BG = (15, 16, 18, 255)

def make_icon(size: int, filename: str, safe_area: float = 0.78) -> None:
    with Image.open(SOURCE) as source:
        logo = source.convert("RGBA")
    canvas = Image.new("RGBA", (size, size), BG)
    max_edge = int(size * safe_area)
    scale = min(max_edge / logo.width, max_edge / logo.height)
    dimensions = (max(1, round(logo.width * scale)), max(1, round(logo.height * scale)))
    logo = logo.resize(dimensions, Image.Resampling.LANCZOS)
    position = ((size - dimensions[0]) // 2, (size - dimensions[1]) // 2)
    canvas.alpha_composite(logo, position)
    canvas.convert("RGB").save(OUT / filename, format="PNG", optimize=True)

def main() -> None:
    if not SOURCE.is_file():
        raise SystemExit(f"Official MAGNET logo not found: {SOURCE}")
    OUT.mkdir(parents=True, exist_ok=True)
    make_icon(180, "apple-touch-icon.png", 0.82)
    make_icon(192, "icon-192.png", 0.80)
    make_icon(512, "icon-512.png", 0.80)
    # Maskable artwork stays within the central safe zone required by Android launchers.
    make_icon(512, "icon-512-maskable.png", 0.64)
    print("Generated MAGNET PWA PNG icons from assets/magnet-logo.jpg")

if __name__ == "__main__":
    main()
