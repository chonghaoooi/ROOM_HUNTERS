import { useEffect, useRef, useState } from 'react';
import { playSound } from '../arcadeAudio';

type Cue = 3 | 2 | 1 | 'GO!';
const countMs = 3000;
const goMs = 650;

function countdownCue(remainingMs: number): Cue {
  if (remainingMs > 2000) return 3;
  if (remainingMs > 1000) return 2;
  if (remainingMs > 0) return 1;
  return 'GO!';
}

export function useHuntCountdown(initialDelay = 0) {
  const [deadline, setDeadline] = useState(() => initialDelay > 0 ? performance.now() + initialDelay : 0);
  const [cue, setCue] = useState<Cue | null>(() => initialDelay > 0 ? countdownCue(initialDelay) : null);
  const heardRef = useRef<{ deadline: number; cue: Cue } | null>(null);

  useEffect(() => {
    if (!deadline) return;
    let timer: number;
    function update() {
      const remaining = deadline - performance.now();
      if (remaining <= -goMs) {
        setCue(null);
        return;
      }
      const next = countdownCue(remaining);
      setCue(next);
      if (heardRef.current?.deadline !== deadline || heardRef.current.cue !== next) {
        heardRef.current = { deadline, cue: next };
        playSound(next === 'GO!' ? 'start' : 'countdown');
      }
      const wait = next === 'GO!' ? goMs + remaining : remaining - (next - 1) * 1000;
      timer = window.setTimeout(update, Math.max(1, Math.ceil(wait)));
    }
    update();
    return () => window.clearTimeout(timer);
  }, [deadline]);

  function begin() {
    setDeadline(performance.now() + countMs);
    setCue(3);
  }

  function cancel() {
    setDeadline(0);
    setCue(null);
  }

  return { cue, deadline, begin, cancel, waiting: typeof cue === 'number' };
}

export function HuntCountdown({ cue }: { cue: Cue | null }) {
  if (cue === null) return null;
  return (
    <div className={cue === 'GO!' ? 'hunt-countdown countdown-go' : 'hunt-countdown'} role="status" aria-atomic="true">
      <span key={cue} className="countdown-number">{cue}</span>
    </div>
  );
}
