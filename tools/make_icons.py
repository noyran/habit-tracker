"""Генерирует иконки сайта (PWA) и iOS-приложения из одного рисунка.

Запуск из корня проекта:  python tools/make_icons.py
Нужен Pillow:  pip install pillow
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
TOP = (74, 157, 114)      # #4a9d72
BOTTOM = (36, 104, 68)    # #246844
SIZE = 1024


def gradient(size):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        t = y / (size - 1)
        c = tuple(round(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3))
        for x in range(size):
            px[x, y] = c
    return img


def draw_check(img, scale=1.0):
    """Белая галочка с круглыми концами; scale < 1 уменьшает её (для maskable-иконки)."""
    s = img.size[0]
    d = ImageDraw.Draw(img)
    cx, cy = s / 2, s / 2
    pts = [(-0.24, 0.0), (-0.07, 0.17), (0.25, -0.17)]
    pts = [(cx + x * s * scale, cy + y * s * scale + s * 0.02 * scale) for x, y in pts]
    w = round(s * 0.085 * scale)
    d.line(pts, fill="white", width=w, joint="curve")
    r = w / 2
    for x, y in (pts[0], pts[-1]):
        d.ellipse((x - r, y - r, x + r, y + r), fill="white")


def rounded(img, radius_ratio=0.225):
    s = img.size[0]
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, s - 1, s - 1), radius=round(s * radius_ratio), fill=255)
    out = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def main():
    web = ROOT / "web" / "icons"
    web.mkdir(parents=True, exist_ok=True)

    full = gradient(SIZE)          # квадрат без прозрачности (iOS сам скругляет углы)
    draw_check(full)

    maskable = gradient(SIZE)      # галочка в безопасной зоне 80%
    draw_check(maskable, scale=0.78)

    any_icon = rounded(full.copy())

    any_icon.resize((192, 192), Image.LANCZOS).save(web / "icon-192.png")
    any_icon.resize((512, 512), Image.LANCZOS).save(web / "icon-512.png")
    maskable.resize((512, 512), Image.LANCZOS).save(web / "icon-maskable-512.png")
    full.resize((180, 180), Image.LANCZOS).save(web / "apple-touch-icon.png")
    # favicon.ico в корне сайта: браузеры запрашивают его сами, даже если есть SVG-иконка
    any_icon.save(ROOT / "web" / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])

    ios = ROOT / "ios" / "HabitTracker" / "App" / "Assets.xcassets" / "AppIcon.appiconset"
    ios.mkdir(parents=True, exist_ok=True)
    full.save(ios / "icon-1024.png")
    print("Иконки созданы:", web, ios)


if __name__ == "__main__":
    main()
