"""Build branded icons, store promo assets, and Chrome/Firefox zip packages."""

from pathlib import Path
import sys
import zipfile
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
ICONS = EXT / "icons"
STORE = ROOT / "store-assets"
DIST = ROOT / "dist"
VERSION = "2026.12.31"


def load_font(size: int, bold: bool = False):
    candidates = [
        r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf",
    ]
    for c in candidates:
        if Path(c).exists():
            return ImageFont.truetype(c, size)
    return ImageFont.load_default()


def cover_crop(img: Image.Image, target_w: int, target_h: int) -> Image.Image:
    sw, sh = img.size
    scale = max(target_w / sw, target_h / sh)
    nw, nh = int(round(sw * scale)), int(round(sh * scale))
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)
    left = (nw - target_w) // 2
    top = (nh - target_h) // 2
    return resized.crop((left, top, left + target_w, top + target_h))


def strip_white_corners_floodfill(img: Image.Image, threshold: int = 232) -> Image.Image:
    """Outside-in perimeter flood fill so outer white corners become transparent."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    visited = bytearray(w * h)
    stack = []

    def is_bg(r, g, b):
        return r >= threshold and g >= threshold and b >= threshold

    for x in range(w):
        for y in (0, h - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    stack.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    stack.append((x, y))

    while stack:
        x, y = stack.pop()
        px[x, y] = (0, 0, 0, 0)
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not visited[idx]:
                    r, g, b, _ = px[nx, ny]
                    if is_bg(r, g, b):
                        visited[idx] = 1
                        stack.append((nx, ny))
    return rgba


def build_icons(src_icon_path: Path):
    ICONS.mkdir(parents=True, exist_ok=True)
    STORE.mkdir(parents=True, exist_ok=True)
    img = strip_white_corners_floodfill(Image.open(src_icon_path))
    img.save(STORE / "icon-1024.png", "PNG")
    for size in (16, 48, 128):
        out = img.resize((size, size), Image.Resampling.LANCZOS)
        out.save(ICONS / f"icon-{size}.png", "PNG")
    print(f"Icons written to {ICONS}")


def draw_promo_overlay(base: Image.Image, title: str, subtitle_lines: list[str], badge: str | None = None):
    img = base.convert("RGBA")
    w, h = img.size
    # Dark gradient overlay on left half so text stays razor-sharp
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    grad_w = int(w * 0.70)
    for x in range(grad_w):
        t = 1.0 - (x / grad_w)
        alpha = int(235 * (t ** 1.15))
        draw.line([(x, 0), (x, h)], fill=(8, 12, 24, alpha))
    img = Image.alpha_composite(img, overlay)
    draw = ImageDraw.Draw(img)

    pad_x = max(22, int(w * 0.05))
    title_size = max(20, int(h * 0.092))
    sub_size = max(12, int(h * 0.036))
    f_title = load_font(title_size, bold=True)
    f_sub = load_font(sub_size, bold=False)

    cy = int(h * 0.36)
    if badge:
        f_badge = load_font(max(10, int(h * 0.028)), bold=True)
        bbox = draw.textbbox((0, 0), badge, font=f_badge)
        bw, bh = bbox[2] - bbox[0] + 22, bbox[3] - bbox[1] + 12
        draw.rounded_rectangle(
            [pad_x, cy - bh - 16, pad_x + bw, cy - 16],
            radius=bh // 2,
            fill=(147, 51, 234, 225),
        )
        draw.text((pad_x + 11, cy - bh - 12), badge, font=f_badge, fill=(255, 255, 255, 255))

    draw.text((pad_x, cy), title, font=f_title, fill=(248, 250, 252, 255))
    sy = cy + title_size + 18
    for line in subtitle_lines:
        draw.text((pad_x, sy), line, font=f_sub, fill=(203, 213, 225, 255))
        sy += sub_size + 10
    return img.convert("RGB")


def build_promos(src_banner_path: Path):
    STORE.mkdir(parents=True, exist_ok=True)
    raw = Image.open(src_banner_path).convert("RGBA")
    raw.save(STORE / "banner-raw.png", "PNG")

    # Small promo tile: 440x280
    small = cover_crop(raw, 440, 280)
    small = draw_promo_overlay(small, "AGY Bridge", ["Local MCP • Chrome & Firefox"], None)
    small.save(STORE / "promo-440x280.png", "PNG")

    # Marquee promo tile: 1400x560
    marquee = cover_crop(raw, 1400, 560)
    marquee = draw_promo_overlay(
        marquee,
        "AGY Browser Bridge",
        ["Live browser connected locally to", "Antigravity MCP over 127.0.0.1"],
        "LOCAL-ONLY  •  ZERO CLOUD",
    )
    marquee.save(STORE / "marquee-1400x560.png", "PNG")

    # Store screenshot: 1280x800
    shot = cover_crop(raw, 1280, 800)
    shot = draw_promo_overlay(
        shot,
        "AGY Browser Bridge",
        ["Tab Groups  •  Accidental Input Lock", "Unrestricted Uploads  •  Console & Network"],
        "CHROME & FIREFOX  •  v2026.12.31",
    )
    shot.save(STORE / "screenshot-1280x800.png", "PNG")
    print(f"Store promo assets written to {STORE}")


def build_zip(target_path: Path, is_firefox: bool):
    if target_path.exists():
        target_path.unlink()
    with zipfile.ZipFile(target_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file in sorted(EXT.rglob("*")):
            if not file.is_file():
                continue
            rel = file.relative_to(EXT).as_posix()
            if rel.startswith(".") or rel.endswith(".bak"):
                continue
            if is_firefox:
                if rel == "manifest.json":
                    continue
                arcname = "manifest.json" if rel == "manifest.firefox.json" else rel
            else:
                if rel == "manifest.firefox.json":
                    continue
                arcname = rel
            zf.write(file, arcname)
    print(f"Built {target_path} ({target_path.stat().st_size:,} bytes)")


def main():
    DIST.mkdir(parents=True, exist_ok=True)
    if len(sys.argv) >= 3:
        build_icons(Path(sys.argv[1]))
        build_promos(Path(sys.argv[2]))
    build_zip(DIST / f"agy-browser-bridge-chrome-v{VERSION}.zip", is_firefox=False)
    build_zip(DIST / f"agy-browser-bridge-firefox-v{VERSION}.zip", is_firefox=True)


if __name__ == "__main__":
    main()
