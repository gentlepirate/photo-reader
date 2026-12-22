#!/usr/bin/env python3
"""生成拍读的图标：PWA 图标（public/icons/）与安卓图标 / 启动图（android/app/src/main/res/）。仅依赖 Pillow。

用法：
  python3 scripts/make-icons.py            # 同时生成 PWA 与安卓图标
  python3 scripts/make-icons.py --web      # 只生成 PWA 图标
  python3 scripts/make-icons.py --android  # 只生成安卓图标
"""
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "icons"
ANDROID_RES = ROOT / "android" / "app" / "src" / "main" / "res"
S = 1024
GREEN = (24, 76, 63, 255)
GREEN_RGB = (24, 76, 63)
AMBER = (242, 177, 94, 255)


def draw_art(img: Image.Image, size: int = S) -> None:
    """在 img 上合成“书页主体（含阴影、标题、正文行、播放按钮）”，整组旋转 -8°；声波与圆点不旋转。"""
    S = size
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    px0, py0, px1, py1 = int(S * 0.34), int(S * 0.22), int(S * 0.76), int(S * 0.74)
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([px0 + 10, py0 + 26, px1 + 10, py1 + 26], radius=40, fill=(6, 24, 18, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(22))
    layer.alpha_composite(shadow)
    pd = ImageDraw.Draw(layer)
    pd.rounded_rectangle([px0, py0, px1, py1], radius=38, fill=(255, 249, 236, 255), outline=(226, 150, 63, 255), width=4)
    # 标题与正文行
    pd.rounded_rectangle([px0 + 64, py0 + 68, px0 + 64 + 168, py0 + 68 + 36], radius=18, fill=(31, 92, 77, 255))
    for i, w in enumerate([232, 204, 220, 150]):
        y = py0 + 150 + i * 52
        pd.rounded_rectangle([px0 + 64, y, px0 + 64 + w, y + 18], radius=9, fill=(186, 204, 194, 255))
    # 朗读按钮
    pd.rounded_rectangle([px0 + 64, py1 - 92, px0 + 64 + 174, py1 - 40], radius=26, fill=AMBER)
    pd.polygon([(px0 + 128, py1 - 80), (px0 + 128, py1 - 52), (px0 + 158, py1 - 66)], fill=(31, 58, 49, 255))
    layer = layer.rotate(-8, resample=Image.BICUBIC, center=(S // 2, S // 2))
    img.alpha_composite(layer)
    # 左下角声波与右上角圆点（不旋转）
    d = ImageDraw.Draw(img)
    bars = [(0.115, 0.60, 0.51, 0.66), (0.165, 0.55, 0.56, 0.70), (0.215, 0.50, 0.61, 0.74), (0.265, 0.56, 0.655, 0.68)]
    for x0, y0, x1, y1 in bars:
        d.rounded_rectangle([S * x0, S * y0, S * x1, S * y1], radius=16, fill=AMBER)
    d.ellipse([S * 0.76, S * 0.16, S * 0.86, S * 0.26], fill=AMBER)


def make_icon(maskable: bool = False) -> Image.Image:
    S = 1024
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if maskable:
        # 全出血背景，主体留在中心安全区内
        d.rectangle([0, 0, S, S], fill=GREEN)
    else:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=228, fill=GREEN)
    # 柔和光斑
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([S * 0.46, -S * 0.10, S * 1.16, S * 0.62], fill=(58, 124, 106, 170))
    gd.ellipse([-S * 0.18, S * 0.62, S * 0.5, S * 1.25], fill=(16, 47, 39, 190))
    glow = glow.filter(ImageFilter.GaussianBlur(46))
    if maskable:
        img.alpha_composite(glow)
    else:
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=228, fill=255)
        # 光斑向边缘羽化，避免贴到图标边界出现硬边（启动图上尤其明显）
        fade = Image.new("L", (S, S), 0)
        ImageDraw.Draw(fade).rounded_rectangle([96, 96, S - 97, S - 97], radius=150, fill=255)
        fade = fade.filter(ImageFilter.GaussianBlur(56))
        glow.putalpha(ImageChops.multiply(glow.getchannel("A"), fade))
        img.alpha_composite(Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))
    draw_art(img)
    return img


def make_round_icon(icon: Image.Image) -> Image.Image:
    """圆形图标：把圆角方形图标套圆形蒙版。"""
    size = icon.size[0]
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(icon, (0, 0), mask)
    return out


def make_foreground() -> Image.Image:
    """安卓自适应图标前景：透明底 + 居中安全区内的书页、声波与圆点。"""
    S = 1024
    art = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw_art(art)
    scale = 0.64
    small = art.resize((int(S * scale), int(S * scale)), Image.LANCZOS)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.alpha_composite(small, ((S - small.size[0]) // 2, (S - small.size[1]) // 2))
    return out


def make_splash(width: int, height: int, icon: Image.Image) -> Image.Image:
    """启动图：墨绿底 + 居中圆角图标。"""
    canvas = Image.new("RGB", (width, height), GREEN_RGB)
    side = int(min(width, height) * 0.34)
    mark = icon.resize((side, side), Image.LANCZOS)
    canvas.paste(mark, ((width - side) // 2, (height - side) // 2), mark)
    return canvas


def export_web() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, size, maskable in [("icon-512.png", 512, False), ("icon-192.png", 192, False), ("apple-touch-icon.png", 180, False), ("icon-maskable-512.png", 512, True), ("icon-source.png", 1024, False)]:
        icon = make_icon(maskable)
        if size != S:
            icon = icon.resize((size, size), Image.LANCZOS)
        icon.save(OUT / name)
        print("saved", OUT / name, icon.size)


def export_android() -> None:
    if not ANDROID_RES.exists():
        print("skip android icons: missing", ANDROID_RES)
        return
    icon = make_icon(False)
    round_icon = make_round_icon(icon)
    foreground = make_foreground()
    densities = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}
    for density, factor in densities.items():
        folder = ANDROID_RES / ("mipmap-" + density)
        folder.mkdir(parents=True, exist_ok=True)
        launcher_size = int(48 * factor)
        icon.resize((launcher_size, launcher_size), Image.LANCZOS).save(folder / "ic_launcher.png")
        round_icon.resize((launcher_size, launcher_size), Image.LANCZOS).save(folder / "ic_launcher_round.png")
        fg_size = int(108 * factor)
        foreground.resize((fg_size, fg_size), Image.LANCZOS).save(folder / "ic_launcher_foreground.png")
        print("saved", folder)
    # 自适应图标背景色：与图标底色一致
    bg_xml = ANDROID_RES / "values" / "ic_launcher_background.xml"
    bg_xml.write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#184C3F</color>\n</resources>\n',
        encoding="utf-8",
    )
    # 启动图：沿用现有各目录的尺寸
    for splash in sorted(ANDROID_RES.glob("drawable*/splash.png")):
        with Image.open(splash) as old:
            width, height = old.size
        make_splash(width, height, icon).save(splash)
        print("saved", splash, (width, height))


if __name__ == "__main__":
    args = set(sys.argv[1:])
    if not args or "--web" in args:
        export_web()
    if not args or "--android" in args:
        export_android()
