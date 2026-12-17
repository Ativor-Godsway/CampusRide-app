#!/usr/bin/env python3
"""
CampusRide Wrapped artwork: the 1024 px transparent PNGs in
~/Desktop/CampusRide/3d-assets/wrapped/ (or the folder given) become

  packages/mobile-shared/assets/wrapped/<name>.webp      512 px, in the rider app (OTA)
  packages/mobile-shared/assets/wrapped/png/<name>.png   512 px, the server's share card

To replace a picture: put the new 1024 px PNG in that folder under the SAME
name, run this script, commit both outputs. Nothing else changes.

    python3 scripts/wrapped/assets.py [source-folder]

Needs Pillow (pip install pillow). The app's list of names is
packages/mobile-shared/src/wrapped/art.ts; a missing file fails the bundle.
"""
import sys
from pathlib import Path

from PIL import Image

NAMES = [
    "hero-car", "pioneer-medal", "money-stack", "podium", "route-map",
    "early-bird", "midday-rusher", "afternoon-hustler", "late-bloomer",
    "scholar", "social-butterfly", "foodie", "explorer", "homebody", "commuter",
    "trophy", "sneakers", "believer", "hourglass",
]
SIZE = 512

repo = Path(__file__).resolve().parents[2]
source = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else Path.home() / "Desktop/CampusRide/3d-assets/wrapped"
out = repo / "packages/mobile-shared/assets/wrapped"
(out / "png").mkdir(parents=True, exist_ok=True)

missing = [n for n in NAMES if not (source / f"{n}.png").exists()]
if missing:
    sys.exit(f"Missing in {source}: {', '.join(missing)}")

for name in NAMES:
    image = Image.open(source / f"{name}.png").convert("RGBA")
    image.thumbnail((SIZE, SIZE), Image.Resampling.LANCZOS)
    image.save(out / f"{name}.webp", "WEBP", quality=82, method=6)
    image.save(out / "png" / f"{name}.png", "PNG", optimize=True)
    print(f"{name}: {(out / f'{name}.webp').stat().st_size // 1024} KB webp")
