import { GoogleGenAI } from '@google/genai';
import { isValidBounds } from '../shared/geometry.js';
import type { AnalysisErrorCode, ArMatch, ScoreTier } from '../shared/types.js';
import { isScoreTier } from '../shared/validation.js';

interface RawArMatch {
  label: string;
  box_2d: [number, number, number, number];
  score_tier: number;
  confidence: number;
  reason?: string;
}

interface RawArResponse {
  matches: RawArMatch[];
}

export type ArScanResult =
  | { ok: true; matches: ArMatch[] }
  | { ok: false; code: AnalysisErrorCode; message: string };

const AR_SCAN_SCHEMA = {
  type: 'object',
  required: ['matches'],
  properties: {
    matches: {
      type: 'array',
      description:
        'Clearly visible real-world objects in the camera frame that genuinely satisfy the clue. Empty array if no matching object is clearly visible.',
      items: {
        type: 'object',
        required: ['label', 'box_2d', 'score_tier', 'confidence'],
        properties: {
          label: {
            type: 'string',
            description: 'Short plain-language name of the matched object (e.g. Wall Clock, Coffee Mug).',
          },
          box_2d: {
            type: 'array',
            description: 'Tight 2D bounding box [ymin, xmin, ymax, xmax] normalized to 0-1000.',
            items: { type: 'number' },
            minItems: 4,
            maxItems: 4,
          },
          score_tier: {
            type: 'integer',
            enum: [10, 25, 50],
            description:
              '10 = obvious everyday answer, 25 = less common answer, 50 = unusual or creative answer to the clue.',
          },
          confidence: {
            type: 'number',
            description: 'Confidence from 0.0 to 1.0 that the object is clearly visible and genuinely fits the clue.',
          },
          reason: {
            type: 'string',
            description: 'Very short reason (3-6 words) explaining why this object fits the clue.',
          },
        },
      },
    },
  },
};

const AR_SYSTEM_PROMPT = `You are the live vision recognizer for a mobile AR room scavenger hunt.
Given a single camera frame and a plain-language clue (e.g. "Find something that tells time"):
- Return ONLY objects that are clearly visible in the image AND genuinely satisfy the clue.
- If nothing in the frame clearly fits the clue, return an empty matches array []. Do NOT hallucinate or guess.
- Provide tight 2D bounding boxes [ymin, xmin, ymax, xmax] scaled 0 to 1000.
- Score by how unusual the object is as an answer to the clue:
  - 10 = obvious everyday answer (e.g. phone or watch for telling time, lamp for lighting up, mug/cup for holding liquid)
  - 25 = less common answer (e.g. wall clock, microwave display, vase, candle)
  - 50 = unusual / clever answer (e.g. hourglass, sundial, teapot, fairy lights)
- Give each item a short generic object name, without colors or other qualifiers unless necessary to identify the kind of object.
- Omit any kind of object already counted, including synonyms or alternate descriptions.
- Return at most 3 distinct matches, highest confidence first.`;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function normalizeBox2d(box: [number, number, number, number]) {
  const [ymin, xmin, ymax, xmax] = box;
  const scale = Math.max(ymin, xmin, ymax, xmax) > 1 ? 1000 : 1;
  return {
    xMin: clamp01(xmin / scale),
    yMin: clamp01(ymin / scale),
    xMax: clamp01(xmax / scale),
    yMax: clamp01(ymax / scale),
  };
}

export async function scanArFrameWithGemini(
  imageBase64: string,
  mimeType: 'image/jpeg' | 'image/png',
  clueText: string,
  excludedLabels: string[] = [],
): Promise<ArScanResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      code: 'AI_UNAVAILABLE',
      message:
        'Live AR recognition needs GEMINI_API_KEY configured on the server. You can still play the built-in Sample Room.',
    };
  }

  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen';
  const client = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });

  const interaction = await client.interactions.create({
    model,
    store: false,
    generation_config: { thinking_level: 'low' },
    system_instruction: AR_SYSTEM_PROMPT,
    input: [
      {
        type: 'text',
        text: `Clue: ${JSON.stringify(clueText)}. Already counted: ${JSON.stringify(excludedLabels)}.`,
      },
      {
        type: 'image',
        data: imageBase64,
        mime_type: mimeType,
      },
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: AR_SCAN_SCHEMA,
    },
  });

  const rawText = interaction.output_text;
  if (!rawText) {
    return { ok: true, matches: [] };
  }

  let parsed: RawArResponse;
  try {
    parsed = JSON.parse(rawText) as RawArResponse;
  } catch {
    return { ok: true, matches: [] };
  }

  const validMatches: ArMatch[] = [];
  if (Array.isArray(parsed.matches)) {
    for (let i = 0; i < parsed.matches.length; i++) {
      const m = parsed.matches[i];
      if (!m || typeof m.label !== 'string' || !m.label.trim()) continue;
      if (!Array.isArray(m.box_2d) || m.box_2d.length !== 4) continue;
      if (typeof m.confidence !== 'number' || m.confidence < 0.55) continue;
      if (!isScoreTier(m.score_tier)) continue;

      const bounds = normalizeBox2d(m.box_2d);
      if (!isValidBounds(bounds)) continue;

      validMatches.push({
        id: `ar_${i}_${m.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        label: m.label.trim(),
        bounds,
        scoreTier: m.score_tier as ScoreTier,
        confidence: Math.min(1, Math.max(0, m.confidence)),
        reason: typeof m.reason === 'string' ? m.reason.trim() : undefined,
      });
    }
  }

  validMatches.sort((a, b) => b.confidence - a.confidence);
  return { ok: true, matches: validMatches.slice(0, 3) };
}
