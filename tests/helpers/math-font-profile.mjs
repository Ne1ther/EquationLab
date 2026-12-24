import {execFileSync} from 'node:child_process';
import {fontMetricsBinary} from '../../src/native-text-fonts.mjs';

// Probe the same helper as the renderer, independently of the formula being
// tested. A file in UserFonts does not establish that its cmap is usable.
const {mathFonts} = JSON.parse(execFileSync(await fontMetricsBinary(), {
  input: JSON.stringify({faces: [], probeMathFonts: true}),
}));
export const windowsSymbol = mathFonts.includes('Symbol');
export const euclidOne = mathFonts.includes('Euclid Math One');
export const euclidTwo = mathFonts.includes('Euclid Math Two');
export const euclid = euclidOne && euclidTwo;
export const mtExtra = mathFonts.includes('MT Extra');
