import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { playSound, setSoundEnabled, soundEnabled, unlockAudio } from '../arcadeAudio';
import { racerNames } from '../../shared/multiplayer';

export function SoundToggle() {
  const [enabled, setEnabled] = useState(soundEnabled);
  const Icon = enabled ? Volume2 : VolumeX;
  return (
    <button type="button" className="hud-pill sound-toggle" aria-label={enabled ? 'Mute sound effects' : 'Enable sound effects'} onClick={() => {
      setSoundEnabled(!enabled);
      setEnabled(!enabled);
      if (!enabled) {
        unlockAudio();
        playSound('tap');
      }
    }}>
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}

export function RacerAvatar({ index = 0 }: { index?: number }) {
  const sprite = Math.max(0, Math.min(racerNames.length - 1, index));
  return <span className="racer-avatar" style={{
    '--sprite-x': (sprite % 5) * 25 + '%',
    '--sprite-y': sprite < 5 ? '0%' : '100%',
  } as CSSProperties} aria-hidden="true" />;
}
