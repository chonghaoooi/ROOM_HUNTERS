import type { DetectedObject, NormalizedBounds } from './types.js';

export const MIN_OBJECT_CONFIDENCE = 0.45;
export const MIN_BOX_SIDE = 0.012;
export const MAX_BOX_AREA = 0.65;

export function isValidBounds(b: NormalizedBounds | undefined | null): b is NormalizedBounds {
  if (!b) return false;
  const { xMin, yMin, xMax, yMax } = b;
  if (
    !Number.isFinite(xMin) ||
    !Number.isFinite(yMin) ||
    !Number.isFinite(xMax) ||
    !Number.isFinite(yMax)
  ) {
    return false;
  }
  if (xMin < 0 || yMin < 0 || xMax > 1 || yMax > 1) return false;
  const w = xMax - xMin;
  const h = yMax - yMin;
  if (w < MIN_BOX_SIDE || h < MIN_BOX_SIDE) return false;
  if (w * h > MAX_BOX_AREA) return false;
  return true;
}

export function boundsArea(b: NormalizedBounds): number {
  return Math.max(0, b.xMax - b.xMin) * Math.max(0, b.yMax - b.yMin);
}

export function computeIoU(a: NormalizedBounds, b: NormalizedBounds): number {
  const interXMin = Math.max(a.xMin, b.xMin);
  const interYMin = Math.max(a.yMin, b.yMin);
  const interXMax = Math.min(a.xMax, b.xMax);
  const interYMax = Math.min(a.yMax, b.yMax);

  const interW = Math.max(0, interXMax - interXMin);
  const interH = Math.max(0, interYMax - interYMin);
  const interArea = interW * interH;
  if (interArea === 0) return 0;

  const unionArea = boundsArea(a) + boundsArea(b) - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

export function normalizeLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ');
}

function labelsLookDuplicate(a: string, b: string): boolean {
  const na = normalizeLabel(a);
  const nb = normalizeLabel(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  const tokensA = new Set(na.split(' '));
  const tokensB = new Set(nb.split(' '));
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t) && t.length > 2) shared++;
  }
  const minSize = Math.min(tokensA.size, tokensB.size);
  return minSize > 0 && shared / minSize >= 0.6;
}

/**
 * Filter unclear detections and merge duplicate detections of the same object.
 * Returns deduplicated objects plus a map from dropped/merged IDs to surviving IDs
 * so prompt scoring references can be remapped cleanly if needed.
 */
export function filterAndMergeObjects(
  rawObjects: DetectedObject[],
  minConfidence = MIN_OBJECT_CONFIDENCE,
  iouThreshold = 0.55
): { objects: DetectedObject[]; idRemap: Record<string, string> } {
  const valid = rawObjects
    .filter((obj) => {
      if (!obj || typeof obj.id !== 'string' || !obj.id.trim()) return false;
      if (typeof obj.label !== 'string' || !obj.label.trim()) return false;
      if (!Number.isFinite(obj.confidence) || obj.confidence < minConfidence) return false;
      return isValidBounds(obj.bounds);
    })
    .map((obj) => ({
      ...obj,
      id: obj.id.trim(),
      label: obj.label.trim(),
      confidence: Math.min(1, Math.max(0, obj.confidence)),
    }))
    .sort((a, b) => b.confidence - a.confidence);

  const kept: DetectedObject[] = [];
  const idRemap: Record<string, string> = {};

  for (const candidate of valid) {
    const duplicate = kept.find((existing) => {
      const iou = computeIoU(existing.bounds, candidate.bounds);
      if (iou >= 0.78) return true;
      return iou >= iouThreshold && labelsLookDuplicate(existing.label, candidate.label);
    });

    if (duplicate) {
      idRemap[candidate.id] = duplicate.id;
      continue;
    }

    // Ensure unique IDs
    let uniqueId = candidate.id;
    let suffix = 2;
    while (kept.some((k) => k.id === uniqueId)) {
      uniqueId = `${candidate.id}_${suffix++}`;
    }
    if (uniqueId !== candidate.id) {
      idRemap[candidate.id] = uniqueId;
    }

    kept.push({ ...candidate, id: uniqueId });
  }

  return { objects: kept, idRemap };
}

/**
 * Hit-test normalized coordinates (u, v) in [0, 1] x [0, 1] against detected objects.
 * Returns all matching objects sorted from most specific (smallest / closest center) to broadest.
 */
export function hitTestObjects(
  u: number,
  v: number,
  objects: DetectedObject[]
): DetectedObject[] {
  const wrappedU = ((u % 1) + 1) % 1;
  const clampedV = Math.min(1, Math.max(0, v));

  const hits: Array<{ obj: DetectedObject; exact: boolean; area: number; distSq: number }> = [];

  for (const obj of objects) {
    const { xMin, yMin, xMax, yMax } = obj.bounds;
    const w = xMax - xMin;
    const h = yMax - yMin;

    // Slight generous touch padding for tiny objects on mobile screens
    const padX = w < 0.06 ? (0.06 - w) * 0.5 : 0.008;
    const padY = h < 0.08 ? (0.08 - h) * 0.5 : 0.012;

    const exact =
      wrappedU >= xMin && wrappedU <= xMax && clampedV >= yMin && clampedV <= yMax;
    const padded =
      wrappedU >= xMin - padX &&
      wrappedU <= xMax + padX &&
      clampedV >= yMin - padY &&
      clampedV <= yMax + padY;

    if (exact || padded) {
      const cx = (xMin + xMax) * 0.5;
      const cy = (yMin + yMax) * 0.5;
      const dx = wrappedU - cx;
      const dy = clampedV - cy;
      hits.push({
        obj,
        exact,
        area: boundsArea(obj.bounds),
        distSq: dx * dx + dy * dy,
      });
    }
  }

  // Prefer exact hits over padded-only hits, then smaller/more specific objects, then closer center
  hits.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (Math.abs(a.area - b.area) > 0.002) return a.area - b.area;
    return a.distSq - b.distSq;
  });

  return hits.map((h) => h.obj);
}
