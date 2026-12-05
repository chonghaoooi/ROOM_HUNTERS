import type { ArClue, ScoreTier } from './types.js';

export const racerNames = ['Fox', 'Capybara', 'Sloth', 'Otter', 'Owl', 'Raccoon', 'Red panda', 'Badger', 'Mouse', 'Corgi'] as const;
export const LIVE_SCAN_INTERVAL_MS = 1050;

export type RoomPhase = 'lobby' | 'scanning' | 'ready' | 'playing';

export interface RoomPlayer {
  id: string;
  name: string;
  avatar?: number;
  isHost: boolean;
  points: number;
  rounds: number;
  totalRounds: number;
}

export interface RoomMembership {
  code: string;
  playerId: string;
  token: string;
  isHost: boolean;
}

export interface RoomFind {
  label: string;
  points: ScoreTier;
}

export interface RoomRound {
  points: number;
  label: string | null;
  finds?: RoomFind[];
}

export interface RoomRoundUpdate extends RoomRound {
  complete: boolean;
}

export interface RoomGame {
  startsInMs?: number;
  clues: ArClue[];
  results: RoomRound[];
  finds?: RoomFind[];
}

export interface RoomState {
  code: string;
  phase: RoomPhase;
  players: RoomPlayer[];
  game?: RoomGame;
}
