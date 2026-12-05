import {
  DEFAULT_ROUND_DURATION_SEC,
  type DetectedObject,
  type HuntPrompt,
  type PreparedSession,
} from '../shared/types.js';
import { validateSessionData } from '../shared/validation.js';

const SAMPLE_OBJECTS: DetectedObject[] = [
  {
    id: 'smartphone',
    label: 'Smartphone',
    bounds: { xMin: 0.155, yMin: 0.892, xMax: 0.252, yMax: 0.972 },
    confidence: 0.97,
  },
  {
    id: 'coffee_mug',
    label: 'Coffee Mug',
    bounds: { xMin: 0.266, yMin: 0.742, xMax: 0.316, yMax: 0.828 },
    confidence: 0.96,
  },
  {
    id: 'magazine',
    label: 'Open Magazine',
    bounds: { xMin: 0.242, yMin: 0.795, xMax: 0.456, yMax: 0.995 },
    confidence: 0.94,
  },
  {
    id: 'sofa',
    label: 'Fabric Sofa',
    bounds: { xMin: 0.0, yMin: 0.495, xMax: 0.305, yMax: 0.94 },
    confidence: 0.98,
  },
  {
    id: 'throw_pillow',
    label: 'Throw Pillow',
    bounds: { xMin: 0.084, yMin: 0.502, xMax: 0.2, yMax: 0.675 },
    confidence: 0.95,
  },
  {
    id: 'knit_blanket',
    label: 'Knit Blanket',
    bounds: { xMin: 0.182, yMin: 0.53, xMax: 0.298, yMax: 0.855 },
    confidence: 0.93,
  },
  {
    id: 'potted_plant',
    label: 'Potted Plant',
    bounds: { xMin: 0.228, yMin: 0.425, xMax: 0.264, yMax: 0.508 },
    confidence: 0.91,
  },
  {
    id: 'wall_clock',
    label: 'Wall Clock',
    bounds: { xMin: 0.448, yMin: 0.038, xMax: 0.562, yMax: 0.248 },
    confidence: 0.99,
  },
  {
    id: 'hourglass',
    label: 'Hourglass',
    bounds: { xMin: 0.534, yMin: 0.348, xMax: 0.574, yMax: 0.486 },
    confidence: 0.96,
  },
  {
    id: 'flower_vase',
    label: 'Flower Vase',
    bounds: { xMin: 0.568, yMin: 0.285, xMax: 0.636, yMax: 0.488 },
    confidence: 0.95,
  },
  {
    id: 'framed_poster',
    label: 'Framed Poster',
    bounds: { xMin: 0.625, yMin: 0.226, xMax: 0.728, yMax: 0.485 },
    confidence: 0.94,
  },
  {
    id: 'hardcover_books',
    label: 'Books',
    bounds: { xMin: 0.52, yMin: 0.495, xMax: 0.735, yMax: 0.825 },
    confidence: 0.96,
  },
  {
    id: 'teapot',
    label: 'Porcelain Teapot',
    bounds: { xMin: 0.712, yMin: 0.538, xMax: 0.774, yMax: 0.632 },
    confidence: 0.95,
  },
  {
    id: 'table_lamp',
    label: 'Desk Lamp',
    bounds: { xMin: 0.76, yMin: 0.318, xMax: 0.819, yMax: 0.622 },
    confidence: 0.98,
  },
  {
    id: 'laptop',
    label: 'Laptop',
    bounds: { xMin: 0.716, yMin: 0.628, xMax: 0.854, yMax: 0.718 },
    confidence: 0.97,
  },
  {
    id: 'colored_pencils',
    label: 'Colored Pencils',
    bounds: { xMin: 0.868, yMin: 0.562, xMax: 0.918, yMax: 0.71 },
    confidence: 0.95,
  },
  {
    id: 'pillar_candle',
    label: 'Pillar Candle',
    bounds: { xMin: 0.898, yMin: 0.642, xMax: 0.988, yMax: 0.798 },
    confidence: 0.96,
  },
];

const SAMPLE_PROMPTS: HuntPrompt[] = [
  {
    id: 'tell_time',
    text: 'Find something that tells time',
    scoring: {
      smartphone: 10,
      laptop: 10,
      wall_clock: 25,
      hourglass: 50,
    },
  },
  {
    id: 'lights_up',
    text: 'Find something that lights up',
    scoring: {
      table_lamp: 10,
      smartphone: 25,
      laptop: 25,
      pillar_candle: 50,
    },
  },
  {
    id: 'holds_liquid',
    text: 'Find something that holds liquid',
    scoring: {
      coffee_mug: 10,
      flower_vase: 25,
      teapot: 50,
    },
  },
  {
    id: 'can_read',
    text: 'Find something you can read',
    scoring: {
      hardcover_books: 10,
      magazine: 25,
      framed_poster: 50,
    },
  },
  {
    id: 'soft_rest',
    text: 'Find something soft to rest on',
    scoring: {
      sofa: 10,
      throw_pillow: 25,
      knit_blanket: 50,
    },
  },
];

export function buildSampleSession(): PreparedSession {
  const validated = validateSessionData(SAMPLE_OBJECTS, SAMPLE_PROMPTS);
  if (!validated.ok) {
    throw new Error(`Built-in sample room failed validation: ${validated.message}`);
  }

  return {
    sessionId: 'sample-room',
    isSample: true,
    imageUrl: '/sample-room.png',
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    roundDurationSec: DEFAULT_ROUND_DURATION_SEC,
    objects: validated.objects,
    prompts: validated.prompts,
  };
}
