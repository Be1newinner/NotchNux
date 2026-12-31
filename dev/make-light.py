#!/usr/bin/env python3
"""Write src/light.css: the light version of every colour in stylesheet.css.

Run it after changing a colour (dev/reload.sh does). With --check it only says
whether src/light.css is up to date. The colours set from JavaScript have their
light version in src/helpers/theme.js.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
INK = (29, 29, 31)
# On a photo, a record or a coloured button: the same in both themes.
KEEP = ('nook-vinyl', 'nook-cam-view', 'nn-shelf-check', 'nn-call-answer', 'nn-call-decline', 'nook-wp-slit')
PAINT = re.compile(r'(caret-|selected-|selection-background-)?color$|background|box-shadow|-barlevel-.*color$|border(-(top|right|bottom|left))?(-color)?$')
COLOR = re.compile(r'#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)')


def parse(text):
    if text[0] == '#':
        h = text[1:]
        h = ''.join(c * 2 for c in h) if len(h) == 3 else h
        return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)), 1.0
    v = [float(x) for x in re.findall(r'[\d.]+', text)]
    return tuple(int(x) for x in v[:3]), v[3] if len(v) > 3 else 1.0


def fmt(rgb, a):
    return '#%02x%02x%02x' % rgb if a >= 1 else 'rgba(%d, %d, %d, %s)' % (*rgb, format(round(a, 3), 'g'))


def grey(rgb):
    return max(rgb) - min(rgb) <= 40


def tone(rgb):
    """Darken until it has 3.2:1 contrast with white (theme.js does the same)."""
    def lum(c):
        f = [x / 255 / 12.92 if x <= 10 else ((x / 255 + 0.055) / 1.055) ** 2.4 for x in c]
        return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]
    k = 1.0
    while 1.05 / (lum([x * k for x in rgb]) + 0.05) < 3.2:
        k -= 0.02
    return tuple(round(x * k) for x in rgb)


def convert(prop, text, body):
    rgb, a = parse(text)
    fill = 'background' in prop or 'border' in prop or 'barlevel' in prop
    if not grey(rgb):
        return fmt(tone(rgb), a)
    if min(rgb) > 200:                       # white: ink
        if not fill and re.search(r'background-color: *(#(?!fff)|rgba?\((?!255))', body) and \
                not grey(parse(COLOR.search(re.search(r'background-color:([^;]*)', body)[1])[0])[0]):
            return text                      # white on a coloured button
        if a >= 1:
            return fmt(INK, 1)
        return fmt((0, 0, 0), a * 0.8 if fill else a + (1 - a) * 0.15)
    if 'background-color' in prop and a > 0.5 and rgb != (0, 0, 0):
        return fmt((255, 255, 255), a)       # dark sheet: light sheet
    if prop == 'color' and re.search(r'background-color: *#ffffff', body):
        return '#ffffff'                     # dark on white: white on ink
    return text


def build():
    css = re.sub(r'/\*.*?\*/', '', (ROOT / 'stylesheet.css').read_text(), flags=re.S)
    out = ['/* Made from stylesheet.css by dev/make-light.py. Do not edit. */']
    for sel, body in re.findall(r'([^{}]+)\{([^{}]*)\}', css):
        sels = [' '.join(s.split()) for s in sel.split(',')]
        keep = any(k in s for k in KEEP for s in sels)
        decls = []
        for d in body.split(';'):
            prop, _, value = (' '.join(d.split())).partition(': ')
            if not PAINT.match(prop):
                continue
            # Unchanged ones too: a light rule would win over a dark one meant
            # to override it, such as a :hover.
            if not keep and prop != 'box-shadow':
                value = COLOR.sub(lambda m: convert(prop, m[0], body), value)
            decls.append(f'    {prop}: {value};')
        if decls:
            # The id makes each rule win over the one it replaces.
            out.append(',\n'.join(f'#uiGroup {s}' for s in sels) + ' {\n' + '\n'.join(decls) + '\n}')
    return '\n'.join(out) + '\n'


target = ROOT / 'src' / 'light.css'
if '--check' in sys.argv:
    ok = target.exists() and target.read_text() == build()
    print('light.css is up to date' if ok else 'light.css is out of date: run dev/make-light.py')
    sys.exit(not ok)
target.write_text(build())
