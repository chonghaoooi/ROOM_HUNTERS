import crypto from 'node:crypto';
import type { DetectedObject, HuntPrompt, PreparedSession } from '../shared/types.js';
import { DEFAULT_ROUND_DURATION_SEC } from '../shared/types.js';

export const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes

interface StoredSession {
  sessionId: string;
  imageBuffer: Buffer;
  mimeType: string;
  expiresAt: number;
  objects: DetectedObject[];
  prompts: HuntPrompt[];
}

const sessions = new Map<string, StoredSession>();

// Periodically purge expired sessions so uploaded room scans stay private and ephemeral
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(id);
    }
  }
}, 60 * 1000);
cleanupTimer.unref();

export function createUploadedSession(params: {
  imageBuffer: Buffer;
  mimeType: string;
  objects: DetectedObject[];
  prompts: HuntPrompt[];
}): PreparedSession {
  const sessionId = crypto.randomUUID();
  const expiresAt = Date.now() + SESSION_TTL_MS;

  sessions.set(sessionId, {
    sessionId,
    imageBuffer: params.imageBuffer,
    mimeType: params.mimeType,
    expiresAt,
    objects: params.objects,
    prompts: params.prompts,
  });

  return {
    sessionId,
    isSample: false,
    imageUrl: `/api/sessions/${sessionId}/image`,
    expiresAt,
    roundDurationSec: DEFAULT_ROUND_DURATION_SEC,
    objects: params.objects,
    prompts: params.prompts,
  };
}

export function getSessionImage(
  sessionId: string
): { buffer: Buffer; mimeType: string } | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return { buffer: session.imageBuffer, mimeType: session.mimeType };
}

export function deleteSession(sessionId: string): boolean {
  return sessions.delete(sessionId);
}

export function getActiveSessionCount(): number {
  return sessions.size;
}
