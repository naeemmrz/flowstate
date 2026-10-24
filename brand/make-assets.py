"""Derive every shipped icon from brand/logo.png (the artwork tile, square, transparent corners).

Writes: packages/ui/src/assets/logo-{128,384}.png, logo-mark-128.png (square crop of the
illustration without the wordmark, rounded corners), apps/web/public/favicon-{32,64}.png and
apple-touch-icon.png, and apps/desktop/src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png,
icon.ico, icon.icns.

Usage: python brand/make-assets.py
"""

from PIL import Image, ImageDraw

SRC = "brand/logo.png"
UI = "packages/ui/src/assets"
WEB = "apps/web/public"
TAURI = "apps/desktop/src-tauri/icons"


def rounded(im, radius_frac=0.22):
    w, h = im.size
    mask = Image.new("L", (w * 4, h * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, w * 4 - 1, h * 4 - 1), radius=int(min(w, h) * 4 * radius_frac), fill=255
    )
    mask = mask.resize((w, h), Image.LANCZOS)
    out = im.copy()
    out.putalpha(Image.fromarray(__import__("numpy").minimum(
        __import__("numpy").asarray(out.getchannel("A")), __import__("numpy").asarray(mask)
    )))
    return out


def fit(im, size):
    return im.resize((size, size), Image.LANCZOS)


def main():
    logo = Image.open(SRC).convert("RGBA")
    assert logo.size[0] == logo.size[1], logo.size
    S = logo.size[0]

    # Full logo (with wordmark) for About / onboarding.
    fit(logo, 384).save(f"{UI}/logo-384.png", optimize=True)
    fit(logo, 128).save(f"{UI}/logo-128.png", optimize=True)

    # Mark: square crop around the stream and skyline, wordmark excluded.
    # Mark: the centre scene (stream, beam, gated plot), skyline edge included, wordmark excluded.
    mark = logo.crop((int(S * 0.162), int(S * 0.125), int(S * 0.775), int(S * 0.738)))
    mark = mark.resize((mark.size[0], mark.size[0]), Image.LANCZOS)
    mark = rounded(mark)
    fit(mark, 128).save(f"{UI}/logo-mark-128.png", optimize=True)
    fit(mark, 32).save(f"{WEB}/favicon-32.png", optimize=True)
    fit(mark, 64).save(f"{WEB}/favicon-64.png", optimize=True)
    fit(mark, 180).save(f"{WEB}/apple-touch-icon.png", optimize=True)

    # Desktop icons: the full logo already carries its own rounded tile.
    fit(logo, 512).save(f"{TAURI}/icon.png", optimize=True)
    fit(logo, 256).save(f"{TAURI}/128x128@2x.png", optimize=True)
    fit(logo, 128).save(f"{TAURI}/128x128.png", optimize=True)
    fit(logo, 32).save(f"{TAURI}/32x32.png", optimize=True)
    fit(logo, 256).save(
        f"{TAURI}/icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    )
    fit(logo, 1024).save(f"{TAURI}/icon.icns")
    print("assets written")


if __name__ == "__main__":
    main()
