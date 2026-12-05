import { describe, expect, it } from 'vitest';
import { filterAndMergeObjects, hitTestObjects } from '../shared/geometry.js';
import { evaluateSubmission, validateSessionData } from '../shared/validation.js';
import { buildSampleSession } from '../server/sampleRoom.js';
import { projectBoundsToCoverViewport } from '../src/components/LiveArMode.js';
import type { DetectedObject, HuntPrompt } from '../shared/types.js';

describe('360° Room Hunt core logic', () => {
  it('validates the built-in sample room with 5 playable rounds and demo scoring', () => {
    const sample = buildSampleSession();
    expect(sample.prompts).toHaveLength(5);
    expect(sample.objects.length).toBeGreaterThanOrEqual(10);

    // PRD Demo: "Find something that tells time" -> phone 10, wall clock 25, hourglass 50
    const timePrompt = sample.prompts[0];
    expect(timePrompt.text).toBe('Find something that tells time');
    expect(evaluateSubmission(timePrompt, sample.objects, 'smartphone').points).toBe(10);
    expect(evaluateSubmission(timePrompt, sample.objects, 'wall_clock').points).toBe(25);
    expect(evaluateSubmission(timePrompt, sample.objects, 'hourglass').points).toBe(50);

    // Mismatch & timeout score 0
    expect(evaluateSubmission(timePrompt, sample.objects, 'coffee_mug').points).toBe(0);
    expect(evaluateSubmission(timePrompt, sample.objects, 'coffee_mug').outcome).toBe('mismatch');
    expect(evaluateSubmission(timePrompt, sample.objects, null).points).toBe(0);
    expect(evaluateSubmission(timePrompt, sample.objects, null).outcome).toBe('timeout');
  });

  it('filters low-confidence detections and merges overlapping duplicates', () => {
    const raw: DetectedObject[] = [
      { id: 'clock_1', label: 'Wall Clock', bounds: { xMin: 0.4, yMin: 0.1, xMax: 0.5, yMax: 0.2 }, confidence: 0.95 },
      { id: 'clock_dup', label: 'Round Wall Clock', bounds: { xMin: 0.405, yMin: 0.105, xMax: 0.505, yMax: 0.205 }, confidence: 0.8 },
      { id: 'blurry', label: 'Blurry Thing', bounds: { xMin: 0.1, yMin: 0.1, xMax: 0.2, yMax: 0.2 }, confidence: 0.2 },
    ];
    const { objects, idRemap } = filterAndMergeObjects(raw);
    expect(objects).toHaveLength(1);
    expect(objects[0].id).toBe('clock_1');
    expect(idRemap['clock_dup']).toBe('clock_1');
  });

  it('rejects unknown IDs, duplicate prompts, invalid tiers, and single-tier prompts', () => {
    const objs: DetectedObject[] = [
      { id: 'a', label: 'Phone', bounds: { xMin: 0.1, yMin: 0.1, xMax: 0.2, yMax: 0.2 }, confidence: 0.9 },
      { id: 'b', label: 'Clock', bounds: { xMin: 0.3, yMin: 0.1, xMax: 0.4, yMax: 0.2 }, confidence: 0.9 },
      { id: 'c', label: 'Lamp', bounds: { xMin: 0.5, yMin: 0.1, xMax: 0.6, yMax: 0.2 }, confidence: 0.9 },
      { id: 'd', label: 'Candle', bounds: { xMin: 0.7, yMin: 0.1, xMax: 0.8, yMax: 0.2 }, confidence: 0.9 },
    ];
    const prompts: HuntPrompt[] = [
      { id: 'p1', text: 'Find something that tells time', scoring: { a: 10, b: 25, unknown: 50 } },
      { id: 'p2', text: 'find something that tells time', scoring: { a: 10, b: 50 } }, // duplicate
      { id: 'p3', text: 'Single tier prompt', scoring: { c: 10, d: 10 } }, // only 1 tier
      { id: 'p4', text: 'Invalid tier', scoring: { c: 15 as 10, d: 25 } }, // 15 invalid -> only 1 valid object left
    ];

    const res = validateSessionData(objs, prompts, 1);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.prompts).toHaveLength(1);
      expect(res.prompts[0].id).toBe('p1');
      expect(res.prompts[0].scoring).toEqual({ a: 10, b: 25 });
    }
  });

  it('hit-tests overlapping objects prioritizing smaller specific items first', () => {
    const objs: DetectedObject[] = [
      { id: 'sofa', label: 'Sofa', bounds: { xMin: 0.0, yMin: 0.5, xMax: 0.3, yMax: 0.9 }, confidence: 0.95 },
      { id: 'pillow', label: 'Pillow', bounds: { xMin: 0.1, yMin: 0.55, xMax: 0.2, yMax: 0.7 }, confidence: 0.95 },
    ];
    const hits = hitTestObjects(0.15, 0.6, objs);
    expect(hits.map((h) => h.id)).toEqual(['pillow', 'sofa']);
    expect(hitTestObjects(0.9, 0.1, objs)).toHaveLength(0);
  });

  it('projects AR bounding boxes accurately across object-fit: cover mobile viewports', () => {
    // 16:9 landscape video (1280x720) inside portrait phone viewport (390x844)
    const rect = projectBoundsToCoverViewport(
      { xMin: 0.25, yMin: 0.25, xMax: 0.75, yMax: 0.75 },
      1280,
      720,
      390,
      844
    );
    expect(rect.height).toBeCloseTo(422, 1);
    expect(rect.top).toBeCloseTo(211, 1);
    // Center of box aligns with horizontal center of portrait screen (195px)
    expect(rect.left + rect.width / 2).toBeCloseTo(195, 1);
  });
});
