import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Load local .env if present (kept out of source control via .gitignore)
const envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Ignore malformed .env without logging secret contents
  }
}
import { ROUND_COUNT, type ApiErrorResponse } from '../shared/types.js';
import { analyzePanoramaWithGemini } from './aiAnalyzer.js';
import { scanArFrameWithGemini } from './arAnalyzer.js';
import { prepareRoomClues } from './roomClues.js';
import { registerCloudAccess } from './cloudAccess.js';
import { registerMatches, registerRoomRoutes, roomMember, setRoomClues } from './multiplayer.js';
import { buildSampleSession } from './sampleRoom.js';
import {
  createUploadedSession,
  deleteSession,
  getSessionImage,
} from './sessionStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3001;

app.use(express.json({ limit: '6mb' }));
registerCloudAccess(app);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB max
  },
});

function detectImageMime(buffer: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buffer.length < 8) return null;
  // JPEG magic bytes: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  return null;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
});

app.get('/api/sample-session', (_req, res) => {
  try {
    const session = buildSampleSession();
    res.json(session);
  } catch (err) {
    const body: ApiErrorResponse = {
      code: 'ANALYSIS_FAILED',
      error: err instanceof Error ? err.message : 'Failed to load sample room.',
    };
    res.status(500).json(body);
  }
});

app.post('/api/analyze', (req, res) => {
  upload.single('image')(req, res, async (uploadErr) => {
    if (uploadErr) {
      const body: ApiErrorResponse = {
        code: 'INVALID_IMAGE',
        error:
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 'Image is too large (max 20 MB). Please upload a smaller JPEG or PNG panorama.'
            : 'Could not read the uploaded file. Please upload a valid JPEG or PNG image.',
      };
      res.status(400).json(body);
      return;
    }

    const file = req.file;
    if (!file || !file.buffer?.length) {
      const body: ApiErrorResponse = {
        code: 'INVALID_IMAGE',
        error: 'No image received. Please choose a JPEG or PNG panorama.',
      };
      res.status(400).json(body);
      return;
    }

    const detectedMime = detectImageMime(file.buffer);
    if (!detectedMime) {
      const body: ApiErrorResponse = {
        code: 'INVALID_IMAGE',
        error: 'This image could not be read as a JPEG or PNG. Please upload another JPEG or PNG panorama.',
      };
      res.status(400).json(body);
      return;
    }

    try {
      const result = await analyzePanoramaWithGemini(file.buffer, detectedMime);
      if (!result.ok) {
        const status =
          result.code === 'AI_UNAVAILABLE'
            ? 503
            : result.code === 'TOO_FEW_OBJECTS' || result.code === 'TOO_FEW_PROMPTS'
              ? 422
              : 502;
        const body: ApiErrorResponse = {
          code: result.code,
          error: result.message,
        };
        res.status(status).json(body);
        return;
      }

      const session = createUploadedSession({
        imageBuffer: file.buffer,
        mimeType: detectedMime,
        objects: result.objects,
        prompts: result.prompts,
      });

      res.json(session);
    } catch (err) {
      const body: ApiErrorResponse = {
        code: 'ANALYSIS_FAILED',
        error: 'Analysis failed due to a temporary error. Please retry or try the built-in sample room.',
        details: err instanceof Error ? err.message : undefined,
      };
      res.status(502).json(body);
    }
  });
});

app.get('/api/sessions/:id/image', (req, res) => {
  const image = getSessionImage(req.params.id);
  if (!image) {
    res.status(404).json({ error: 'Session expired or not found.' });
    return;
  }
  res.setHeader('Content-Type', image.mimeType);
  res.setHeader('Cache-Control', 'no-store, private');
  res.send(image.buffer);
});

app.delete('/api/sessions/:id', (req, res) => {
  deleteSession(req.params.id);
  res.status(204).end();
});

registerRoomRoutes(app);

app.post('/api/ar/prepare', async (req, res) => {
  const { frames, previous, code } = req.body ?? {};
  const member = code ? roomMember(code, req.get('X-Room-Token')) : undefined;
  if (code && !member?.player.isHost) {
    res.status(403).json({ error: 'Only the host can prepare the room.' });
    return;
  }
  const room = member?.room;
  if (room?.phase === 'ready') {
    res.json({ prepared: true });
    return;
  }
  if (room && (room.phase !== 'scanning' || room.scanPending)) {
    res.status(409).json({ error: 'The host scan is unavailable or already in progress.' });
    return;
  }
  if (!Array.isArray(frames) || frames.length < 3 || frames.length > 10 ||
      frames.some((frame) => typeof frame !== 'string' || frame.length > 400000 ||
        detectImageMime(Buffer.from(frame, 'base64')) !== 'image/jpeg')) {
    res.status(400).json({ error: 'Capture the room again so we can see at least three views.' });
    return;
  }
  const recent = Array.isArray(previous)
    ? previous.filter((text): text is string => typeof text === 'string').slice(-80).map((text) => text.slice(0, 110))
    : [];
  if (room) room.scanPending = true;
  try {
    const clues = await prepareRoomClues(frames, recent);
    if (clues.length < ROUND_COUNT) {
      res.status(422).json({ error: 'Too few fresh clues. Try a wider sweep or include another area of the room.' });
      return;
    }
    if (room) {
      setRoomClues(room, clues);
      res.json({ prepared: true });
    } else {
      res.json({ clues });
    }
  } catch {
    res.status(502).json({ error: 'Could not prepare clues. Check the Gemini setup or retry the scan.' });
  } finally {
    if (room) room.scanPending = false;
  }
});

app.post('/api/ar/scan', async (req, res) => {
  const { imageBase64, mimeType, clue, code, clueId, excludedLabels } = (req.body ?? {}) as {
    imageBase64?: unknown;
    mimeType?: unknown;
    clue?: unknown;
    code?: unknown;
    clueId?: unknown;
    excludedLabels?: unknown;
  };

  if (typeof imageBase64 !== 'string' || imageBase64.length < 64) {
    const body: ApiErrorResponse = {
      code: 'INVALID_IMAGE',
      error: 'Camera frame could not be read.',
    };
    res.status(400).json(body);
    return;
  }

  const member = code ? roomMember(code, req.get('X-Room-Token')) : undefined;
  if (member && Date.now() < member.room.startsAt) {
    res.status(409).json({ error: 'Wait for the countdown to finish.' });
    return;
  }
  const roundClue = member?.room.phase === 'playing' ? member.room.clues[member.player.rounds] : undefined;
  if (code && (!roundClue || roundClue.id !== clueId)) {
    res.status(409).json({ error: 'This round is no longer active.' });
    return;
  }
  const clueText = roundClue?.text ?? clue;
  if (typeof clueText !== 'string' || !clueText.trim()) {
    const body: ApiErrorResponse = {
      code: 'ANALYSIS_FAILED',
      error: 'Missing clue text for AR scan.',
    };
    res.status(400).json(body);
    return;
  }

  const safeMime = mimeType === 'image/png' ? 'image/png' : 'image/jpeg';

  try {
    const counted = member ? [...member.player.finds.values()].map((find) => find.label) : Array.isArray(excludedLabels)
      ? excludedLabels.filter((label): label is string => typeof label === 'string').slice(0, 2).map((label) => label.slice(0, 80)) : [];
    const result = await scanArFrameWithGemini(imageBase64, safeMime, clueText.trim(), counted);
    if (!result.ok) {
      const status = result.code === 'AI_UNAVAILABLE' ? 503 : 502;
      const body: ApiErrorResponse = {
        code: result.code,
        error: result.message,
      };
      res.status(status).json(body);
      return;
    }

    res.json({ matches: member && roundClue ? registerMatches(member.room, member.player, roundClue.id, result.matches) : result.matches });
  } catch (err) {
    const body: ApiErrorResponse = {
      code: 'ANALYSIS_FAILED',
      error: 'Live AR recognition failed temporarily.',
      details: err instanceof Error ? err.message : undefined,
    };
    res.status(502).json(body);
  }
});

// Serve built frontend in production when dist/ exists
const distDir = path.resolve(__dirname, '..', 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`360° Room Hunt API listening on http://localhost:${PORT}`);
});
