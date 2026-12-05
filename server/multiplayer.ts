import { randomBytes, randomInt } from 'node:crypto';
import type { Router } from 'express';
import { racerNames, type RoomFind, type RoomMembership, type RoomPhase, type RoomPlayer, type RoomRound, type RoomRoundUpdate, type RoomState } from '../shared/multiplayer.js';
import { normalizeLabel } from '../shared/geometry.js';
import type { ArClue, ArMatch } from '../shared/types.js';

type Player = RoomPlayer & {
  results: Map<string, RoomRound>;
  matches: Map<string, ArMatch>;
  finds: Map<string, RoomFind>;
  confirmedIds: Set<string>;
};
type Room = {
  code: string;
  expiresAt: number;
  phase: RoomPhase;
  players: Map<string, Player>;
  clues: ArClue[];
  scanPending: boolean;
  startsAt: number;
};

const rooms = new Map<string, Room>();
const roomLifetime = 4 * 60 * 60 * 1000;
const codes = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function findRoom(code: unknown) {
  if (typeof code !== 'string') return;
  const room = rooms.get(code.trim().toUpperCase());
  if (room && room.expiresAt > Date.now()) return room;
}

export function roomMember(code: unknown, token: unknown) {
  if (typeof token !== 'string') return;
  const room = findRoom(code);
  const player = room?.players.get(token);
  if (room && player) return { room, player };
}

export function setRoomClues(room: Room, clues: ArClue[]) {
  room.clues = clues;
  room.phase = 'ready';
}

export function registerMatches(room: Room, player: Player, clueId: string, matches: ArMatch[]) {
  if (room.phase !== 'playing' || Date.now() < room.startsAt || room.clues[player.rounds]?.id !== clueId) return [];
  const used = new Set([...player.finds.values()].map((find) => normalizeLabel(find.label)));
  const registered = matches.filter((match) => !used.has(normalizeLabel(match.label))).map((match) => ({ ...match, id: randomBytes(12).toString('hex') }));
  for (const match of registered) player.matches.set(match.id, match);
  if (player.matches.size > 90) {
    for (const id of player.matches.keys()) {
      player.matches.delete(id);
      if (player.matches.size <= 90) break;
    }
  }
  return registered;
}

function addPlayer(room: Room, name: string, isHost: boolean, requestedAvatar: unknown): RoomMembership {
  const used = new Set([...room.players.values()].map((player) => player.avatar));
  const available = racerNames.findIndex((_, index) => !used.has(index));
  const avatar = typeof requestedAvatar === 'number' && Number.isInteger(requestedAvatar) && racerNames[requestedAvatar]
    ? requestedAvatar : available < 0 ? room.players.size % racerNames.length : available;
  const token = randomBytes(24).toString('hex');
  const id = randomBytes(8).toString('hex');
  room.players.set(token, {
    id, name, avatar, isHost, points: 0, rounds: 0, totalRounds: 0,
    results: new Map(), matches: new Map(), finds: new Map(), confirmedIds: new Set(),
  });
  return { code: room.code, playerId: id, token, isHost };
}

export function registerRoomRoutes(app: Router) {
  app.post('/api/rooms', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 24) : '';
    if (!name) {
      res.status(400).json({ error: 'Enter a player name.' });
      return;
    }
    for (const [code, room] of rooms) {
      if (room.expiresAt <= Date.now()) rooms.delete(code);
    }
    if (rooms.size >= 250) {
      res.status(503).json({ error: 'All rooms are full. Try again later.' });
      return;
    }
    let code: string;
    do {
      code = Array.from({ length: 6 }, () => codes[randomInt(codes.length)]).join('');
    } while (rooms.has(code));
    const room: Room = {
      code, expiresAt: Date.now() + roomLifetime, phase: 'lobby',
      players: new Map(), clues: [], scanPending: false, startsAt: 0,
    };
    rooms.set(code, room);
    res.status(201).json(addPlayer(room, name, true, req.body?.avatar));
  });

  app.post('/api/rooms/:code/join', (req, res) => {
    const room = findRoom(req.params.code);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 24) : '';
    if (!room || !name) {
      res.status(room ? 400 : 404).json({ error: room ? 'Enter a player name.' : 'Room not found or expired.' });
      return;
    }
    if (room.phase === 'playing' || room.players.size >= 12) {
      res.status(409).json({ error: room.phase === 'playing' ? 'This hunt has already started.' : 'This room is full.' });
      return;
    }
    res.json(addPlayer(room, name, false, req.body?.avatar));
  });

  app.get('/api/rooms/:code', (req, res) => {
    const member = roomMember(req.params.code, req.get('X-Room-Token'));
    if (!member) {
      res.status(404).json({ error: 'Room membership expired.' });
      return;
    }
    const { room, player } = member;
    const players = [...room.players.values()]
      .map(({ id, name, avatar, isHost, points, rounds, totalRounds }) => ({ id, name, avatar, isHost, points, rounds, totalRounds }));
    if (room.phase === 'playing') {
      players.sort((a, b) => b.points - a.points || b.rounds - a.rounds || a.name.localeCompare(b.name));
    }
    const state: RoomState = { code: room.code, phase: room.phase, players };
    if (room.phase === 'playing' && req.query.game === '1') {
      state.game = {
        startsInMs: Math.max(0, room.startsAt - Date.now()),
        clues: room.clues, results: [...player.results.values()], finds: [...player.finds.values()],
      };
    }
    res.set('Cache-Control', 'no-store').json(state);
  });

  app.post('/api/rooms/:code/scan', (req, res) => {
    const member = roomMember(req.params.code, req.get('X-Room-Token'));
    if (!member?.player.isHost) {
      res.status(403).json({ error: 'Only the host can scan the room.' });
      return;
    }
    if (member.room.phase === 'ready' || member.room.phase === 'playing') {
      res.status(409).json({ error: 'This room already has a scan.' });
      return;
    }
    member.room.phase = 'scanning';
    res.status(204).end();
  });

  app.post('/api/rooms/:code/start', (req, res) => {
    const member = roomMember(req.params.code, req.get('X-Room-Token'));
    if (!member?.player.isHost) {
      res.status(403).json({ error: 'Only the host can start the hunt.' });
      return;
    }
    const { room } = member;
    if (room.phase === 'playing') {
      res.status(204).end();
      return;
    }
    if (room.phase !== 'ready') {
      res.status(409).json({ error: 'Scan the room before starting the hunt.' });
      return;
    }
    for (const player of room.players.values()) player.totalRounds = room.clues.length;
    // Leave time for the lobby poll so both host and guests can see the full countdown.
    room.startsAt = Date.now() + 4200;
    room.phase = 'playing';
    res.status(204).end();
  });

  app.post('/api/rooms/:code/rounds', (req, res) => {
    const member = roomMember(req.params.code, req.get('X-Room-Token'));
    if (!member) {
      res.status(404).json({ error: 'Room membership expired.' });
      return;
    }
    const { room, player } = member;
    if (Date.now() < room.startsAt) {
      res.status(409).json({ error: 'Wait for the countdown to finish.' });
      return;
    }
    const { clueId, matchId } = req.body ?? {};
    const prior = player.results.get(clueId);
    if (prior) {
      res.json({ ...prior, complete: true } satisfies RoomRoundUpdate);
      return;
    }
    const clue = room.clues[player.rounds];
    const match = typeof matchId === 'string' ? player.matches.get(matchId) : undefined;
    const alreadyConfirmed = typeof matchId === 'string' && player.confirmedIds.has(matchId);
    if (room.phase !== 'playing' || !clue || clue.id !== clueId || (matchId !== null && !match && !alreadyConfirmed)) {
      res.status(409).json({ error: 'This find is no longer available. Scan again.' });
      return;
    }
    if (match && !alreadyConfirmed) {
      const key = normalizeLabel(match.label);
      if (player.finds.has(key)) {
        res.status(409).json({ error: 'That answer already counted. Find a different kind of object.' });
        return;
      }
      player.finds.set(key, { label: match.label, points: match.scoreTier });
      player.confirmedIds.add(match.id);
      player.points += match.scoreTier;
    }
    const finds = [...player.finds.values()];
    const complete = matchId === null || finds.length >= (clue.requiredFinds ?? 1);
    const result: RoomRound = {
      points: finds.reduce((sum, find) => sum + find.points, 0),
      label: finds.map((find) => find.label).join(' + ') || null,
      finds,
    };
    if (complete) {
      player.results.set(clue.id, result);
      player.rounds++;
      player.matches.clear();
      player.finds.clear();
      player.confirmedIds.clear();
    }
    res.json({ ...result, complete } satisfies RoomRoundUpdate);
  });
}
