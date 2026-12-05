import type { CSSProperties } from 'react';
import type { RoomPlayer } from '../../shared/multiplayer';
import { ROUND_COUNT } from '../../shared/types';
import { RacerAvatar } from './ArcadeControls';

export function RaceTrack({ players, playerId, inGame, status }: {
  players: RoomPlayer[];
  playerId: string;
  inGame: boolean;
  status: string;
}) {
  const complete = players.length > 0 && players.every((player) => player.totalRounds > 0 && player.rounds >= player.totalRounds);
  const racers = players.map((player) => {
    const total = player.totalRounds || ROUND_COUNT;
    return { player, total, progress: Math.min(1, player.rounds / total) };
  }).sort((a, b) => a.progress - b.progress || a.player.id.localeCompare(b.player.id));

  return (
    <section className="live-board" aria-label="Live leaderboard">
      <div className="race-track">
        <span className="race-segments" aria-hidden="true" />
        <span className="race-finish" aria-hidden="true" />
        <div className="race-distance" style={{ '--race-count': racers.length } as CSSProperties}>
          {racers.map(({ player, total, progress }, index) => {
            const isYou = player.id === playerId;
            const name = isYou ? player.name + ' (you)' : player.name;
            const result = `${player.rounds}/${total} stages · ${player.points} pts`;
            return (
              <span key={player.id} className={isYou ? 'race-marker race-you' : 'race-marker'}
                role="progressbar" aria-label={name + ' stages completed'} aria-valuemin={0}
                aria-valuemax={total} aria-valuenow={player.rounds} aria-valuetext={result}
                title={name + ' · ' + result}
                style={{ '--race-progress': progress, '--race-index': index } as CSSProperties}>
                <RacerAvatar index={player.avatar} />
              </span>
            );
          })}
        </div>
        {status && <span className={racers.length ? 'race-status race-status-hidden' : 'race-status'} role="status">{status}</span>}
      </div>
      {complete && !inGame && (
        <div className="race-podium" aria-label="Final standings">
          {players.slice(0, 3).map((player, index) => {
            const rank = players.findIndex((other) => other.points === player.points && other.rounds === player.rounds) + 1;
            return (
              <div key={player.id} className={`podium-place place-${rank}`} style={{ '--place-index': index } as CSSProperties}>
                <strong>#{rank}</strong>
                <RacerAvatar index={player.avatar} />
                <span>{player.name}</span><small>{player.points} pts</small>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
