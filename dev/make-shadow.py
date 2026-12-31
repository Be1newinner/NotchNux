#!/usr/bin/env python3
"""Draw src/shadow.png, the soft shadow under the notch (needs Pillow).

It is cut in nine by .nn-shadow in stylesheet.css and stretched to the notch's
size, so nothing is blurred while the notch moves. SHADOW_MARGIN and SHADOW_SLICE
in src/helpers/island.js have to match MARGIN and SLICE here.
"""
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter

MARGIN = 30     # room for the blur around the notch
SLICE = 72      # size of a corner piece
RADIUS = 24     # between the closed notch's corners and the open one's
SIZE = 2 * SLICE + 1


def layer(drop, blur, strength):
    mask = Image.new('L', (SIZE, SIZE))
    ImageDraw.Draw(mask).rounded_rectangle(
        (MARGIN, MARGIN + drop, SIZE - MARGIN - 1, SIZE - MARGIN - 1 + drop), RADIUS, fill=round(255 * strength))
    return mask.filter(ImageFilter.GaussianBlur(blur))


# A wide one that lifts the notch and a tight one along its edge.
alpha = ImageChops.screen(layer(7, 8, 0.42), layer(2, 3, 0.28))
image = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
image.putalpha(alpha)
image.save(Path(__file__).resolve().parent.parent / 'src' / 'shadow.png', optimize=True)
