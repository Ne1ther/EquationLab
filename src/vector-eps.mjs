const num = value => {
  const rounded = Math.abs(value) < 1e-9 ? 0 : value;
  return Number(rounded.toFixed(4)).toString();
};

function parseHexRgb(color) {
  if (typeof color !== 'string') throw Error('Invalid EPS color');
  if (color === 'white') return [1, 1, 1];
  if (color === 'black') return [0, 0, 0];
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw Error(`Invalid EPS color: ${color}`);
  const rgb = parseInt(color.slice(1), 16);
  return [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255];
}

function rgbCommand(color) {
  const [r, g, b] = parseHexRgb(color);
  return `${num(r)} ${num(g)} ${num(b)} setrgbcolor`;
}

const lineCapCode = cap => (cap === 'round' ? 1 : cap === 'square' ? 2 : 0);
const lineJoinCode = join => (join === 'round' ? 1 : join === 'bevel' ? 2 : 0);

function matrixArray(m) {
  return `[${m.map(num).join(' ')}]`;
}

/**
 * Serialize normalized Equation Lab vector outlines into a standalone
 * PostScript Level 2 EPSF-3.0 document with zero external font dependencies.
 */
export function renderVectorEps({ vector, viewBox, width, height }, { background = 'transparent' } = {}) {
  if (!Array.isArray(vector) || !vector.length || vector.length > 50000) {
    throw Error('Invalid EPS vector outline count');
  }
  if (!Array.isArray(viewBox) || viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
    throw Error('Invalid EPS viewBox');
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 10000 || height > 10000) {
    throw Error('Invalid EPS dimensions');
  }
  if (background !== 'transparent' && background !== 'white' && !/^#[0-9a-fA-F]{6}$/.test(background)) {
    throw Error('Invalid EPS background');
  }

  const sx = width / viewBox[2];
  const sy = -height / viewBox[3];
  const tx = -viewBox[0] * sx;
  const ty = height - viewBox[1] * sy;
  const viewMatrix = [sx, 0, 0, sy, tx, ty];
  const viewMatrixText = matrixArray(viewMatrix);

  const lines = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    '%%Creator: Equation Lab',
    '%%Title: Equation',
    `%%BoundingBox: 0 0 ${Math.ceil(width)} ${Math.ceil(height)}`,
    `%%HiResBoundingBox: 0 0 ${num(width)} ${num(height)}`,
    '%%LanguageLevel: 2',
    '%%DocumentData: Clean7Bit',
    '%%Pages: 1',
    '%%EndComments',
    '%%BeginProlog',
    '%%EndProlog',
    '%%Page: 1 1',
    'gsave',
  ];

  if (background !== 'transparent') {
    lines.push(rgbCommand(background));
    lines.push(`0 0 ${num(width)} ${num(height)} rectfill`);
  }

  for (const outline of vector) {
    const m = outline.matrix;
    if (!Array.isArray(m) || m.length !== 6 || !m.every(Number.isFinite)) {
      throw Error('Invalid EPS transform matrix');
    }
    const hasFill = outline.fill && outline.fill !== 'none';
    const hasStroke = outline.stroke && outline.stroke !== 'none' && Number.isFinite(outline.strokeWidth) && outline.strokeWidth > 0;
    if (!hasFill && !hasStroke) continue;

    lines.push('gsave');

    if (Array.isArray(outline.clips) && outline.clips.length) {
      if (outline.clips.length > 64) throw Error('Too many EPS clips');
      for (const clip of outline.clips) {
        const c = clip.matrix;
        const r = clip.rect;
        if (!Array.isArray(c) || c.length !== 6 || !Array.isArray(r) || r.length !== 4 || ![...c, ...r].every(Number.isFinite) || r[2] <= 0 || r[3] <= 0) {
          throw Error('Invalid EPS clip geometry');
        }
        // Preserve the clip in device space while restoring the pre-clip CTM.
        lines.push(`matrix currentmatrix ${viewMatrixText} concat ${matrixArray(c)} concat ${num(r[0])} ${num(r[1])} ${num(r[2])} ${num(r[3])} rectclip setmatrix`);
      }
    }

    lines.push(`${viewMatrixText} concat`);
    lines.push(`${matrixArray(m)} concat`);
    lines.push('newpath');

    let cx = 0;
    let cy = 0;
    let sx0 = 0;
    let sy0 = 0;
    for (const command of outline.commands) {
      const p = command.values;
      if (!Array.isArray(p) || !p.every(Number.isFinite)) throw Error('Invalid EPS path coordinates');
      switch (command.op) {
        case 'M':
          if (p.length !== 2) throw Error('Invalid EPS moveto');
          cx = sx0 = p[0];
          cy = sy0 = p[1];
          lines.push(`${num(cx)} ${num(cy)} moveto`);
          break;
        case 'L':
          if (p.length !== 2) throw Error('Invalid EPS lineto');
          cx = p[0];
          cy = p[1];
          lines.push(`${num(cx)} ${num(cy)} lineto`);
          break;
        case 'Q': {
          if (p.length !== 4) throw Error('Invalid EPS quad curve');
          // Exact degree elevation from quadratic (P0, Q1, P2) to PostScript cubic.
          const [qx, qy, x2, y2] = p;
          const c1x = cx + (2 / 3) * (qx - cx);
          const c1y = cy + (2 / 3) * (qy - cy);
          const c2x = x2 + (2 / 3) * (qx - x2);
          const c2y = y2 + (2 / 3) * (qy - y2);
          cx = x2;
          cy = y2;
          lines.push(`${num(c1x)} ${num(c1y)} ${num(c2x)} ${num(c2y)} ${num(x2)} ${num(y2)} curveto`);
          break;
        }
        case 'C':
          if (p.length !== 6) throw Error('Invalid EPS cubic curve');
          cx = p[4];
          cy = p[5];
          lines.push(`${num(p[0])} ${num(p[1])} ${num(p[2])} ${num(p[3])} ${num(p[4])} ${num(p[5])} curveto`);
          break;
        case 'Z':
          if (p.length !== 0) throw Error('Invalid EPS closepath');
          cx = sx0;
          cy = sy0;
          lines.push('closepath');
          break;
        default:
          throw Error(`Unsupported EPS path command: ${command.op}`);
      }
    }

    if (hasFill && hasStroke) {
      lines.push(rgbCommand(outline.fill));
      lines.push('gsave fill grestore');
      lines.push(rgbCommand(outline.stroke));
      lines.push(`${num(outline.strokeWidth)} setlinewidth`);
      lines.push(`${lineCapCode(outline.lineCap)} setlinecap`);
      lines.push(`${lineJoinCode(outline.lineJoin)} setlinejoin`);
      lines.push('stroke');
    } else if (hasFill) {
      lines.push(rgbCommand(outline.fill));
      lines.push('fill');
    } else {
      lines.push(rgbCommand(outline.stroke));
      lines.push(`${num(outline.strokeWidth)} setlinewidth`);
      lines.push(`${lineCapCode(outline.lineCap)} setlinecap`);
      lines.push(`${lineJoinCode(outline.lineJoin)} setlinejoin`);
      lines.push('stroke');
    }

    lines.push('grestore');
  }

  lines.push('grestore');
  lines.push('%%Trailer');
  lines.push('%%EOF');
  return lines.join('\n') + '\n';
}
