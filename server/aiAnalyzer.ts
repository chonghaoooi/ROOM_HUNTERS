import { GoogleGenAI } from '@google/genai';
import type { DetectedObject, HuntPrompt, ScoreTier } from '../shared/types.js';
import { validateSessionData, type SessionValidationResult } from '../shared/validation.js';

interface RawAiObject {
  id: string;
  label: string;
  /** [ymin, xmin, ymax, xmax] normalized to 0-1000 */
  box_2d: [number, number, number, number];
  confidence: number;
}

interface RawAiPrompt {
  id: string;
  text: string;
  eligible_items: Array<{
    object_id: string;
    score_tier: number;
  }>;
}

interface RawAiResponse {
  objects: RawAiObject[];
  prompts: RawAiPrompt[];
}

const ANALYSIS_SCHEMA = {
  type: 'object',
  required: ['objects', 'prompts'],
  properties: {
    objects: {
      type: 'array',
      description:
        'Distinct, clearly visible everyday objects in the room panorama. Avoid duplicates and unclear background clutter.',
      items: {
        type: 'object',
        required: ['id', 'label', 'box_2d', 'confidence'],
        properties: {
          id: {
            type: 'string',
            description: 'Short snake_case unique identifier (e.g. wall_clock, coffee_mug).',
          },
          label: {
            type: 'string',
            description: 'Short plain-language name shown to the player (e.g. Wall Clock).',
          },
          box_2d: {
            type: 'array',
            description:
              'Tight 2D bounding box [ymin, xmin, ymax, xmax] with integers from 0 to 1000.',
            items: { type: 'number' },
            minItems: 4,
            maxItems: 4,
          },
          confidence: {
            type: 'number',
            description: 'Detection confidence from 0.0 to 1.0.',
          },
        },
      },
    },
    prompts: {
      type: 'array',
      description:
        'At least 7 candidate plain-language scavenger hunt prompts so the best 5 survive strict validation.',
      items: {
        type: 'object',
        required: ['id', 'text', 'eligible_items'],
        properties: {
          id: { type: 'string' },
          text: {
            type: 'string',
            description:
              'Short plain-language category prompt starting with "Find something..." (no riddles, never name a specific target).',
          },
          eligible_items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['object_id', 'score_tier'],
              properties: {
                object_id: {
                  type: 'string',
                  description: 'Must exactly match an id from the objects list.',
                },
                score_tier: {
                  type: 'integer',
                  enum: [10, 25, 50],
                  description:
                    '10 = obvious everyday answer, 25 = less common answer, 50 = unusual/creative answer to the prompt.',
                },
              },
            },
          },
        },
      },
    },
  },
};

const SYSTEM_PROMPT = `You are preparing a fast-paced 360-degree room scavenger hunt game.
Analyze the room panorama image and return strictly valid JSON matching the schema:

1. OBJECT DETECTION:
- Detect 12 to 28 distinct, clearly visible everyday objects in the room.
- Return tight 2D bounding boxes as [ymin, xmin, ymax, xmax] scaled 0 to 1000.
- Do not detect walls, floors, ceilings, or ambiguous blurry shapes.
- Do not output duplicate detections of the same physical item.

2. PROMPT GENERATION:
- Generate 8 distinct, plain-language category prompts like:
  "Find something that tells time"
  "Find something that lights up"
  "Find something you can write with"
  "Find something that holds liquid"
  "Find something you can read"
- NEVER name a specific target object and NEVER write riddles.
- Every prompt MUST have at least 2 clearly visible eligible objects from your objects list AND at least 2 different score tiers among them.
- Score by how unusual the item is as an answer to that prompt (NOT merely how many exist in this room):
  - 10 = obvious answer (e.g. phone for telling time, lamp for lighting up, mug for holding liquid)
  - 25 = less common answer (e.g. wall clock for telling time, vase for holding liquid)
  - 50 = uncommon / clever answer (e.g. hourglass for telling time, candle for lighting up, teapot for holding liquid)
- Only reference exact object IDs from your objects array.`;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function normalizeBox2d(box: [number, number, number, number]) {
  const [ymin, xmin, ymax, xmax] = box;
  // Support either 0..1000 (Gemini standard) or already-normalized 0..1
  const scale = Math.max(ymin, xmin, ymax, xmax) > 1 ? 1000 : 1;
  return {
    xMin: clamp01(xmin / scale),
    yMin: clamp01(ymin / scale),
    xMax: clamp01(xmax / scale),
    yMax: clamp01(ymax / scale),
  };
}

export async function analyzePanoramaWithGemini(
  imageBuffer: Buffer,
  mimeType: string
): Promise<SessionValidationResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      code: 'AI_UNAVAILABLE',
      message:
        'AI analysis is not configured on this server (missing GEMINI_API_KEY). Try the built-in sample room to play immediately.',
      warnings: [],
    };
  }

  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen';
  const client = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
  const imageBase64 = imageBuffer.toString('base64');

  const interaction = await client.interactions.create({
    model,
    store: false,
    system_instruction: SYSTEM_PROMPT,
    input: [
      {
        type: 'text',
        text: 'Analyze this 360-degree room panorama and produce the detected objects and candidate scavenger hunt prompts.',
      },
      {
        type: 'image',
        data: imageBase64,
        mime_type: mimeType as 'image/jpeg' | 'image/png',
      },
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: ANALYSIS_SCHEMA,
    },
  });

  const rawText = interaction.output_text;
  if (!rawText) {
    return {
      ok: false,
      code: 'ANALYSIS_FAILED',
      message: 'The AI model returned an empty response. Please retry or try the sample room.',
      warnings: [],
    };
  }

  let parsed: RawAiResponse;
  try {
    parsed = JSON.parse(rawText) as RawAiResponse;
  } catch {
    return {
      ok: false,
      code: 'ANALYSIS_FAILED',
      message: 'Could not parse the AI analysis result. Please retry or try the sample room.',
      warnings: [],
    };
  }

  const objects: DetectedObject[] = Array.isArray(parsed.objects)
    ? parsed.objects
        .filter((o) => o && Array.isArray(o.box_2d) && o.box_2d.length === 4)
        .map((o) => ({
          id: String(o.id ?? ''),
          label: String(o.label ?? ''),
          bounds: normalizeBox2d(o.box_2d),
          confidence: typeof o.confidence === 'number' ? o.confidence : 0,
        }))
    : [];

  const prompts: HuntPrompt[] = Array.isArray(parsed.prompts)
    ? parsed.prompts.map((p, idx) => {
        const scoring: Record<string, ScoreTier> = {};
        if (Array.isArray(p.eligible_items)) {
          for (const item of p.eligible_items) {
            if (item && typeof item.object_id === 'string') {
              scoring[item.object_id] = item.score_tier as ScoreTier;
            }
          }
        }
        return {
          id: typeof p.id === 'string' && p.id.trim() ? p.id : `prompt_${idx + 1}`,
          text: String(p.text ?? ''),
          scoring,
        };
      })
    : [];

  return validateSessionData(objects, prompts);
}
