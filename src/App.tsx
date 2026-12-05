import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Clock,
  Compass,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trophy,
  Upload,
  Users,
} from 'lucide-react';
import { hitTestObjects } from '../shared/geometry';
import { evaluateSubmission } from '../shared/validation';
import type {
  ApiErrorResponse,
  DetectedObject,
  PreparedSession,
  RoundResult,
} from '../shared/types';
import { PanoramaViewer } from './components/PanoramaViewer';
import { LiveArMode } from './components/LiveArMode';
import { RoomLobby } from './components/RoomLobby';
import { RacerAvatar, SoundToggle } from './components/ArcadeControls';
import { HuntCountdown, useHuntCountdown } from './components/HuntCountdown';
import type { RoomGame, RoomMembership } from '../shared/multiplayer';

type ScreenState = 'landing' | 'analyzing' | 'error' | 'ready' | 'playing' | 'finished' | 'ar' | 'lobby';

const ANALYZE_STEPS = [
  'Uploading panorama safely…',
  'Detecting visible objects…',
  'Generating 5 category prompts…',
  'Validating bounds & score tiers…',
];

const REVEAL_DURATION_MS = 2300;

function tierDescriptor(points: 0 | 10 | 25 | 50, outcome: RoundResult['outcome']): string {
  if (outcome === 'timeout') return "Time's up!";
  if (outcome === 'mismatch') return "Doesn't fit this prompt";
  if (points === 50) return 'Uncommon find! (+50)';
  if (points === 25) return 'Clever spot! (+25)';
  return 'Obvious pick (+10)';
}

const roomSessionKey = 'room-hunt-membership';

function restoreRoom(code: string): RoomMembership | null {
  if (!code) return null;
  try {
    const member: RoomMembership | null = JSON.parse(sessionStorage.getItem(roomSessionKey) ?? 'null');
    return member?.code === code && typeof member.token === 'string' ? member : null;
  } catch {
    return null;
  }
}

export function App() {
  const [inviteCode, setInviteCode] = useState(() => new URLSearchParams(window.location.search).get('room')?.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) ?? '');
  const [screen, setScreen] = useState<ScreenState>(inviteCode ? 'lobby' : 'landing');
  const [membership, setMembership] = useState(() => restoreRoom(inviteCode));
  const [roomGame, setRoomGame] = useState<RoomGame | null>(null);
  const [session, setSession] = useState<PreparedSession | null>(null);
  const [analyzeStep, setAnalyzeStep] = useState(0);
  const [errorInfo, setErrorInfo] = useState<{ title: string; message: string; canRetry: boolean } | null>(null);
  const lastUploadedFileRef = useRef<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [hostAccess, setHostAccess] = useState<'idle' | 'authorizing' | 'denied'>(() =>
    new URLSearchParams(window.location.hash.slice(1)).has('host') ? 'authorizing' : 'idle',
  );

  useEffect(() => {
    const url = new URL(window.location.href);
    const key = new URLSearchParams(url.hash.slice(1)).get('host');
    if (!key) return;
    let active = true;
    void fetch('/api/host-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    }).then((response) => {
      if (!active) return;
      url.hash = '';
      window.history.replaceState(null, '', url);
      setHostAccess(response.ok ? 'idle' : 'denied');
    }).catch(() => {
      if (active) setHostAccess('denied');
    });
    return () => { active = false; };
  }, []);

  // Gameplay state
  const [roundIndex, setRoundIndex] = useState(0);
  const [timeLeftMs, setTimeLeftMs] = useState(20000);
  const [results, setResults] = useState<RoundResult[]>([]);
  const [tapMatches, setTapMatches] = useState<DetectedObject[]>([]);
  const [selectedMatchIdx, setSelectedMatchIdx] = useState(0);
  const [missedToast, setMissedToast] = useState(false);
  const [revealResult, setRevealResult] = useState<RoundResult | null>(null);
  const countdown = useHuntCountdown();
  const { cue, deadline, waiting } = countdown;

  // Guard against double-submission on the same round
  const roundLockedRef = useRef(false);
  const roundStartedAtRef = useRef(0);
  const revealTimeoutRef = useRef<number | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);

  const selectedObject = tapMatches[selectedMatchIdx] ?? null;
  const totalScore = results.reduce((sum, r) => sum + r.points, 0);
  const currentPrompt = session?.prompts[roundIndex] ?? null;

  // Cleanup ephemeral uploaded session on backend when finished or leaving
  const cleanupUploadedSession = useCallback((target: PreparedSession | null) => {
    if (!target || target.isSample) return;
    fetch(`/api/sessions/${target.sessionId}`, {
      method: 'DELETE',
      keepalive: true,
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const onBeforeUnload = () => {
      if (session && !session.isSample) {
        fetch(`/api/sessions/${session.sessionId}`, {
          method: 'DELETE',
          keepalive: true,
        }).catch(() => {});
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [session]);

  // Animate progress steps while analyzing
  useEffect(() => {
    if (screen !== 'analyzing') return;
    setAnalyzeStep(0);
    const id = window.setInterval(() => {
      setAnalyzeStep((prev) => (prev < ANALYZE_STEPS.length - 1 ? prev + 1 : prev));
    }, 1100);
    return () => window.clearInterval(id);
  }, [screen]);

  const startRound = useCallback(
    (nextIndex: number, durationSec: number) => {
      roundLockedRef.current = false;
      roundStartedAtRef.current = performance.now();
      setRoundIndex(nextIndex);
      setTimeLeftMs(durationSec * 1000);
      setTapMatches([]);
      setSelectedMatchIdx(0);
      setMissedToast(false);
      setRevealResult(null);
    },
    []
  );

  const advanceAfterReveal = useCallback(
    (completedRoundIndex: number, currentSession: PreparedSession) => {
      if (revealTimeoutRef.current !== null) {
        window.clearTimeout(revealTimeoutRef.current);
        revealTimeoutRef.current = null;
      }
      if (completedRoundIndex + 1 >= currentSession.prompts.length) {
        setRevealResult(null);
        setScreen('finished');
        cleanupUploadedSession(currentSession);
      } else {
        startRound(completedRoundIndex + 1, currentSession.roundDurationSec);
      }
    },
    [cleanupUploadedSession, startRound]
  );

  const commitRound = useCallback(
    (objectId: string | null) => {
      if (!session || !currentPrompt || roundLockedRef.current) return;
      roundLockedRef.current = true;

      const evalRes = evaluateSubmission(currentPrompt, session.objects, objectId);
      const elapsedMs = Math.max(0, Math.round(performance.now() - roundStartedAtRef.current));

      const roundResult: RoundResult = {
        roundIndex,
        promptId: currentPrompt.id,
        promptText: currentPrompt.text,
        selectedObjectId: objectId,
        selectedLabel: evalRes.selectedLabel,
        points: evalRes.points,
        outcome: evalRes.outcome,
        bestPossiblePoints: evalRes.bestPossiblePoints,
        topExampleLabel: evalRes.topExampleLabel,
        elapsedMs,
      };

      setResults((prev) => [...prev, roundResult]);
      setTapMatches([]);
      setSelectedMatchIdx(0);
      setMissedToast(false);
      setRevealResult(roundResult);

      const capturedIndex = roundIndex;
      const capturedSession = session;
      revealTimeoutRef.current = window.setTimeout(() => {
        advanceAfterReveal(capturedIndex, capturedSession);
      }, REVEAL_DURATION_MS);
    },
    [advanceAfterReveal, currentPrompt, roundIndex, session]
  );

  // Round countdown timer
  useEffect(() => {
    if (screen !== 'playing' || !session || waiting || revealResult !== null) return;

    roundStartedAtRef.current = Math.max(roundStartedAtRef.current, deadline);
    const durationMs = session.roundDurationSec * 1000;
    const tick = window.setInterval(() => {
      const elapsed = performance.now() - roundStartedAtRef.current;
      const remaining = Math.max(0, durationMs - elapsed);
      setTimeLeftMs(remaining);
      if (remaining <= 0) {
        window.clearInterval(tick);
        commitRound(null);
      }
    }, 80);

    return () => window.clearInterval(tick);
  }, [screen, session, revealResult, commitRound, deadline, waiting]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (revealTimeoutRef.current !== null) window.clearTimeout(revealTimeoutRef.current);
      if (toastTimeoutRef.current !== null) window.clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  const handleLoadSampleRoom = async () => {
    cleanupUploadedSession(session);
    setErrorInfo(null);
    setScreen('analyzing');
    try {
      const res = await fetch('/api/sample-session');
      if (!res.ok) {
        throw new Error('Could not load the sample room.');
      }
      const prepared = (await res.json()) as PreparedSession;
      setSession(prepared);
      setResults([]);
      setScreen('ready');
    } catch (err) {
      setErrorInfo({
        title: 'Sample room unavailable',
        message: err instanceof Error ? err.message : 'Please try again.',
        canRetry: false,
      });
      setScreen('error');
    }
  };

  const uploadAndAnalyze = async (file: File) => {
    cleanupUploadedSession(session);
    lastUploadedFileRef.current = file;
    setErrorInfo(null);

    if (!['image/jpeg', 'image/png'].includes(file.type) && !/\.(jpe?g|png)$/i.test(file.name)) {
      setErrorInfo({
        title: 'Unsupported image format',
        message: 'Please upload a 360° panorama saved as a JPEG or PNG.',
        canRetry: false,
      });
      setScreen('error');
      return;
    }

    setScreen('analyzing');
    try {
      const formData = new FormData();
      formData.append('image', file);
      const res = await fetch('/api/analyze', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as ApiErrorResponse | null;
        const code = errBody?.code ?? 'ANALYSIS_FAILED';
        const title =
          code === 'INVALID_IMAGE'
            ? 'Image could not be read'
            : code === 'TOO_FEW_OBJECTS' || code === 'TOO_FEW_PROMPTS'
              ? 'Not enough items for a 5-round hunt'
              : code === 'AI_UNAVAILABLE'
                ? 'AI analysis not configured'
                : 'Analysis failed';

        setErrorInfo({
          title,
          message:
            errBody?.error ||
            'We could not prepare a hunt from this panorama. Try another scan or play the sample room.',
          canRetry: code === 'ANALYSIS_FAILED',
        });
        setScreen('error');
        return;
      }

      const prepared = (await res.json()) as PreparedSession;
      setSession(prepared);
      setResults([]);
      setScreen('ready');
    } catch {
      setErrorInfo({
        title: 'Connection error',
        message:
          'Could not reach the analysis server. Check your connection, retry, or try the built-in sample room.',
        canRetry: true,
      });
      setScreen('error');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void uploadAndAnalyze(file);
    }
  };

  const handleStartHunt = () => {
    if (!session) return;
    setResults([]);
    setScreen('playing');
    startRound(0, session.roundDurationSec);
    countdown.begin();
  };

  const handleTapPanorama = (u: number, v: number) => {
    if (!session || waiting || roundLockedRef.current || revealResult) return;

    const hits = hitTestObjects(u, v, session.objects);
    if (hits.length === 0) {
      setTapMatches([]);
      setSelectedMatchIdx(0);
      setMissedToast(true);
      if (toastTimeoutRef.current !== null) window.clearTimeout(toastTimeoutRef.current);
      toastTimeoutRef.current = window.setTimeout(() => setMissedToast(false), 1800);
      return;
    }

    setMissedToast(false);
    setTapMatches(hits);
    setSelectedMatchIdx(0);
  };

  const handleResetHome = () => {
    countdown.cancel();
    cleanupUploadedSession(session);
    setSession(null);
    setResults([]);
    setErrorInfo(null);
    setMembership(null);
    setRoomGame(null);
    setInviteCode('');
    try { sessionStorage.removeItem(roomSessionKey); } catch { /* optional storage */ }
    const url = new URL(window.location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      window.history.replaceState(null, '', url);
    }
    setScreen('landing');
  };

  const joinRoom = (member: RoomMembership) => {
    setMembership(member);
    setInviteCode(member.code);
    try { sessionStorage.setItem(roomSessionKey, JSON.stringify(member)); } catch { /* optional storage */ }
    const url = new URL(window.location.href);
    url.searchParams.set('room', member.code);
    window.history.replaceState(null, '', url);
  };

  const playRoom = useCallback((game: RoomGame) => {
    setRoomGame(game);
    setScreen('ar');
  }, []);

  const returnToRoom = () => {
    setRoomGame(null);
    setScreen('lobby');
  };

  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/jpeg,image/png,.jpg,.jpeg,.png"
      onChange={handleFileChange}
      style={{ display: 'none' }}
    />
  );

  if (hostAccess === 'authorizing') {
    return <main className="page-shell"><section className="card" role="status">Opening host access...</section></main>;
  }

  if (screen === 'lobby') {
    return <RoomLobby
      initialCode={inviteCode}
      membership={membership}
      onJoin={joinRoom}
      onScan={() => setScreen('ar')}
      onPlay={playRoom}
      onExit={handleResetHome}
    />;
  }

  // ---------- LIVE AR MODE ----------
  if (screen === 'ar') {
    return (
      <LiveArMode
        membership={membership}
        initialGame={roomGame}
        onRoomPrepared={returnToRoom}
        onExitHome={membership && !roomGame ? returnToRoom : handleResetHome}
        onSwitchToSample={() => void handleLoadSampleRoom()}
      />
    );
  }

  // ---------- LANDING ----------
  if (screen === 'landing') {
    return (
      <main className="page-shell">
        {hiddenFileInput}
        <section className="card home-card">
          <div className="card-top">
            <div className="brand-pill"><Compass size={14} /> Camera scavenger hunt</div>
            <SoundToggle />
          </div>
          <div className="arcade-hero">
            <div className="arcade-mascots" aria-hidden="true"><RacerAvatar index={5} /><RacerAvatar index={0} /><RacerAvatar index={4} /></div>
            <h1 className="hero-title">Room Hunt</h1>
          </div>
          {hostAccess === 'denied' && <p className="helper-note" role="alert">Host access could not be opened. Check your host link or join a room with its QR code.</p>}
          <p className="hero-subtitle">
            Turn everyday objects into a five-stage scavenger hunt. Find rarer answers to score more.
          </p>

          <div className="tier-preview" aria-label="Scoring tiers example">
            <div className="tier-chip tier-10">
              <strong>+10</strong>
              <span>Phone</span>
            </div>
            <div className="tier-chip tier-25">
              <strong>+25</strong>
              <span>Wall Clock</span>
            </div>
            <div className="tier-chip tier-50">
              <strong>+50</strong>
              <span>Hourglass</span>
            </div>
          </div>

          <div className="stack home-actions">
            <button type="button" className="btn btn-primary" onClick={() => setScreen('lobby')}>
              <Users size={19} /> Multiplayer
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                cleanupUploadedSession(session);
                setScreen('ar');
              }}
            >
              <Camera size={19} /> Live AR Camera Hunt
            </button>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={19} /> Upload 360° Panorama
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handleLoadSampleRoom()}
            >
              <Sparkles size={19} /> Play Sample Room
            </button>
          </div>


        </section>
      </main>
    );
  }

  // ---------- ANALYZING ----------
  if (screen === 'analyzing') {
    return (
      <main className="page-shell">
        {hiddenFileInput}
        <section className="card">
          <div className="progress-ring-wrap">
            <div className="spinner" aria-hidden="true" />
            <h1 className="hero-title" style={{ fontSize: 24 }}>
              Preparing your room…
            </h1>
            <p className="hero-subtitle" style={{ marginBottom: 4 }}>
              Scanning for clear items and building five balanced prompts.
            </p>
            <ul className="step-list">
              {ANALYZE_STEPS.map((label, idx) => (
                <li
                  key={label}
                  className={idx < analyzeStep ? 'done' : idx === analyzeStep ? 'active' : ''}
                >
                  <CheckCircle2 size={16} />
                  <span>{label}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    );
  }

  // ---------- ERROR ----------
  if (screen === 'error' && errorInfo) {
    return (
      <main className="page-shell">
        {hiddenFileInput}
        <section className="card">
          <div className="alert-box" role="alert">
            <h2>{errorInfo.title}</h2>
            <p>{errorInfo.message}</p>
          </div>

          <div className="stack">
            {errorInfo.canRetry && lastUploadedFileRef.current && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (lastUploadedFileRef.current) {
                    void uploadAndAnalyze(lastUploadedFileRef.current);
                  }
                }}
              >
                <RefreshCw size={18} /> Retry Analysis
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={18} /> Upload Another Scan
            </button>
            <button
              type="button"
              className="btn btn-success"
              onClick={() => void handleLoadSampleRoom()}
            >
              <Sparkles size={18} /> Play Sample Room
            </button>
            <button type="button" className="btn btn-ghost" onClick={handleResetHome}>
              Back to Home
            </button>
          </div>
        </section>
      </main>
    );
  }

  // ---------- READY ----------
  if (screen === 'ready' && session) {
    return (
      <main className="page-shell">
        {hiddenFileInput}
        <section className="card">
          <div className="brand-pill">
            {session.isSample ? 'Built-in Sample Room' : 'Scan Ready'}
          </div>
          <img
            src={session.imageUrl}
            alt="Room panorama preview"
            className="preview-thumb"
          />
          <h1 className="hero-title" style={{ fontSize: 26 }}>
            Ready to hunt!
          </h1>
          <p className="hero-subtitle" style={{ marginBottom: 16 }}>
            Swipe to look around the room, tap an object to inspect it, then hit{' '}
            <strong>Lock in</strong> before the 20-second timer runs out.
          </p>

          <div className="stat-row">
            <div className="stat-box">
              <span className="num">{session.prompts.length}</span>
              <span className="lbl">Rounds · {session.roundDurationSec}s each</span>
            </div>
            <div className="stat-box">
              <span className="num">{session.objects.length}</span>
              <span className="lbl">Hidden objects mapped</span>
            </div>
          </div>

          <div className="stack">
            <button type="button" className="btn btn-success" onClick={handleStartHunt}>
              <Play size={19} /> Start Hunt
            </button>
            <button type="button" className="btn btn-ghost" onClick={handleResetHome}>
              Choose a different scan
            </button>
          </div>
        </section>
      </main>
    );
  }

  // ---------- PLAYING ----------
  if (screen === 'playing' && session && currentPrompt) {
    const secondsText = (timeLeftMs / 1000).toFixed(1);
    const pct = Math.max(0, Math.min(100, (timeLeftMs / (session.roundDurationSec * 1000)) * 100));
    const isUrgent = timeLeftMs <= 5000;

    return (
      <div className="hunt-stage">
        <PanoramaViewer
          imageUrl={session.imageUrl}
          selectedObject={selectedObject}
          interactive={!waiting && revealResult === null}
          onTapNormalized={handleTapPanorama}
        />

        <HuntCountdown cue={cue} />
        <header className="hud-top" inert={waiting}>
          <div className="hud-meta">
            <span className="hud-pill">
              Round {roundIndex + 1} / {session.prompts.length}
            </span>
            <span className={`hud-pill hud-timer ${isUrgent ? 'urgent' : ''}`}>
              <Clock size={14} /> {secondsText}s
            </span>
            <span className="hud-pill">
              <Trophy size={14} /> {totalScore} pts
            </span>
          </div>

          <div className="prompt-banner">
            <div className="prompt-kicker">Current Prompt</div>
            <h1 className="prompt-text">{currentPrompt.text}</h1>
            <div className="timer-bar-track" aria-hidden="true">
              <div
                className={`timer-bar-fill ${isUrgent ? 'urgent' : ''}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </header>

        <footer className="hud-bottom" inert={waiting}>
          {missedToast && (
            <div className="toast-pill" role="status">
              Tap an object to select it
            </div>
          )}

          {selectedObject ? (
            <div className="selection-sheet">
              <div className="selection-header">
                <div>
                  <div className="selection-sub">Selected object</div>
                  <div className="selection-name">{selectedObject.label}</div>
                </div>
                <span className="hud-pill" style={{ pointerEvents: 'none' }}>
                  1 submission
                </span>
              </div>

              {tapMatches.length > 1 && (
                <div className="overlap-switcher" aria-label="Overlapping objects">
                  {tapMatches.map((obj, idx) => (
                    <button
                      key={obj.id}
                      type="button"
                      className={`overlap-chip ${idx === selectedMatchIdx ? 'active' : ''}`}
                      onClick={() => setSelectedMatchIdx(idx)}
                    >
                      {obj.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="selection-actions">
                <button
                  type="button"
                  className="btn-clear"
                  onClick={() => {
                    setTapMatches([]);
                    setSelectedMatchIdx(0);
                  }}
                >
                  Clear
                </button>
                <button
                  type="button"
                  className="btn btn-success"
                  style={{ minHeight: 48 }}
                  onClick={() => commitRound(selectedObject.id)}
                >
                  Lock in
                </button>
              </div>
            </div>
          ) : (
            <div className="hint-bar">Swipe to look around · Tap an item to select</div>
          )}
        </footer>

        {revealResult && (
          <div
            className="reveal-overlay"
            role="dialog"
            aria-live="polite"
            onClick={() => advanceAfterReveal(revealResult.roundIndex, session)}
          >
            <div className="reveal-card">
              <span className="reveal-badge">
                {tierDescriptor(revealResult.points, revealResult.outcome)}
              </span>
              <div className={`reveal-points pts-${revealResult.points}`}>
                +{revealResult.points}
              </div>
              <p style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 700 }}>
                {revealResult.selectedLabel ?? 'No item locked in'}
              </p>
              <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-muted)' }}>
                Running total: <strong style={{ color: 'var(--text)' }}>{totalScore} pts</strong>
              </p>
              {revealResult.points < revealResult.bestPossiblePoints && (
                <p style={{ margin: 0, fontSize: 12, color: '#6ee7b7' }}>
                  Top find (+{revealResult.bestPossiblePoints}): {revealResult.topExampleLabel}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------- FINISHED ----------
  if (screen === 'finished' && session) {
    return (
      <main className="page-shell">
        {hiddenFileInput}
        <section className="card">
          <div className="summary-total">
            <div className="brand-pill" style={{ marginBottom: 8 }}>
              <Trophy size={14} /> Hunt Complete
            </div>
            <div className="summary-score">{totalScore}</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              Total points across {results.length} rounds
            </div>
          </div>

          <div className="summary-list">
            {results.map((r) => (
              <div key={r.promptId} className="summary-row">
                <div>
                  <div className="summary-row-prompt">{r.promptText}</div>
                  <div className="summary-row-item">
                    {r.outcome === 'timeout'
                      ? 'Timed out'
                      : r.outcome === 'mismatch'
                        ? `${r.selectedLabel} (didn't fit)`
                        : r.selectedLabel}
                    {r.points < r.bestPossiblePoints
                      ? ` · +${r.bestPossiblePoints}: ${r.topExampleLabel}`
                      : ''}
                  </div>
                </div>
                <div
                  className="summary-row-pts"
                  style={{
                    color:
                      r.points === 50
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

          <div className="stack">
            {session.isSample ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleStartHunt}
              >
                <RotateCcw size={18} /> Play Sample Room Again
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={18} /> Scan Another Room
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={handleResetHome}>
              Start Another Hunt
            </button>
          </div>
        </section>
      </main>
    );
  }

  return null;
}

export default App;
