import { once } from 'node:events';
import express from 'express';
import { expect, it } from 'vitest';
import { registerMatches, registerRoomRoutes, roomMember, setRoomClues } from '../server/multiplayer';
import type { RoomMembership, RoomRoundUpdate, RoomState } from '../shared/multiplayer';
import type { ArMatch, ArClue } from '../shared/types';

it('banks distinct finds once and advances the race only when a stage ends', async () => {
  const app = express();
  app.use(express.json());
  registerRoomRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server port');
    const base = 'http://127.0.0.1:' + address.port;
    const created = await fetch(base + '/api/rooms', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Casey', avatar: 7 }),
    });
    expect(created.status).toBe(201);
    const member = await created.json() as RoomMembership;
    const stateUrl = base + '/api/rooms/' + member.code;
    const headers = { 'X-Room-Token': member.token, 'Content-Type': 'application/json' };
    const data = roomMember(member.code, member.token);
    if (!data) throw new Error('Missing room');
    const clues: ArClue[] = ['one', 'two', 'three', 'four', 'five'].map((id, index) => ({
      id, text: 'Find a match', examples: 'Clock, Phone', requiredFinds: index === 0 || index === 2 ? 2 : 1,
    }));
    setRoomClues(data.room, clues);
    expect((await fetch(stateUrl + '/start', { method: 'POST', headers })).status).toBe(204);
    const waiting = await (await fetch(stateUrl + '?game=1', { headers })).json() as RoomState;
    expect(waiting.game?.startsInMs).toBeGreaterThan(0);
    expect((await fetch(stateUrl + '/rounds', {
      method: 'POST', headers, body: JSON.stringify({ clueId: 'one', matchId: null }),
    })).status).toBe(409);
    expect((await fetch(stateUrl + '/start', { method: 'POST', headers })).status).toBe(204);
    expect(data.room.startsAt - Date.now()).toBeLessThanOrEqual(waiting.game?.startsInMs ?? 0);
    data.room.startsAt = Date.now() - 1;
    const match = (label: string, scoreTier: ArMatch['scoreTier']): ArMatch => ({
      id: label, label, bounds: { xMin: .1, yMin: .1, xMax: .4, yMax: .4 }, scoreTier, confidence: 1,
    });
    const [clock, duplicate, phone] = registerMatches(data.room, data.player, 'one', [
      match('Clock', 25), match(' clock ', 50), match('Phone', 10),
    ]);
    const post = (clueId: string, matchId: string | null) => fetch(stateUrl + '/rounds', {
      method: 'POST', headers, body: JSON.stringify({ clueId, matchId }),
    });
    const submit = async (clueId: string, matchId: string | null) => {
      const response = await post(clueId, matchId);
      expect(response.status).toBe(200);
      return await response.json() as RoomRoundUpdate;
    };
    const state = async () => await (await fetch(stateUrl + '?game=1', { headers })).json() as RoomState;
    const partial = await submit('one', clock.id);
    expect(partial).toMatchObject({ points: 25, complete: false, finds: [{ label: 'Clock', points: 25 }] });
    expect(await submit('one', clock.id)).toEqual(partial);
    expect((await post('one', duplicate.id)).status).toBe(409);
    expect(registerMatches(data.room, data.player, 'one', [match('Clock', 25)])).toHaveLength(0);
    const midStage = await state();
    expect(midStage.players[0]).toMatchObject({ avatar: 7, rounds: 0, totalRounds: 5, points: 25 });
    expect(midStage.game).toMatchObject({ results: [], finds: partial.finds });
    const complete = await submit('one', phone.id);
    expect(complete).toMatchObject({ points: 35, complete: true, label: 'Clock + Phone' });
    expect(await submit('one', phone.id)).toEqual(complete);
    await submit('two', null);
    const [first] = registerMatches(data.room, data.player, 'three', [match('Poster', 10)]);
    await submit('three', first.id);
    expect(await submit('three', null)).toMatchObject({ complete: true, points: 10, label: 'Poster' });
    expect((await state()).players[0]).toMatchObject({ rounds: 3, points: 45 });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
