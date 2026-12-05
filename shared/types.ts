export type ScoreTier = 10 | 25 | 50;

export const ALLOWED_SCORE_TIERS: readonly ScoreTier[] = [10, 25, 50] as const;

export const ROUND_COUNT = 5;
export const DEFAULT_ROUND_DURATION_SEC = 20;

export interface NormalizedBounds {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface DetectedObject {
  id: string;
  label: string;
  bounds: NormalizedBounds;
  confidence: number;
}

export interface HuntPrompt {
  id: string;
  text: string;
  /** Fixed map of eligible objectId -> score tier (10, 25, or 50) */
  scoring: Record<string, ScoreTier>;
}

export interface PreparedSession {
  sessionId: string;
  isSample: boolean;
  imageUrl: string;
  expiresAt: number;
  roundDurationSec: number;
  objects: DetectedObject[];
  prompts: HuntPrompt[];
}

export type RoundOutcome = 'scored' | 'mismatch' | 'timeout';

export interface RoundResult {
  roundIndex: number;
  promptId: string;
  promptText: string;
  selectedObjectId: string | null;
  selectedLabel: string | null;
  points: 0 | ScoreTier;
  outcome: RoundOutcome;
  bestPossiblePoints: ScoreTier;
  topExampleLabel: string;
  elapsedMs: number;
}

export type AnalysisErrorCode =
  | 'INVALID_IMAGE'
  | 'TOO_FEW_OBJECTS'
  | 'TOO_FEW_PROMPTS'
  | 'AI_UNAVAILABLE'
  | 'ANALYSIS_FAILED';

export interface ApiErrorResponse {
  error: string;
  code: AnalysisErrorCode;
  details?: string;
}

export interface ArMatch {
  id: string;
  label: string;
  bounds: NormalizedBounds;
  scoreTier: ScoreTier;
  confidence: number;
  reason?: string;
}

export interface ArScanResponse {
  matches: ArMatch[];
}

export interface ArClue {
  requiredFinds?: 1 | 2;
  category?: string;
  id: string;
  text: string;
  examples: string;
}

