import {
  ALLOWED_SCORE_TIERS,
  ROUND_COUNT,
  type AnalysisErrorCode,
  type DetectedObject,
  type HuntPrompt,
  type RoundOutcome,
  type ScoreTier,
} from './types.js';
import { filterAndMergeObjects, isValidBounds, normalizeLabel } from './geometry.js';

export interface ValidationSuccess {
  ok: true;
  objects: DetectedObject[];
  prompts: HuntPrompt[];
  warnings: string[];
}

export interface ValidationFailure {
  ok: false;
  code: AnalysisErrorCode;
  message: string;
  warnings: string[];
}

export type SessionValidationResult = ValidationSuccess | ValidationFailure;

export function isScoreTier(value: unknown): value is ScoreTier {
  return (
    typeof value === 'number' &&
    (ALLOWED_SCORE_TIERS as readonly number[]).includes(value)
  );
}

/**
 * Validates raw AI-generated objects and prompts strictly against PRD rules:
 * - Filters unclear detections & merges duplicates
 * - Rejects unknown object IDs, invalid coordinates, duplicate prompts, and unsupported score tiers
 * - Keeps only prompts with >= 2 eligible clearly visible objects AND >= 2 distinct score tiers
 * - Requires at least 5 playable prompts before enabling Start hunt
 */
export function validateSessionData(
  rawObjects: DetectedObject[],
  rawPrompts: HuntPrompt[],
  requiredRounds = ROUND_COUNT
): SessionValidationResult {
  const warnings: string[] = [];

  const { objects, idRemap } = filterAndMergeObjects(rawObjects);

  // Double-check every surviving object has valid bounds
  const validObjects = objects.filter((obj) => isValidBounds(obj.bounds));
  const objectMap = new Map(validObjects.map((o) => [o.id, o]));

  if (validObjects.length < 4) {
    return {
      ok: false,
      code: 'TOO_FEW_OBJECTS',
      message: `Only ${validObjects.length} clear object${validObjects.length === 1 ? '' : 's'} detected. Try a brighter, sharper 360° scan with more items in view, or play the sample room.`,
      warnings,
    };
  }

  const seenPromptTexts = new Set<string>();
  const validPrompts: HuntPrompt[] = [];

  for (let i = 0; i < rawPrompts.length; i++) {
    const prompt = rawPrompts[i];
    if (!prompt || typeof prompt.text !== 'string') {
      warnings.push(`Skipped malformed prompt at index ${i}`);
      continue;
    }

    const cleanText = prompt.text.trim();
    const normalizedText = normalizeLabel(cleanText);
    if (!cleanText || !normalizedText) {
      warnings.push(`Skipped empty prompt at index ${i}`);
      continue;
    }

    if (seenPromptTexts.has(normalizedText)) {
      warnings.push(`Rejected duplicate prompt: "${cleanText}"`);
      continue;
    }

    if (!prompt.scoring || typeof prompt.scoring !== 'object') {
      warnings.push(`Rejected prompt with missing scoring map: "${cleanText}"`);
      continue;
    }

    const cleanScoring: Record<string, ScoreTier> = {};
    for (const [rawId, rawTier] of Object.entries(prompt.scoring)) {
      const resolvedId = idRemap[rawId] ?? rawId;
      if (!objectMap.has(resolvedId)) {
        warnings.push(`Rejected unknown object ID "${rawId}" in prompt "${cleanText}"`);
        continue;
      }
      if (!isScoreTier(rawTier)) {
        warnings.push(
          `Rejected unsupported score tier "${String(rawTier)}" for "${rawId}" in prompt "${cleanText}"`
        );
        continue;
      }
      // If merged duplicate appeared twice, keep the higher tier conservatively
      if (!(resolvedId in cleanScoring) || rawTier > cleanScoring[resolvedId]) {
        cleanScoring[resolvedId] = rawTier;
      }
    }

    const eligibleIds = Object.keys(cleanScoring);
    const distinctTiers = new Set(Object.values(cleanScoring));

    if (eligibleIds.length < 2) {
      warnings.push(
        `Dropped prompt "${cleanText}" (needs at least 2 eligible objects, found ${eligibleIds.length})`
      );
      continue;
    }

    if (distinctTiers.size < 2) {
      warnings.push(
        `Dropped prompt "${cleanText}" (needs at least 2 score tiers, found ${distinctTiers.size})`
      );
      continue;
    }

    seenPromptTexts.add(normalizedText);
    validPrompts.push({
      id:
        typeof prompt.id === 'string' && prompt.id.trim()
          ? prompt.id.trim()
          : `prompt_${validPrompts.length + 1}`,
      text: cleanText,
      scoring: cleanScoring,
    });
  }

  if (validPrompts.length < requiredRounds) {
    return {
      ok: false,
      code: 'TOO_FEW_PROMPTS',
      message: `We could only build ${validPrompts.length} playable round${validPrompts.length === 1 ? '' : 's'} (5 needed). Try uploading a wider panorama with more everyday objects, or play the built-in sample room.`,
      warnings,
    };
  }

  return {
    ok: true,
    objects: validObjects,
    prompts: validPrompts.slice(0, requiredRounds),
    warnings,
  };
}

export interface SubmissionEvaluation {
  points: 0 | ScoreTier;
  outcome: RoundOutcome;
  selectedLabel: string | null;
  bestPossiblePoints: ScoreTier;
  topExampleLabel: string;
}

/**
 * Scores a player's locked-in submission (or timeout) purely from the fixed session map.
 * No AI call is made at submission time.
 */
export function evaluateSubmission(
  prompt: HuntPrompt,
  objects: DetectedObject[],
  selectedObjectId: string | null
): SubmissionEvaluation {
  const objectMap = new Map(objects.map((o) => [o.id, o]));

  let bestTier: ScoreTier = 10;
  let topExampleLabel = 'a hidden item';

  for (const [objId, tier] of Object.entries(prompt.scoring)) {
    if (tier >= bestTier) {
      bestTier = tier;
      topExampleLabel = objectMap.get(objId)?.label ?? topExampleLabel;
    }
  }

  if (!selectedObjectId) {
    return {
      points: 0,
      outcome: 'timeout',
      selectedLabel: null,
      bestPossiblePoints: bestTier,
      topExampleLabel,
    };
  }

  const selectedObj = objectMap.get(selectedObjectId);
  const selectedLabel = selectedObj?.label ?? 'Unknown item';
  const tier = prompt.scoring[selectedObjectId];

  if (isScoreTier(tier)) {
    return {
      points: tier,
      outcome: 'scored',
      selectedLabel,
      bestPossiblePoints: bestTier,
      topExampleLabel,
    };
  }

  return {
    points: 0,
    outcome: 'mismatch',
    selectedLabel,
    bestPossiblePoints: bestTier,
    topExampleLabel,
  };
}
