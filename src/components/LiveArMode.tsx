import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Check,
  Clock,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import type {
  ApiErrorResponse,
  ArClue,
  ArMatch,
  ArScanResponse,
  NormalizedBounds,
  RoundResult,
} from '../../shared/types';

import { LIVE_SCAN_INTERVAL_MS, type RoomFind, type RoomGame, type RoomMembership, type RoomRoundUpdate } from '../../shared/multiplayer';
import { normalizeLabel } from '../../shared/geometry';
import { playSound } from '../arcadeAudio';
import { SoundToggle } from './ArcadeControls';
import { HuntCountdown, useHuntCountdown } from './HuntCountdown';

type ArRoundResult = Omit<RoundResult, 'points' | 'outcome'> & { points: number; outcome: RoundResult['outcome'] | 'partial' };
import { LiveLeaderboard } from './RoomLobby';
import { captureRoomSweep, captureVideoFrame, listRoomCameras, preferredWideCamera, RoomSweepControls, setWidestZoom } from './RoomSweep';

const historyKey = 'room-hunt-clue-history-v1';

function recentClues(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(historyKey) ?? '[]');
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string').slice(-80) : [];
  } catch {
    return [];
  }
}

function rememberClues(clues: ArClue[]) {
  const used = clues.flatMap((clue) => [clue.text, clue.category ?? clue.text]);
  const history = [...new Set([...recentClues().filter((item) => !used.includes(item)), ...used])].slice(-80);
  try {
    localStorage.setItem(historyKey, JSON.stringify(history));
  } catch {
    // Browsers can disable persistent storage.
  }
}

function restoreResults(game: RoomGame | null): ArRoundResult[] {
  if (!game) return [];
  return game.results.map(({ points, label, finds }, roundIndex) => {
    const clue = game.clues[roundIndex];
    return {
      roundIndex, promptId: clue.id, promptText: clue.text,
      selectedObjectId: null, selectedLabel: label, points,
      outcome: !points ? 'timeout' : finds && finds.length < (clue.requiredFinds ?? 1) ? 'partial' : 'scored',
      bestPossiblePoints: 50, topExampleLabel: clue.examples, elapsedMs: 0,
    };
  });
}

const AR_ROUND_DURATION_SEC = 30;
const REVEAL_DURATION_MS = 1300;

interface LiveArModeProps {
  membership: RoomMembership | null;
  initialGame: RoomGame | null;
  onRoomPrepared: () => void;
  onExitHome: () => void;
  onSwitchToSample: () => void;
}

interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Projects normalized [0..1] video-frame bounds into viewport pixel coordinates,
 * accurately accounting for CSS `object-fit: cover` cropping on mobile screens.
 */
export function projectBoundsToCoverViewport(
  bounds: NormalizedBounds,
  videoW: number,
  videoH: number,
  viewW: number,
  viewH: number
): ScreenRect {
  if (videoW <= 0 || videoH <= 0 || viewW <= 0 || viewH <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  const scale = Math.max(viewW / videoW, viewH / videoH);
  const renderedW = videoW * scale;
  const renderedH = videoH * scale;
  const offsetX = (viewW - renderedW) / 2;
  const offsetY = (viewH - renderedH) / 2;

  return {
    left: offsetX + bounds.xMin * renderedW,
    top: offsetY + bounds.yMin * renderedH,
    width: (bounds.xMax - bounds.xMin) * renderedW,
    height: (bounds.yMax - bounds.yMin) * renderedH,
  };
}

function tierBadgeText(points: number, outcome: ArRoundResult['outcome']): string {
  if (outcome === 'timeout') return "Time's up!";
  if (outcome === 'partial') return 'One find banked';
  if (points >= 50) return 'Rare find!';
  if (points >= 25) return 'Clever find!';
  return 'Find confirmed';
}

export function LiveArMode({ membership, initialGame, onRoomPrepared, onExitHome, onSwitchToSample }: LiveArModeProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scoreRef = useRef<HTMLSpanElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'error'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [sweepError, setSweepError] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [lens, setLens] = useState('Rear camera');
  const [clues, setClues] = useState(() => initialGame?.clues ?? []);
  const [scoreError, setScoreError] = useState<{ match: ArMatch | null; message: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const cameraRequest = useRef(0);
  const sweepAbort = useRef<AbortController | null>(null);
  const scoreAbort = useRef<AbortController | null>(null);

  const [roundIndex, setRoundIndex] = useState(() => initialGame?.results.length ?? 0);
  const [timeLeftMs, setTimeLeftMs] = useState(AR_ROUND_DURATION_SEC * 1000);
  const [results, setResults] = useState(() => restoreResults(initialGame));
  const [finds, setFinds] = useState<RoomFind[]>(() => initialGame?.finds ?? []);
  const [scorePop, setScorePop] = useState<{ id: string; points: number; x: number; y: number; dx: number; dy: number } | null>(null);
  const resumedComplete = !!initialGame && initialGame.results.length >= initialGame.clues.length;
  const [finished, setFinished] = useState(resumedComplete);
  const countdown = useHuntCountdown(initialGame && !initialGame.results.length ? initialGame.startsInMs : undefined);
  const { cue, deadline, waiting } = countdown;

  const [isScanning, setIsScanning] = useState(false);
  const [matches, setMatches] = useState<ArMatch[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [revealResult, setRevealResult] = useState<ArRoundResult | null>(null);
  const [viewportSize, setViewportSize] = useState({ w: 1, h: 1 });

  const roundLockedRef = useRef(false);
  const roundStartedAtRef = useRef(performance.now());
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const revealTimeoutRef = useRef<number | null>(null);
  const lastScanStartedRef = useRef(-Infinity);
  const countdownAtRef = useRef(AR_ROUND_DURATION_SEC);
  const readyOnceRef = useRef(false);

  const currentClue = clues[roundIndex];
  const selectedMatch = matches[selectedIdx] ?? null;
  const completedScore = results.reduce((sum, r) => sum + r.points, 0);
  const totalScore = completedScore + finds.reduce((sum, find) => sum + find.points, 0);
  const requiredFinds = currentClue?.requiredFinds ?? 1;

  const stopCamera = useCallback(() => {
    cameraRequest.current++;
    scoreAbort.current?.abort();
    scoreAbort.current = null;
    sweepAbort.current?.abort();
    sweepAbort.current = null;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  }, []);

  const startCamera = useCallback(async (requestedDevice?: string) => {
    stopCamera();
    const request = cameraRequest.current;
    setCameraState('starting');
    setCameraError(null);

    if (!window.isSecureContext) {
      setCameraState('error');
      setCameraError(
        'Live AR camera requires HTTPS. Open this app via your Tailscale HTTPS link (https://...) on your phone.'
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('error');
      setCameraError(
        'Camera access is not available in this browser. Try Safari on iPhone or Chrome on Android, or play the sample room.'
      );
      return;
    }

    try {
      const requested = requestedDevice
        ? { deviceId: { exact: requestedDevice } }
        : { facingMode: { ideal: 'environment' } };
      let stream = await navigator.mediaDevices.getUserMedia({
        video: { ...requested, width: { ideal: 1280 } }, audio: false,
      });
      if (request !== cameraRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const current = stream.getVideoTracks()[0]?.getSettings().deviceId;
      const choices = await listRoomCameras(current).catch(() => []);
      const wide = requestedDevice ? undefined : preferredWideCamera(choices);
      if (request !== cameraRequest.current) return;
      if (wide && wide.deviceId !== current) {
        stream.getTracks().forEach((track) => track.stop());
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: wide.deviceId }, width: { ideal: 1280 } }, audio: false,
          });
        } catch {
          if (request !== cameraRequest.current) return;
          stream = await navigator.mediaDevices.getUserMedia({ video: requested, audio: false });
        }
      }
      if (request !== cameraRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const zoom = await setWidestZoom(stream);
      const video = videoRef.current;
      if (request !== cameraRequest.current || !video) return;
      video.srcObject = stream;
      await video.play();
      if (request !== cameraRequest.current) return;
      const track = stream.getVideoTracks()[0];
      const activeId = track?.getSettings().deviceId ?? requestedDevice ?? '';
      const activeLens = zoom !== undefined && zoom < 1
        ? zoom.toFixed(1) + '× wide view'
        : choices.find((camera) => camera.deviceId === activeId)?.label || 'Rear camera';
      setCameras(choices);
      setDeviceId(activeId);
      setLens(activeLens);
      roundStartedAtRef.current = performance.now();
      setCameraState('ready');
    } catch (err) {
      if (request !== cameraRequest.current) return;
      stopCamera();
      const msg =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow rear camera access in your browser settings and tap Retry, or play the sample room.'
          : 'Could not start the rear camera. Make sure no other app is using it, or play the sample room.';
      setCameraState('error');
      setCameraError(msg);
    }
  }, [stopCamera]);

  // Mount camera & viewport resize observer
  useEffect(() => {
    if (resumedComplete) return;
    const start = window.requestAnimationFrame(() => void startCamera());

    const updateSize = () => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (rect) setViewportSize({ w: rect.width, h: rect.height });
    };
    updateSize();
    window.addEventListener('resize', updateSize);

    return () => {
      window.cancelAnimationFrame(start);
      window.removeEventListener('resize', updateSize);
      if (revealTimeoutRef.current !== null) window.clearTimeout(revealTimeoutRef.current);
      stopCamera();
    };
  }, [resumedComplete, startCamera, stopCamera]);

  useEffect(() => {
    if (initialGame) rememberClues(initialGame.clues);
  }, [initialGame]);

  const startRound = useCallback((nextIndex: number) => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    inFlightRef.current = false;
    roundLockedRef.current = false;
    roundStartedAtRef.current = performance.now();
    countdownAtRef.current = AR_ROUND_DURATION_SEC;
    setRoundIndex(nextIndex);
    setFinds([]);
    setScorePop(null);
    setTimeLeftMs(AR_ROUND_DURATION_SEC * 1000);
    setMatches([]);
    setSelectedIdx(0);
    setRevealResult(null);
    setIsScanning(false);
    setScoreError(null);
  }, []);

  const advanceAfterReveal = useCallback(
    (completedIdx: number) => {
      if (revealTimeoutRef.current !== null) {
        window.clearTimeout(revealTimeoutRef.current);
        revealTimeoutRef.current = null;
      }
      if (completedIdx + 1 >= clues.length) {
        setRevealResult(null);
        setFinished(true);
        playSound('finish');
        stopCamera();
      } else {
        startRound(completedIdx + 1);
      }
    },
    [clues.length, startRound, stopCamera]
  );

  const commitRound = useCallback(
    async (confirmedMatch: ArMatch | null) => {
      if (roundLockedRef.current || !currentClue) return;
      roundLockedRef.current = true;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }

      const elapsedMs = Math.max(0, Math.round(performance.now() - roundStartedAtRef.current));
      let nextFinds = finds;
      if (confirmedMatch) nextFinds = [...finds, { label: confirmedMatch.label, points: confirmedMatch.scoreTier }];
      let complete = !confirmedMatch || nextFinds.length >= requiredFinds;
      if (membership) {
        setSubmitting(true);
        setScoreError(null);
        const controller = new AbortController();
        scoreAbort.current = controller;
        const timeout = window.setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch('/api/rooms/' + membership.code + '/rounds', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Room-Token': membership.token },
            body: JSON.stringify({ clueId: currentClue.id, matchId: confirmedMatch?.id ?? null }),
            signal: controller.signal,
          });
          const body = await res.json() as RoomRoundUpdate & { error?: string };
          if (!res.ok) throw new Error(body.error ?? 'Could not save the score.');
          if (scoreAbort.current !== controller) return;
          nextFinds = body.finds ?? nextFinds;
          complete = body.complete ?? true;
        } catch (error) {
          if (scoreAbort.current !== controller) return;
          roundLockedRef.current = false;
          const message = controller.signal.aborted ? 'Saving took too long. Try again.' :
            error instanceof Error ? error.message : 'Could not save the score.';
          setScoreError({ match: confirmedMatch, message });
          return;
        } finally {
          window.clearTimeout(timeout);
          if (scoreAbort.current === controller) {
            scoreAbort.current = null;
            setSubmitting(false);
          }
        }
      }
      if (confirmedMatch) {
        const viewport = stageRef.current?.getBoundingClientRect();
        const rect = projectBoundsToCoverViewport(confirmedMatch.bounds, videoRef.current?.videoWidth ?? 0,
          videoRef.current?.videoHeight ?? 0, viewport?.width ?? 1, viewport?.height ?? 1);
        const x = Math.max(20, Math.min((viewport?.width ?? 40) - 20, rect.left + rect.width / 2));
        const y = Math.max(90, Math.min((viewport?.height ?? 180) - 60, rect.top + rect.height / 2));
        const target = scoreRef.current?.getBoundingClientRect();
        setScorePop({ id: confirmedMatch.id, points: confirmedMatch.scoreTier, x, y,
          dx: target && viewport ? target.left + target.width / 2 - viewport.left - x : 0,
          dy: target && viewport ? target.top + target.height / 2 - viewport.top - y : -68 });
        playSound(confirmedMatch.scoreTier === 50 ? 'rare' : 'find');
      } else {
        playSound('timeout');
      }
      const points = nextFinds.reduce((sum, find) => sum + find.points, 0);
      setIsScanning(false);
      inFlightRef.current = false;
      if (!complete) {
        const counted = new Set(nextFinds.map((find) => normalizeLabel(find.label)));
        setFinds(nextFinds);
        setMatches((previous) => previous.filter((match) => !counted.has(normalizeLabel(match.label))));
        setSelectedIdx(0);
        roundLockedRef.current = false;
        return;
      }
      setFinds([]);
      const roundResult: ArRoundResult = {
        roundIndex,
        promptId: currentClue.id,
        promptText: currentClue.text,
        selectedObjectId: confirmedMatch?.id ?? null,
        selectedLabel: nextFinds.map((find) => find.label).join(' + ') || null,
        points,
        outcome: confirmedMatch ? 'scored' : points ? 'partial' : 'timeout',
        bestPossiblePoints: 50,
        topExampleLabel: currentClue.examples,
        elapsedMs,
      };

      setResults((prev) => [...prev, roundResult]);
      setMatches([]);
      setSelectedIdx(0);
      setIsScanning(false);
      setRevealResult(roundResult);

      const capturedIndex = roundIndex;
      revealTimeoutRef.current = window.setTimeout(() => {
        advanceAfterReveal(capturedIndex);
      }, REVEAL_DURATION_MS);
    },
    [advanceAfterReveal, currentClue, finds, membership, requiredFinds, roundIndex]
  );

  // Round countdown timer
  useEffect(() => {
    if (cameraState !== 'ready' || !currentClue || finished || waiting || revealResult !== null || aiError || scoreError || submitting) return;

    if (!readyOnceRef.current) {
      roundStartedAtRef.current = performance.now();
      readyOnceRef.current = true;
    }
    roundStartedAtRef.current = Math.max(roundStartedAtRef.current, deadline);
    const durationMs = AR_ROUND_DURATION_SEC * 1000;
    const tick = window.setInterval(() => {
      const elapsed = performance.now() - roundStartedAtRef.current;
      const remaining = Math.max(0, durationMs - elapsed);
      setTimeLeftMs(remaining);
      const second = Math.ceil(remaining / 1000);
      if (second >= 1 && second <= 5 && countdownAtRef.current !== second) playSound('tick');
      countdownAtRef.current = second;
      if (remaining <= 0) {
        window.clearInterval(tick);
        void commitRound(null);
      }
    }, 100);

    return () => window.clearInterval(tick);
  }, [cameraState, currentClue, finished, revealResult, aiError, scoreError, submitting, commitRound, deadline, waiting]);

  // Capture a compact JPEG frame and send to /api/ar/scan
  const scanCurrentFrame = useCallback(async () => {
    if (
      cameraState !== 'ready' ||
      finished ||
      waiting ||
      revealResult !== null ||
      roundLockedRef.current ||
      inFlightRef.current ||
      performance.now() - lastScanStartedRef.current < LIVE_SCAN_INTERVAL_MS ||
      !currentClue ||
      aiError
    ) {
      return;
    }

    const canvas = captureCanvasRef.current ??= document.createElement('canvas');
    const base64 = captureVideoFrame(videoRef.current, canvas, 576, 0.67);
    if (!base64 || scoreError || submitting) return;
    lastScanStartedRef.current = performance.now();
    inFlightRef.current = true;
    setIsScanning(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/ar/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(membership && { 'X-Room-Token': membership.token }) },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType: 'image/jpeg',
          clue: currentClue.text,
          code: membership?.code,
          clueId: currentClue.id,
          ...(!membership && { excludedLabels: finds.map((find) => find.label) }),
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as ApiErrorResponse | null;
        if (abortRef.current === controller && errBody?.code === 'AI_UNAVAILABLE') {
          setAiError(errBody.error);
        }
        return;
      }

      const data = (await res.json()) as ArScanResponse;
      if (abortRef.current === controller && !roundLockedRef.current && Array.isArray(data.matches)) {
        const counted = new Set(finds.map((find) => normalizeLabel(find.label)));
        const eligible = data.matches.filter((match) => !counted.has(normalizeLabel(match.label)));
        if (eligible.length > 0) {
          playSound('lock');
          setMatches(eligible);
          setSelectedIdx(0);
        } else {
          setMatches([]);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        inFlightRef.current = false;
        setIsScanning(false);
      }
    }
  }, [aiError, cameraState, currentClue, finds, finished, membership, revealResult, scoreError, submitting, waiting]);

  // Periodic live auto-scan loop
  useEffect(() => {
    if (cameraState !== 'ready' || !currentClue || finished || waiting || revealResult !== null || aiError || scoreError || submitting || matches.length) return;
    let active = true;
    let timer: number;
    async function run() {
      await scanCurrentFrame();
      if (active) {
        const remaining = LIVE_SCAN_INTERVAL_MS - (performance.now() - lastScanStartedRef.current);
        timer = window.setTimeout(() => void run(), Math.max(150, remaining));
      }
    }
    timer = window.setTimeout(() => void run(), Math.max(150, LIVE_SCAN_INTERVAL_MS - (performance.now() - lastScanStartedRef.current)));
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [cameraState, currentClue, finished, revealResult, aiError, scoreError, submitting, matches.length, scanCurrentFrame, waiting]);

  const handleRestartAr = () => {
    setResults([]);
    setClues([]);
    setSweepError(null);
    setFinished(false);
    setAiError(null);
    startRound(0);
  };

  async function prepareSweep(onProgress: (count: number) => void) {
    const controller = new AbortController();
    sweepAbort.current = controller;
    const canvas = document.createElement('canvas');
    const previous = recentClues();
    setSweepError(null);
    let timeout: number | undefined;
    try {
      const frames = await captureRoomSweep(() => captureVideoFrame(videoRef.current, canvas, 640), onProgress, controller.signal);
      timeout = window.setTimeout(() => controller.abort(), 70000);
      const res = await fetch('/api/ar/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(membership && { 'X-Room-Token': membership.token }) },
        body: JSON.stringify({ frames, previous, code: membership?.code }),
        signal: controller.signal,
      });
      const body = await res.json() as { clues?: ArClue[]; prepared?: boolean; error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Could not generate room clues.');
      if (sweepAbort.current !== controller) return;
      if (membership && body.prepared) {
        onRoomPrepared();
        return;
      }
      if (!body.clues?.length) throw new Error('Could not generate room clues.');
      rememberClues(body.clues);
      startRound(0);
      setClues(body.clues);
      countdown.begin();
    } catch (error) {
      if (sweepAbort.current === controller) {
        setSweepError(controller.signal.aborted ? 'Clue generation took too long. Try another sweep.' :
          error instanceof Error ? error.message : 'The room scan failed.');
      }
    } finally {
      window.clearTimeout(timeout);
      if (sweepAbort.current === controller) sweepAbort.current = null;
    }
  }

  useEffect(() => {
    if (!finished && !clues.length && !streamRef.current && cameraState === 'ready') {
      void startCamera();
    }
  }, [cameraState, clues.length, finished, startCamera]);

  // ---------- FINISHED SUMMARY ----------
  if (finished) {
    return (
      <main className="page-shell">
        <section className="card">
          <div className="card-top"><div className="brand-pill"><Trophy size={14} /> Race complete</div><SoundToggle /></div>
          <div className="summary-total">
            <div className="summary-score">{totalScore}</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              Total points across {results.length} live rounds
            </div>
          </div>

          <div className="summary-list">
            {results.map((r) => (
              <div key={r.promptId} className="summary-row">
                <div>
                  <div className="summary-row-prompt">{r.promptText}</div>
                  <div className="summary-row-item">
                    {r.outcome === 'timeout' ? 'Timed out' : r.selectedLabel}{r.outcome === 'partial' && ' (one find banked)'}
                  </div>
                </div>
                <div
                  className="summary-row-pts"
                  style={{
                    color:
                      r.points >= 50
                        ? 'var(--tier-50)'
                        : r.points === 25
                          ? 'var(--tier-25)'
                          : r.points === 10
                            ? 'var(--tier-10)'
                            : 'var(--danger)',
                  }}
                >
                  +{r.points}
                </div>
              </div>
            ))}
          </div>

          {membership && <LiveLeaderboard membership={membership} />}
          <div className="stack">
            {!membership && <button type="button" className="btn btn-primary" onClick={handleRestartAr}>
              <RotateCcw size={18} /> Play Live AR Again
            </button>}
            <button type="button" className="btn btn-secondary" onClick={onSwitchToSample}>
              <Sparkles size={18} /> Try Sample Room
            </button>
            <button type="button" className="btn btn-ghost" onClick={onExitHome}>
              Back to Home
            </button>
          </div>
        </section>
      </main>
    );
  }

  // ---------- CAMERA OR AI ERROR ----------
  if (cameraState === 'error' || aiError) {
    return (
      <main className="page-shell">
        <section className="card">
          <div className="alert-box" role="alert">
            <h2>{aiError ? 'Live AR AI Not Configured' : 'Camera Unavailable'}</h2>
            <p>{aiError ?? cameraError}</p>
          </div>
          <div className="stack">
            {!aiError && (
              <button type="button" className="btn btn-primary" onClick={() => void startCamera()}>
                <RefreshCw size={18} /> Retry Rear Camera
              </button>
            )}
            <button type="button" className="btn btn-success" onClick={onSwitchToSample}>
              <Sparkles size={18} /> Play Sample Room
            </button>
            <button type="button" className="btn btn-ghost" onClick={onExitHome}>
              Back to Home
            </button>
          </div>
        </section>
      </main>
    );
  }

  const videoW = videoRef.current?.videoWidth ?? 0;
  const videoH = videoRef.current?.videoHeight ?? 0;
  const secondsText = (timeLeftMs / 1000).toFixed(1);
  const pct = Math.max(0, Math.min(100, (timeLeftMs / (AR_ROUND_DURATION_SEC * 1000)) * 100));
  const isUrgent = timeLeftMs <= 5000;

  return (
    <div ref={stageRef} className="hunt-stage ar-stage">
      <video
        ref={videoRef}
        className={currentClue ? "ar-video" : "ar-video ar-video-sweep"}
        playsInline
        muted
        autoPlay
        onClick={() => { if (!matches.length) void scanCurrentFrame(); }}
      />

      {!currentClue ? (
        <RoomSweepControls cameraState={cameraState} cameras={cameras} deviceId={deviceId} lens={lens}
          onCameraChange={(id) => void startCamera(id)} onSweep={prepareSweep}
          onExit={onExitHome} error={sweepError} />
      ) : (
        <>
          {/* Live AR match bounding boxes overlaid on the rear camera feed */}
          <div className="ar-overlay-layer">
            {matches.map((match, idx) => {
              const rect = projectBoundsToCoverViewport(
                match.bounds,
                videoW,
                videoH,
                viewportSize.w,
                viewportSize.h
              );
              const isSelected = idx === selectedIdx;
              return (
                <button
                  key={match.id}
                  type="button"
                  className={`ar-box ${isSelected ? 'selected' : ''}`}
                  style={{
                    left: `${rect.left}px`,
                    top: `${rect.top}px`,
                    width: `${rect.width}px`,
                    height: `${rect.height}px`,
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedIdx(idx);
                  }}
                >
                  <span className="ar-box-label">{match.label}</span>
                  <span className="ar-corner tl" />
                  <span className="ar-corner tr" />
                  <span className="ar-corner bl" />
                  <span className="ar-corner br" />
                </button>
              );
            })}

            {matches.length === 0 && cameraState === 'ready' && !revealResult && (
              <div className={`ar-reticle ${isScanning ? 'scanning' : ''}`} />
            )}
          </div>

          {scorePop && <div key={scorePop.id} className={'score-pop' + (scorePop.points === 50 ? ' rare' : '')} aria-hidden="true"
            style={{ left: scorePop.x, top: scorePop.y, '--score-dx': scorePop.dx + 'px', '--score-dy': scorePop.dy + 'px' } as CSSProperties}
            onAnimationEnd={(event) => { if (event.target === event.currentTarget) setScorePop(null); }}>+{scorePop.points}</div>}

          {/* Top HUD */}
          <HuntCountdown cue={cue} />
          <header className="hud-top" inert={waiting}>
            <div className="hud-meta">
              <button
                type="button"
                className="hud-pill"
                onClick={() => {
                  stopCamera();
                  onExitHome();
                }}
                aria-label="Exit AR mode"
              >
                <X size={14} /> Exit
              </button>
              <span className={`hud-pill hud-timer ${isUrgent ? 'urgent' : ''}`}>
                <Clock size={14} /> {secondsText}s
              </span>
              <span ref={scoreRef} className="hud-pill">
                <Trophy size={14} /> {totalScore} pts
              </span>
              <SoundToggle />
            </div>

            <div className="prompt-banner">
              <div className="prompt-kicker">
                AR Round {roundIndex + 1} / {clues.length} ·{' '}
                {matches.length > 0
                  ? 'Match spotted!'
                  : isScanning
                    ? 'Scanning live view…'
                    : 'Point camera around room'}
              </div>
              <h1 className="prompt-text">{currentClue.text}</h1>
              {requiredFinds === 2 && <div className="find-tracker" role="status">
                {[0, 1].map((slot) => <span key={slot} className={slot < finds.length ? 'found' : ''} aria-hidden="true" />)}
                {finds.length}/2 finds · Confirm two different kinds of objects
              </div>}
              <div className="timer-bar-track" aria-hidden="true">
                <div
                  className={`timer-bar-fill ${isUrgent ? 'urgent' : ''}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
            {membership && <LiveLeaderboard membership={membership} inGame />}
          </header>

          {/* Bottom Controls */}
          {!revealResult && <footer className="hud-bottom" inert={waiting}>
            {scoreError ? (
              <div className="selection-sheet">
                <p role="alert">{scoreError.message}</p>
                <button className="btn btn-primary" onClick={() => void commitRound(scoreError.match)}>Retry Score</button>
              </div>
            ) : cameraState === 'starting' ? (
              <div className="hint-bar">Starting rear camera…</div>
            ) : selectedMatch ? (
              <div className="selection-sheet">
                <div className="selection-header">
                  <div>
                    <div className="selection-sub">
                      Recognized in view{selectedMatch.reason ? ` · ${selectedMatch.reason}` : ''}
                    </div>
                    <div className="selection-name">{selectedMatch.label}</div>
                  </div>
                  <span className="hud-pill" style={{ pointerEvents: 'none' }}>
                    AR Match
                  </span>
                </div>

                {matches.length > 1 && (
                  <div className="overlap-switcher" aria-label="Recognized matches">
                    {matches.map((m, idx) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`overlap-chip ${idx === selectedIdx ? 'active' : ''}`}
                        onClick={() => setSelectedIdx(idx)}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="selection-actions">
                  <button
                    type="button"
                    className="btn-clear"
                    onClick={() => {
                      setMatches([]);
                      setSelectedIdx(0);
                    }}
                  >
                    Keep looking
                  </button>
                  <button
                    type="button"
                    className="btn btn-success"
                    style={{ minHeight: 48 }}
                    disabled={submitting}
                    onClick={() => void commitRound(selectedMatch)}
                  >
                    <Check size={18} /> {submitting ? 'Saving…' : 'Confirm Find'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="ar-bottom-bar">
                <button
                  type="button"
                  className="btn btn-primary ar-scan-btn"
                  onClick={() => void scanCurrentFrame()}
                  disabled={isScanning}
                >
                  <ScanLine size={18} /> {isScanning ? 'Scanning…' : 'Scan Now'}
                </button>
              </div>
            )}
          </footer>}

          {/* Round Reveal Overlay */}
          {revealResult && (
            <div
              className="reveal-overlay"
              role="status"
            >
              <div className="reveal-card">
                <span className="reveal-badge">
                  {tierBadgeText(revealResult.points, revealResult.outcome)}
                </span>
                <div className={`reveal-points pts-${revealResult.points}`}>
                  +{revealResult.points}
                </div>
                <p style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 700 }}>
                  {revealResult.selectedLabel ?? 'No match confirmed'}
                </p>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
                  Running total: <strong style={{ color: 'var(--text)' }}>{totalScore} pts</strong>
                </p>
                <button type="button" className="btn btn-ghost" onClick={() => advanceAfterReveal(revealResult.roundIndex)}>
                  {roundIndex + 1 === clues.length ? 'View Results' : 'Next Stage'}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
