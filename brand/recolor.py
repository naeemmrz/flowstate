"""Recolour brand/logo.png so its backdrop matches the Graphite theme.

Keeps luminance structure (skyline, glows, lasers, scatter, wordmark) and
replaces the navy/teal chroma of the dark backdrop with a Graphite-family
tint. Bright, saturated foreground elements are left alone; the blend is
weighted smoothly by lightness so glows fade into the new backdrop.

Usage: python brand/recolor.py <variant> <out.png>
  neutral  : backdrop -> pure Graphite greys (#15181c .. #1c2026 family)
  tinted   : backdrop keeps 30 % of its chroma, hue rotated to the accent (#4cc3dc)
  deep     : like tinted, but the darkest regions pushed to the plot background (#0b0d10)
"""

import sys

import numpy as np
from PIL import Image


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def rgb_to_oklab(rgb):
    r, g, b = srgb_to_linear(rgb[..., 0]), srgb_to_linear(rgb[..., 1]), srgb_to_linear(rgb[..., 2])
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l, m, s = np.cbrt(l), np.cbrt(m), np.cbrt(s)
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    b2 = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return np.stack([L, a, b2], -1)


def oklab_to_rgb(lab):
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    bb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    return np.stack([linear_to_srgb(r), linear_to_srgb(g), linear_to_srgb(bb)], -1)


def hex_lab(h):
    rgb = np.array([int(h[i : i + 2], 16) / 255 for i in (1, 3, 5)])
    return rgb_to_oklab(rgb[None, None, :])[0, 0]


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def main():
    variant, out = sys.argv[1], sys.argv[2]
    im = Image.open("brand/logo.png").convert("RGBA")
    arr = np.asarray(im).astype(np.float64) / 255
    rgb, alpha = arr[..., :3], arr[..., 3:]
    lab = rgb_to_oklab(rgb)
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    chroma = np.hypot(a, b)

    # Backdrop weight: dark pixels are backdrop; bright glows / text are foreground.
    # Saturated-but-dark pixels (navy sky, teal haze) still count as backdrop.
    w_dark = 1 - smoothstep(0.42, 0.62, L)
    # Strongly chromatic mid-tone pixels (cells, scatter, laser) are foreground even if dim.
    w_fg_chroma = smoothstep(0.09, 0.16, chroma) * smoothstep(0.30, 0.45, L)
    w = np.clip(w_dark * (1 - w_fg_chroma), 0, 1)

    graphite_bg = hex_lab("#15181c")
    graphite_elev = hex_lab("#1c2026")
    plot_bg = hex_lab("#0b0d10")
    accent = hex_lab("#4cc3dc")
    acc_hue = np.arctan2(accent[2], accent[1])
    # Graphite tint direction (very faint cool bias of the theme greys).
    tint_a, tint_b = graphite_elev[1], graphite_elev[2]

    if variant == "neutral":
        new_a = tint_a + 0 * a
        new_b = tint_b + 0 * b
        new_L = L
    elif variant in ("tinted", "deep"):
        keep = 0.30
        c2 = chroma * keep
        new_a = tint_a + c2 * np.cos(acc_hue)
        new_b = tint_b + c2 * np.sin(acc_hue)
        new_L = L
        if variant == "deep":
            # Push the darkest 20 % of lightness toward the plot background.
            dark = 1 - smoothstep(0.15, 0.30, L)
            new_L = L - dark * (L - plot_bg[0]) * 0.6
    else:
        raise SystemExit("variant must be neutral | tinted | deep")

    # Anchor: the darkest backdrop should land on Graphite bg lightness, not below.
    new_L = np.where(w > 0.5, np.maximum(new_L, graphite_bg[0] * 0.92), new_L)

    out_lab = np.stack(
        [L * (1 - w) + new_L * w, a * (1 - w) + new_a * w, b * (1 - w) + new_b * w], -1
    )
    out_rgb = oklab_to_rgb(out_lab)

    # Wordmark "Flow": shift its cyan to the exact accent (#4cc3dc) in the bottom band.
    h = arr.shape[0]
    band = np.zeros(L.shape, bool)
    band[int(h * 0.66) :, :] = True
    hue = np.arctan2(b, a)
    cyan = band & (chroma > 0.08) & (L > 0.55) & (np.abs(np.angle(np.exp(1j * (hue - acc_hue)))) < 0.5)
    # Rotate hue to the accent and pull chroma 15 % toward it; keep lightness so
    # anti-aliased edges and the glow stay smooth.
    text_lab = rgb_to_oklab(out_rgb)
    tl = text_lab[cyan]
    c = np.hypot(tl[:, 1], tl[:, 2])
    acc_c = np.hypot(accent[1], accent[2])
    c = c * 0.85 + acc_c * 0.15
    tl[:, 1] = c * np.cos(acc_hue)
    tl[:, 2] = c * np.sin(acc_hue)
    text_lab[cyan] = tl
    out_rgb = oklab_to_rgb(text_lab)

    result = np.concatenate([out_rgb, alpha], -1)
    Image.fromarray((np.clip(result, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(out)
    print(out, "backdrop weight mean", round(float(w.mean()), 3))


if __name__ == "__main__":
    main()
