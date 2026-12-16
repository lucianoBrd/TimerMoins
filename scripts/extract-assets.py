#!/usr/bin/env python3
"""Copy TimerPlus assets from the installed application; never modifies the app.

Usage: python3 scripts/extract-assets.py [--app /path/to/TimerPro.app]
Requires macOS's afconvert, assetutil and sips. No network access is used.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(*args: str) -> str:
    return subprocess.check_output(args, text=True, stderr=subprocess.STDOUT)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path,
                        default=Path("/Applications/TimerPlus.app/Wrapper/TimerPro.app"))
    args = parser.parse_args()
    app = args.app.resolve(strict=True)
    target = Path(__file__).resolve().parents[1] / "public/assets"
    for folder in ("fonts", "sounds", "icons"):
        (target / folder).mkdir(parents=True, exist_ok=True)

    catalog = {
        "source": {"app": str(app), "version": "1.8.5", "bundleIdentifier": "com.vgfit.timerplus"},
        "fonts": [], "sounds": [], "icons": [], "assetCatalog": {},
        "limitations": [
            "Assets are copied for this local reconstruction; their original ownership is unchanged.",
            "The installed assetutil supports inventory, not image export. Assets.car images are inventoried but not extracted.",
            "No named Color assets were present in the catalog inventory. Runtime phase colors must be established separately.",
            "PWA icons at 192 and 512 px are resized from the supplied 152 px application icon.",
        ],
    }

    def entry(source: Path, dest: Path, **extra: object) -> dict:
        return {"name": source.stem, "path": dest.relative_to(target.parent).as_posix(),
                "source": source.relative_to(app).as_posix(), "sourceSha256": sha256(source),
                "sha256": sha256(dest), **extra}

    for source in sorted(app.glob("Bebas*.ttf")):
        dest = target / "fonts" / source.name
        shutil.copy2(source, dest)
        catalog["fonts"].append(entry(source, dest))

    for source in sorted(app.glob("*.caf")):
        if source.stem == "mute":
            continue
        dest = target / "sounds" / f"{source.stem}.wav"
        if dest.exists():
            dest.unlink()
        run("/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16", str(source), str(dest))
        catalog["sounds"].append(entry(source, dest, format="audio/wav"))

    for source in (app / "tickTock.wav", app / "silence.wav"):
        if source.exists():
            dest = target / "sounds" / source.name
            shutil.copy2(source, dest)
            catalog["sounds"].append(entry(source, dest, format="audio/wav"))

    for source in sorted(app.glob("AppIcon*.png")):
        dest = target / "icons" / source.name
        run("/usr/bin/sips", "-s", "format", "png", str(source), "--out", str(dest))
        if b"CgBI" in dest.read_bytes()[:40]:
            raise RuntimeError(f"ImageIO did not normalize Apple's CgBI PNG: {dest}")
        catalog["icons"].append(entry(source, dest))

    source = app / "AppIcon76x76@2x~ipad.png"
    if not source.exists():
        source = app / "AppIcon60x60@2x.png"
    for size in (192, 512):
        dest = target / "icons" / f"icon-{size}.png"
        run("/usr/bin/sips", "-s", "format", "png", "-z", str(size), str(size), str(source), "--out", str(dest))
        catalog["icons"].append(entry(source, dest, size=f"{size}x{size}"))

    asset_file = app / "Assets.car"
    inventory = json.loads(run("/usr/bin/assetutil", "--info", str(asset_file)))
    catalog["assetCatalog"] = {
        "source": "Assets.car", "sha256": sha256(asset_file),
        "inventoryCount": len(inventory),
        "assets": [{key: row[key] for key in ("Name", "AssetType", "RenditionName", "Scale", "PixelWidth", "PixelHeight", "ColorModel", "Components") if key in row}
                   for row in inventory if "Name" in row],
    }
    (target / "catalog.json").write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({"fonts": len(catalog["fonts"]), "sounds": len(catalog["sounds"]), "icons": len(catalog["icons"]), "assetCatalogRows": len(inventory), "output": str(target)}))


if __name__ == "__main__":
    main()
