export interface RouterRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type RouterSide = 'left' | 'right' | 'top' | 'bottom';

export interface RouterPoint {
  x: number;
  y: number;
}

export interface VTrack {
  x: number;
  yMin: number;
  yMax: number;
}

export interface HTrack {
  y: number;
  xMin: number;
  xMax: number;
}

export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RouteEdgeInput {
  from: RouterPoint;
  to: RouterPoint;
  fromSide: RouterSide;
  toSide: RouterSide;
  sourceNodeId: string;
  targetNodeId: string;
  obstacles: RouterRect[];
  usedVTracks: VTrack[];
  usedHTracks: HTrack[];
  slotIndex?: number;
  preferOuterSide?: 'top' | 'bottom' | 'left' | 'right' | null;
}

const OBSTACLE_PAD = 18;
const TRACK_GAP = 20;

function sideNormal(side: RouterSide): RouterPoint {
  if (side === 'right') return { x: 1, y: 0 };
  if (side === 'left') return { x: -1, y: 0 };
  if (side === 'bottom') return { x: 0, y: 1 };
  return { x: 0, y: -1 };
}

function simplifyOrthoPoints(pts: RouterPoint[]): RouterPoint[] {
  if (pts.length <= 2) return pts;
  const deduped: RouterPoint[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) >= 1) {
      deduped.push({ x: Math.round(pts[i].x), y: Math.round(pts[i].y) });
    }
  }
  if (deduped.length <= 2) return deduped;
  const out: RouterPoint[] = [deduped[0]];
  for (let i = 1; i < deduped.length - 1; i++) {
    const a = out[out.length - 1];
    const b = deduped[i];
    const c = deduped[i + 1];
    const sameX = Math.abs(a.x - b.x) < 1 && Math.abs(b.x - c.x) < 1;
    const sameY = Math.abs(a.y - b.y) < 1 && Math.abs(b.y - c.y) < 1;
    if (!sameX && !sameY) {
      out.push(b);
    }
  }
  out.push(deduped[deduped.length - 1]);
  return out;
}

function segmentIntersectsRect(a: RouterPoint, b: RouterPoint, rect: RouterRect, pad: number): boolean {
  const rx1 = rect.x - pad;
  const ry1 = rect.y - pad;
  const rx2 = rect.x + rect.w + pad;
  const ry2 = rect.y + rect.h + pad;

  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);

  if (maxX <= rx1 || minX >= rx2 || maxY <= ry1 || minY >= ry2) {
    return false;
  }

  // Strictly orthogonal segment
  if (Math.abs(a.x - b.x) < 1) {
    return a.x > rx1 && a.x < rx2 && maxY > ry1 && minY < ry2;
  }
  if (Math.abs(a.y - b.y) < 1) {
    return a.y > ry1 && a.y < ry2 && maxX > rx1 && minX < rx2;
  }

  // Fallback diagonal sampling
  for (let i = 1; i <= 8; i++) {
    const t = i / 9;
    const px = a.x + (b.x - a.x) * t;
    const py = a.y + (b.y - a.y) * t;
    if (px > rx1 && px < rx2 && py > ry1 && py < ry2) return true;
  }
  return false;
}

function rangesOverlap(a1: number, a2: number, b1: number, b2: number, margin = 4): boolean {
  return Math.max(a1, b1) <= Math.min(a2, b2) + margin;
}

function scoreCandidatePath(
  pts: RouterPoint[],
  obstacles: RouterRect[],
  usedVTracks: VTrack[],
  usedHTracks: HTrack[]
): number {
  let score = 0;
  let totalLen = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    totalLen += Math.hypot(b.x - a.x, b.y - a.y);

    // Check obstacle hits (ignore very first/last stub if slightly touching own source/target halo, handled by excluding source/target obstacles)
    for (const ob of obstacles) {
      if (segmentIntersectsRect(a, b, ob, OBSTACLE_PAD)) {
        score += 100000;
      }
    }

    // Check parallel channel overlap & perpendicular crossings
    if (Math.abs(a.x - b.x) < 1.5) {
      const x = a.x;
      const yMin = Math.min(a.y, b.y);
      const yMax = Math.max(a.y, b.y);
      for (const vt of usedVTracks) {
        if (Math.abs(vt.x - x) < TRACK_GAP && rangesOverlap(yMin, yMax, vt.yMin, vt.yMax, 6)) {
          score += 4500;
        }
      }
      for (const ht of usedHTracks) {
        if (ht.y > yMin + 4 && ht.y < yMax - 4 && x > ht.xMin + 4 && x < ht.xMax - 4) {
          score += 220;
        }
      }
    } else if (Math.abs(a.y - b.y) < 1.5) {
      const y = a.y;
      const xMin = Math.min(a.x, b.x);
      const xMax = Math.max(a.x, b.x);
      for (const ht of usedHTracks) {
        if (Math.abs(ht.y - y) < TRACK_GAP && rangesOverlap(xMin, xMax, ht.xMin, ht.xMax, 6)) {
          score += 4500;
        }
      }
      for (const vt of usedVTracks) {
        if (vt.x > xMin + 4 && vt.x < xMax - 4 && y > vt.yMin + 4 && y < vt.yMax - 4) {
          score += 220;
        }
      }
    } else {
      score += 1500; // non-orthogonal diagonal penalty
    }
  }

  score += pts.length * 18;
  score += totalLen * 0.02;
  return score;
}

export function routeCleanOrthogonalEdge(input: RouteEdgeInput): {
  points: RouterPoint[];
  midX: number;
  midY: number;
} {
  const {
    from,
    to,
    fromSide,
    toSide,
    sourceNodeId,
    targetNodeId,
    obstacles,
    usedVTracks,
    usedHTracks,
    slotIndex = 0,
    preferOuterSide = null,
  } = input;

  const activeObstacles = obstacles.filter(
    (o) => o.id !== sourceNodeId && o.id !== targetNodeId
  );

  let minObsX = Math.min(from.x, to.x);
  let maxObsX = Math.max(from.x, to.x);
  let minObsY = Math.min(from.y, to.y);
  let maxObsY = Math.max(from.y, to.y);
  for (const ob of obstacles) {
    minObsX = Math.min(minObsX, ob.x);
    maxObsX = Math.max(maxObsX, ob.x + ob.w);
    minObsY = Math.min(minObsY, ob.y);
    maxObsY = Math.max(maxObsY, ob.y + ob.h);
  }

  const fn = sideNormal(fromSide);
  const tn = sideNormal(toSide);
  const stubOffset = 32 + (slotIndex % 4) * 16;
  const clearStubOffset = 74 + (slotIndex % 4) * 18;
  const dep = {
    x: Math.round(from.x + fn.x * stubOffset),
    y: Math.round(from.y + fn.y * stubOffset),
  };
  const depClear = {
    x: Math.round(from.x + fn.x * clearStubOffset),
    y: Math.round(from.y + fn.y * clearStubOffset),
  };
  const arr = {
    x: Math.round(to.x + tn.x * stubOffset),
    y: Math.round(to.y + tn.y * stubOffset),
  };

  // Collect rich candidate horizontal/vertical street corridors
  const vChannels = new Set<number>([
    Math.round((dep.x + arr.x) / 2),
    dep.x,
    arr.x,
    Math.round(minObsX - 56 - (slotIndex % 5) * 22),
    Math.round(maxObsX + 56 + (slotIndex % 5) * 22),
  ]);
  const hChannels = new Set<number>([
    Math.round((dep.y + arr.y) / 2),
    dep.y,
    depClear.y,
    arr.y,
    Math.round(minObsY - 56 - (slotIndex % 5) * 22),
    Math.round(maxObsY + 56 + (slotIndex % 5) * 22),
  ]);

  // Add staggered offsets around midpoints & open alleys around every obstacle
  for (const delta of [-88, -66, -44, -22, 22, 44, 66, 88]) {
    vChannels.add(Math.round((dep.x + arr.x) / 2) + delta);
    hChannels.add(Math.round((dep.y + arr.y) / 2) + delta);
  }
  for (const ob of activeObstacles) {
    vChannels.add(Math.round(ob.x - 38));
    vChannels.add(Math.round(ob.x + ob.w + 38));
    hChannels.add(Math.round(ob.y - 38));
    hChannels.add(Math.round(ob.y + ob.h + 38));
  }
  if (preferOuterSide === 'top') {
    hChannels.add(Math.round(minObsY - 64 - (slotIndex % 5) * 24));
  } else if (preferOuterSide === 'bottom') {
    hChannels.add(Math.round(maxObsY + 64 + (slotIndex % 5) * 24));
  }

  const candidates: RouterPoint[][] = [];

  const fromHoriz = fromSide === 'left' || fromSide === 'right';
  const toHoriz = toSide === 'left' || toSide === 'right';
  const depVariants = fromHoriz ? [dep] : [dep, depClear];

  for (const dPt of depVariants) {
    // Pattern A: 2-bend Z-channels via vertical street cx (ideal when horizontal departure)
    if (fromHoriz && toHoriz) {
      for (const cx of vChannels) {
        candidates.push(
          simplifyOrthoPoints([
            from,
            dPt,
            { x: cx, y: dPt.y },
            { x: cx, y: arr.y },
            arr,
            to,
          ])
        );
      }
    }

    // Pattern B: 2-bend Z-channels via horizontal street cy (ideal when vertical departure)
    if (!fromHoriz && !toHoriz) {
      for (const cy of hChannels) {
        candidates.push(
          simplifyOrthoPoints([
            from,
            dPt,
            { x: dPt.x, y: cy },
            { x: arr.x, y: cy },
            arr,
            to,
          ])
        );
      }
    }

    // Pattern C: L-elbow for orthogonal pairs (e.g. horizontal out, vertical in or vice versa)
    if (fromHoriz !== toHoriz) {
      candidates.push(
        simplifyOrthoPoints([from, dPt, { x: arr.x, y: dPt.y }, arr, to])
      );
      candidates.push(
        simplifyOrthoPoints([from, dPt, { x: dPt.x, y: arr.y }, arr, to])
      );
      for (const cy of hChannels) {
        candidates.push(
          simplifyOrthoPoints([
            from,
            dPt,
            { x: dPt.x, y: cy },
            { x: arr.x, y: cy },
            arr,
            to,
          ])
        );
      }
      for (const cx of vChannels) {
        candidates.push(
          simplifyOrthoPoints([
            from,
            dPt,
            { x: cx, y: dPt.y },
            { x: cx, y: arr.y },
            arr,
            to,
          ])
        );
      }
    }

    // Pattern D: Full perimeter bypass (dep -> outer horizontal lane -> outer vertical drop -> arr)
    const topOuterY = Math.round(minObsY - 56 - (slotIndex % 6) * 24);
    const botOuterY = Math.round(maxObsY + 56 + (slotIndex % 6) * 24);
    for (const laneY of [topOuterY, botOuterY, ...Array.from(hChannels).slice(0, 14)]) {
      candidates.push(
        simplifyOrthoPoints([
          from,
          dPt,
          { x: dPt.x, y: laneY },
          { x: arr.x, y: laneY },
          arr,
          to,
        ])
      );
    }

    const leftOuterX = Math.round(minObsX - 56 - (slotIndex % 6) * 24);
    const rightOuterX = Math.round(maxObsX + 56 + (slotIndex % 6) * 24);
    for (const laneX of [leftOuterX, rightOuterX]) {
      candidates.push(
        simplifyOrthoPoints([
          from,
          dPt,
          { x: laneX, y: dPt.y },
          { x: laneX, y: arr.y },
          arr,
          to,
        ])
      );
    }
  }

  let bestPts = candidates[0] || [from, to];
  let bestScore = Infinity;

  for (const cand of candidates) {
    const s = scoreCandidatePath(cand, activeObstacles, usedVTracks, usedHTracks);
    if (s < bestScore) {
      bestScore = s;
      bestPts = cand;
    }
  }

  // Register used segments into track pools so subsequent edges pick parallel tracks
  for (let i = 0; i < bestPts.length - 1; i++) {
    const a = bestPts[i];
    const b = bestPts[i + 1];
    if (Math.abs(a.x - b.x) < 1.5) {
      usedVTracks.push({
        x: a.x,
        yMin: Math.min(a.y, b.y),
        yMax: Math.max(a.y, b.y),
      });
    } else if (Math.abs(a.y - b.y) < 1.5) {
      usedHTracks.push({
        y: a.y,
        xMin: Math.min(a.x, b.x),
        xMax: Math.max(a.x, b.x),
      });
    }
  }

  // Pick cleanest segment midpoint for initial label anchor
  let bestSegIdx = 0;
  let bestSegLen = -1;
  for (let i = 0; i < bestPts.length - 1; i++) {
    const len = Math.hypot(bestPts[i + 1].x - bestPts[i].x, bestPts[i + 1].y - bestPts[i].y);
    if (len > bestSegLen) {
      bestSegLen = len;
      bestSegIdx = i;
    }
  }
  const sa = bestPts[bestSegIdx];
  const sb = bestPts[bestSegIdx + 1] || sa;
  return {
    points: bestPts,
    midX: Math.round((sa.x + sb.x) / 2),
    midY: Math.round((sa.y + sb.y) / 2),
  };
}

export function findClearLabelPosition(
  pts: RouterPoint[],
  labelText: string,
  obstacles: RouterRect[],
  placedLabels: LabelBox[]
): RouterPoint {
  if (pts.length < 2) return pts[0] || { x: 0, y: 0 };
  const labelW = Math.min(180, Math.max(66, labelText.length * 6.5 + 18));
  const labelH = 24;

  // Generate candidate points along segments, preferring longer segments and their center
  const segs: Array<{ a: RouterPoint; b: RouterPoint; len: number }> = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    if (len >= 22) segs.push({ a: pts[i], b: pts[i + 1], len });
  }
  segs.sort((x, y) => y.len - x.len);
  if (segs.length === 0) {
    const mid = Math.floor(pts.length / 2);
    return pts[mid];
  }

  const samples: RouterPoint[] = [];
  for (const s of segs) {
    for (const t of [0.5, 0.35, 0.65, 0.22, 0.78]) {
      samples.push({
        x: Math.round(s.a.x + (s.b.x - s.a.x) * t),
        y: Math.round(s.a.y + (s.b.y - s.a.y) * t),
      });
    }
  }
  // Also add vertical nudges around longest segment center
  const topSeg = segs[0];
  const cx0 = Math.round((topSeg.a.x + topSeg.b.x) / 2);
  const cy0 = Math.round((topSeg.a.y + topSeg.b.y) / 2);
  for (const dy of [-26, 26, -50, 50]) {
    samples.push({ x: cx0, y: cy0 + dy });
  }

  let bestPos = samples[0];
  let bestPenalty = Infinity;

  for (let i = 0; i < samples.length; i++) {
    const c = samples[i];
    const rx1 = c.x - labelW / 2;
    const ry1 = c.y - labelH / 2;
    const rx2 = c.x + labelW / 2;
    const ry2 = c.y + labelH / 2;

    let penalty = i * 0.5;
    for (const ob of obstacles) {
      if (rx1 < ob.x + ob.w + 4 && rx2 > ob.x - 4 && ry1 < ob.y + ob.h + 4 && ry2 > ob.y - 4) {
        penalty += 5000;
      }
    }
    for (const pl of placedLabels) {
      if (rx1 < pl.x + pl.w + 6 && rx2 > pl.x - 6 && ry1 < pl.y + pl.h + 6 && ry2 > pl.y - 6) {
        penalty += 1500;
      }
    }
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestPos = c;
      if (penalty < 10) break;
    }
  }

  placedLabels.push({
    x: bestPos.x - labelW / 2,
    y: bestPos.y - labelH / 2,
    w: labelW,
    h: labelH,
  });

  return bestPos;
}
