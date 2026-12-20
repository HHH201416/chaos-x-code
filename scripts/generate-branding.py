#!/usr/bin/env python3
"""Generate all Chaos X Code brand raster assets from code (no default icons).

Outputs (relative to repo root):
  branding/icon-1024.png, icon-512.png, icon-256.png, icon.ico
  branding/installer-sidebar.bmp (164x314, 24-bit)
  branding/installer-header.bmp  (150x57, 24-bit)
  branding/background.png        (1280x800)
  apps/desktop/src-tauri/icons/* (32x32, 128x128, 128x128@2x, icon.ico)
  website/favicon.ico, website/assets/logo.png, website/assets/logo.svg
  apps/desktop/public/logo.svg
Run:  python scripts/generate-branding.py
"""
import math
import os
import shutil

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient_image(size, stops, angle=45.0):
    """Linear multi-stop gradient rendered at low res and resized for smoothness."""
    w = h = 256
    small = Image.new("RGB", (w, h))
    px = small.load()
    rad = math.radians(angle)
    dx, dy = math.cos(rad), math.sin(rad)
    denom = abs(dx) * w + abs(dy) * h
    n = len(stops) - 1
    for y in range(h):
        for x in range(w):
            t = (x * dx + y * dy + (abs(dy) * h if dy < 0 else 0)) / denom
            t = min(1.0, max(0.0, t))
            seg = min(n - 1, int(t * n))
            local = t * n - seg
            px[x, y] = lerp(stops[seg], stops[seg + 1], local)
    return small.resize(size, Image.LANCZOS)


def draw_logo(size=1024):
    s = size
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    grad = gradient_image((s, s), [(96, 165, 250), (59, 130, 246), (124, 58, 237)], angle=45)
    mask = Image.new("L", (s, s), 0)
    md = ImageDraw.Draw(mask)
    r = int(s * 0.265)
    md.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=255)
    img.paste(grad, (0, 0), mask)

    d = ImageDraw.Draw(img, "RGBA")
    # inner highlight border
    bw = max(2, int(s * 0.012))
    d.rounded_rectangle([bw, bw, s - 1 - bw, s - 1 - bw], radius=r - bw, outline=(255, 255, 255, 64), width=bw)

    # soft top-left sheen
    sheen = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheen)
    sd.ellipse([-s * 0.25, -s * 0.5, s * 0.75, s * 0.35], fill=(255, 255, 255, 26))
    sheen = sheen.filter(ImageFilter.GaussianBlur(s * 0.06))
    img.alpha_composite(Image.composite(sheen, Image.new("RGBA", (s, s), (0, 0, 0, 0)), mask))

    d = ImageDraw.Draw(img, "RGBA")
    cx = cy = s / 2
    rad = s * 0.255
    lw = int(s * 0.086)
    bbox = [cx - rad, cy - rad, cx + rad, cy + rad]
    start, end = 40, 320
    d.arc(bbox, start=start, end=end, fill=(240, 249, 255, 255), width=lw)
    # round arc caps
    for ang in (start, end):
        a = math.radians(ang)
        pxx = cx + rad * math.cos(a)
        pyy = cy + rad * math.sin(a)
        cr = lw / 2
        d.ellipse([pxx - cr, pyy - cr, pxx + cr, pyy + cr], fill=(240, 249, 255, 255))

    # X mark in the middle
    half = s * 0.045
    xw = int(s * 0.038)
    for (x1, y1, x2, y2) in [
        (cx - half, cy - half, cx + half, cy + half),
        (cx + half, cy - half, cx - half, cy + half),
    ]:
        d.line([x1, y1, x2, y2], fill=(255, 255, 255, 210), width=xw)
        for (qx, qy) in ((x1, y1), (x2, y2)):
            d.ellipse([qx - xw / 2, qy - xw / 2, qx + xw / 2, qy + xw / 2], fill=(255, 255, 255, 210))

    # orbit dot (bottom-right) and small satellite dot (top-left)
    dr = s * 0.052
    dx, dy = cx + rad * 0.94, cy + rad * 0.78
    d.ellipse([dx - dr, dy - dr, dx + dr, dy + dr], fill=(240, 249, 255, 255))
    sr = s * 0.03
    sx, sy = cx - rad * 0.86, cy - rad * 0.82
    d.ellipse([sx - sr, sy - sr, sx + sr, sy + sr], fill=(224, 242, 254, 200))
    return img


def load_font(size, bold=False, cjk=False):
    candidates = []
    if cjk:
        candidates += [
            "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
            "C:/Windows/Fonts/msyh.ttc",
            "C:/Windows/Fonts/simhei.ttf",
        ]
    candidates += [
        "C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    return ImageFont.load_default()


def sidebar_image():
    w, h = 164, 314
    img = gradient_image((w, h), [(17, 26, 44), (11, 17, 28), (9, 13, 21)], angle=75)
    # blue glow at top
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([10, -70, 154, 72], fill=(59, 130, 246, 95))
    glow = glow.filter(ImageFilter.GaussianBlur(26))
    img = Image.alpha_composite(img.convert("RGBA"), glow)
    d = ImageDraw.Draw(img, "RGBA")
    # subtle grid dots
    for gy in range(0, h, 14):
        for gx in range(0, w, 14):
            d.point((gx, gy), fill=(255, 255, 255, 16))

    logo = draw_logo(256).resize((76, 76), Image.LANCZOS)
    img.alpha_composite(logo, ((w - 76) // 2, 34))

    def center_text(y, text, font, fill, spacing=0):
        bb = d.textbbox((0, 0), text, font=font)
        tw = bb[2] - bb[0]
        d.text(((w - tw) / 2, y), text, font=font, fill=fill)

    center_text(122, "Chaos X Code", load_font(17, bold=True), (243, 244, 246, 255))
    center_text(147, "桌面 AI 编程工作台", load_font(10, cjk=True), (148, 163, 184, 255))
    chip_font = load_font(9, bold=True)
    bb = d.textbbox((0, 0), "v0.1.1  ·  WINDOWS x64", font=chip_font)
    tw = bb[2] - bb[0]
    cx = (w - tw) / 2
    d.rounded_rectangle([cx - 9, 166, cx + tw + 9, 182], radius=8, fill=(59, 130, 246, 38), outline=(96, 165, 250, 90), width=1)
    d.text((cx, 169), "v0.1.1  ·  WINDOWS x64", font=chip_font, fill=(147, 197, 253, 255))

    d.line([28, 197, w - 28, 197], fill=(255, 255, 255, 22), width=1)
    feats = [
        ("本地 Agent · 工具调用需审批", 206),
        ("Monaco Diff 审查 · 一键回滚", 223),
        ("Rust 后端代理 · 密钥加密", 240),
    ]
    ff = load_font(9, cjk=True)
    for text, y in feats:
        d.ellipse([22, y + 4, 27, y + 9], fill=(96, 165, 250, 255))
        d.text((33, y), text, font=ff, fill=(203, 213, 225, 255))

    foot = load_font(8)
    center_text(288, "com.chaosxcode.app", foot, (100, 116, 139, 255))
    return img.convert("RGB")


def header_image():
    w, h = 150, 57
    img = gradient_image((w, h), [(17, 25, 40), (11, 16, 27)], angle=90).convert("RGBA")
    d = ImageDraw.Draw(img, "RGBA")
    logo = draw_logo(128).resize((30, 30), Image.LANCZOS)
    img.alpha_composite(logo, (10, 13))
    d.text((46, 11), "Chaos X Code", font=load_font(11, bold=True), fill=(243, 244, 246, 255))
    d.text((46, 26), "Setup  ·  v0.1.1", font=load_font(8), fill=(148, 163, 184, 255))
    d.text((46, 37), "com.chaosxcode.app", font=load_font(7), fill=(100, 116, 139, 255))
    return img.convert("RGB")


def background_image():
    w, h = 1280, 800
    img = gradient_image((w, h), [(10, 14, 24), (11, 24, 44), (16, 16, 36)], angle=35).convert("RGBA")
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-180, -260, 520, 340], fill=(59, 130, 246, 105))
    gd.ellipse([880, 480, 1500, 1040], fill=(124, 58, 237, 80))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    img = Image.alpha_composite(img, glow)
    d = ImageDraw.Draw(img, "RGBA")
    for y in range(0, h, 26):
        for x in range(0, w, 26):
            d.point((x, y), fill=(255, 255, 255, 18))
    logo = draw_logo(512).resize((360, 360), Image.LANCZOS)
    img.alpha_composite(logo, (w - 520, 220))
    d = ImageDraw.Draw(img, "RGBA")
    d.text((84, 560), "Chaos X Code", font=load_font(58, bold=True), fill=(243, 244, 246, 255))
    d.text((88, 640), "Windows desktop AI coding workbench · local coding agent", font=load_font(20), fill=(148, 163, 184, 255))
    return img.convert("RGB")


def main():
    brand = os.path.join(ROOT, "branding")
    icons_dir = os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons")
    web = os.path.join(ROOT, "website")
    web_assets = os.path.join(web, "assets")
    pub = os.path.join(ROOT, "apps", "desktop", "public")
    for p in (brand, icons_dir, web_assets, pub):
        os.makedirs(p, exist_ok=True)

    logo = draw_logo(1024)
    logo.save(os.path.join(brand, "icon-1024.png"))
    logo.resize((512, 512), Image.LANCZOS).save(os.path.join(brand, "icon-512.png"))
    logo.resize((256, 256), Image.LANCZOS).save(os.path.join(brand, "icon-256.png"))

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    logo.save(os.path.join(brand, "icon.ico"), format="ICO", sizes=ico_sizes)
    logo.save(os.path.join(icons_dir, "icon.ico"), format="ICO", sizes=ico_sizes)
    shutil.copyfile(os.path.join(brand, "icon.ico"), os.path.join(web, "favicon.ico"))

    logo.resize((32, 32), Image.LANCZOS).save(os.path.join(icons_dir, "32x32.png"))
    logo.resize((128, 128), Image.LANCZOS).save(os.path.join(icons_dir, "128x128.png"))
    logo.resize((256, 256), Image.LANCZOS).save(os.path.join(icons_dir, "128x128@2x.png"))
    logo.resize((512, 512), Image.LANCZOS).save(os.path.join(icons_dir, "icon.png"))
    logo.resize((30, 30), Image.LANCZOS).save(os.path.join(icons_dir, "Square30x30Logo.png"))
    logo.resize((44, 44), Image.LANCZOS).save(os.path.join(icons_dir, "Square44x44Logo.png"))
    logo.resize((71, 71), Image.LANCZOS).save(os.path.join(icons_dir, "Square71x71Logo.png"))
    logo.resize((89, 89), Image.LANCZOS).save(os.path.join(icons_dir, "Square89x89Logo.png"))
    logo.resize((107, 107), Image.LANCZOS).save(os.path.join(icons_dir, "Square107x107Logo.png"))
    logo.resize((142, 142), Image.LANCZOS).save(os.path.join(icons_dir, "Square142x142Logo.png"))
    logo.resize((150, 150), Image.LANCZOS).save(os.path.join(icons_dir, "Square150x150Logo.png"))
    logo.resize((310, 310), Image.LANCZOS).save(os.path.join(icons_dir, "StoreLogo.png"))

    sidebar_image().save(os.path.join(brand, "installer-sidebar.bmp"), format="BMP")
    header_image().save(os.path.join(brand, "installer-header.bmp"), format="BMP")
    background_image().save(os.path.join(brand, "background.png"))

    logo.resize((256, 256), Image.LANCZOS).save(os.path.join(web_assets, "logo.png"))
    logo.save(os.path.join(web_assets, "icon-1024.png"))
    logo.resize((256, 256), Image.LANCZOS).save(os.path.join(pub, "logo.png"))
    svg = os.path.join(brand, "logo.svg")
    if os.path.exists(svg):
        shutil.copyfile(svg, os.path.join(web_assets, "logo.svg"))
        shutil.copyfile(svg, os.path.join(pub, "logo.svg"))
    print("Brand assets generated.")


if __name__ == "__main__":
    main()
