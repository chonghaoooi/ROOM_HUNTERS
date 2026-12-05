import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request, Router } from 'express';
import { roomMember } from './multiplayer.js';
import { LIVE_SCAN_INTERVAL_MS } from '../shared/multiplayer.js';

const cookieName = 'room_hunt_host';
const hostSessionMs = 12 * 60 * 60 * 1000;

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

function cookieValue(req: Request) {
  return req.headers.cookie?.split(';').map((value) => value.trim())
    .find((value) => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
}

function hourlyLimit(maximum: number) {
  let resetAt = 0;
  let used = 0;
  return () => {
    const now = Date.now();
    if (now >= resetAt) {
      resetAt = now + 60 * 60 * 1000;
      used = 0;
    }
    if (used >= maximum) return false;
    used++;
    return true;
  };
}

export function registerCloudAccess(app: Router) {
  const hostKey = process.env.ROOM_HUNT_HOST_KEY;
  if (!hostKey) return;
  const expected = digest(hostKey);
  const sign = (expiry: string) => createHmac('sha256', hostKey).update(expiry).digest('hex');
  const isHost = (req: Request) => {
    const [expiry, signature] = cookieValue(req)?.split('.') ?? [];
    return !!signature && /^\d{13}$/.test(expiry) && Number(expiry) > Date.now() &&
      timingSafeEqual(digest(signature), digest(sign(expiry)));
  };

  app.post('/api/host-access', (req, res) => {
    const key = req.body?.key;
    if (typeof key !== 'string' || key.length > 256 || !timingSafeEqual(expected, digest(key))) {
      res.status(403).json({ error: 'That host link is invalid.' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    const expiry = String(Date.now() + hostSessionMs);
    res.cookie(cookieName, expiry + '.' + sign(expiry), {
      httpOnly: true, secure: true, sameSite: 'strict', path: '/api', maxAge: hostSessionMs,
    });
    res.status(204).end();
  });

  const protectedPaths = new Set(['/api/rooms', '/api/analyze', '/api/ar/prepare', '/api/ar/scan']);
  const publicRooms = hourlyLimit(40);
  const publicSweeps = hourlyLimit(12);
  const publicScans = hourlyLimit(1200);
  const roomSweeps = new WeakMap<object, number>();
  const lastScan = new WeakMap<object, number>();
  const activeScans = new Set<string>();

  app.use((req, res, next) => {
    const requestPath = req.path.toLowerCase().replace(/\/+$/, '');
    if (req.method !== 'POST' || !protectedPaths.has(requestPath)) {
      next();
      return;
    }
    if (isHost(req)) {
      next();
      return;
    }
    if (requestPath === '/api/rooms') {
      if (!publicRooms()) {
        res.status(429).json({ error: 'Room creation is temporarily at capacity. Try again later.' });
        return;
      }
      next();
      return;
    }
    const member = roomMember(req.body?.code, req.get('X-Room-Token'));
    if (requestPath === '/api/ar/prepare' && member?.player.isHost) {
      const { room } = member;
      if (room.phase !== 'scanning' || room.scanPending) {
        next();
        return;
      }
      const count = roomSweeps.get(room) ?? 0;
      if (count >= 4 || !publicSweeps()) {
        res.status(429).json({ error: 'The room scan limit has been reached. Try again later.' });
        return;
      }
      roomSweeps.set(room, count + 1);
      next();
      return;
    }
    if (requestPath === '/api/ar/scan' && member?.room.phase === 'playing') {
      const { room, player } = member;
      if (room.clues[player.rounds]?.id !== req.body?.clueId) {
        res.status(409).json({ error: 'This round is no longer active.' });
        return;
      }
      const now = Date.now();
      if (activeScans.has(player.id) || now - (lastScan.get(player) ?? 0) < LIVE_SCAN_INTERVAL_MS - 100 || !publicScans()) {
        res.status(429).json({ error: 'Scans are temporarily limited. Try again shortly.' });
        return;
      }
      lastScan.set(player, now);
      activeScans.add(player.id);
      const release = () => {
        activeScans.delete(player.id);
        res.off('finish', release);
        res.off('close', release);
      };
      res.once('finish', release);
      res.once('close', release);
      next();
      return;
    }
    res.status(403).json({ error: 'Use a multiplayer room or open the host link to play solo.' });
  });
}
