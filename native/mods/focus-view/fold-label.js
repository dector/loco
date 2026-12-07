import { glyphs, unitsPerEm } from './fonts/outlines.js';

// Use outlines rather than SVG <text>: native icon renderers need not load fonts.
// Rotation applies to the whole line, never to individual letters.
export function foldLabelSvg(title) {
  const scale = 11 / unitsPerEm;
  let advance = 0;
  const paths = [];
  for (const char of String(title)) {
    const [width, path] = glyphs[char] ?? glyphs['\ufffd'];
    if (path) paths.push(`<path transform="translate(${advance} 0)" d="${path}"/>`);
    advance += width;
  }
  const length = Math.max(24, Math.ceil(advance * scale));
  return { length, source: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="${length}" viewBox="0 0 18 ${length}"><g fill="black" transform="translate(3 0) rotate(90) scale(${scale} ${-scale})">${paths.join('')}</g></svg>` };
}
