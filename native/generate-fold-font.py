#!/usr/bin/env python3
"""Regenerate the bundled DejaVu Sans SVG outlines (requires fonttools).

Usage: python3 native/generate-fold-font.py /path/to/DejaVuSans.ttf
The font's license is bundled alongside the generated module.
"""
import json
from pathlib import Path
import sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen

font = TTFont(sys.argv[1])
glyph_set = font.getGlyphSet()
glyphs = {}
for codepoint, name in font.getBestCmap().items():
    pen = SVGPathPen(glyph_set)
    glyph_set[name].draw(pen)
    glyphs[chr(codepoint)] = [glyph_set[name].width, pen.getCommands()]
output = Path(__file__).parent / 'mods/focus-view/fonts/outlines.js'
output.write_text('// DejaVu Sans outlines, generated with fontTools. See LICENSE.\n'
                  f'export const unitsPerEm = {font["head"].unitsPerEm};\n'
                  'export const glyphs = ' + json.dumps(glyphs, ensure_ascii=True, separators=(',', ':')) + ';\n')
