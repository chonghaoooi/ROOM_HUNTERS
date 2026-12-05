type Cue = 'tap' | 'capture' | 'lock' | 'find' | 'rare' | 'tick' | 'countdown' | 'start' | 'finish' | 'timeout';
type Note = [frequency: number, duration: number];

const cues: Record<Cue, Note[]> = {
  tap: [[260, .045]],
  capture: [[410, .05], [620, .06]],
  lock: [[520, .06], [785, .08]],
  find: [[523, .07], [659, .07], [1047, .12]],
  rare: [[523, .08], [659, .08], [784, .08], [1047, .08], [1568, .18]],
  tick: [[310, .06]],
  countdown: [[220, .06], [440, .14]],
  start: [[392, .09], [523, .09], [784, .18]],
  finish: [[523, .1], [659, .1], [784, .1], [1047, .2], [784, .1], [1047, .26]],
  timeout: [[330, .1], [220, .15]],
};

export const soundPreference = 'room-hunt-sound';
let audio: AudioContext | undefined;

export function soundEnabled() {
  try { return localStorage.getItem(soundPreference) !== 'off'; } catch { return true; }
}

export function setSoundEnabled(enabled: boolean) {
  try { localStorage.setItem(soundPreference, enabled ? 'on' : 'off'); } catch { /* optional storage */ }
  if (!enabled) void audio?.suspend().catch(() => {});
}

export function unlockAudio() {
  const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Audio || !soundEnabled()) return;
  try {
    audio ??= new Audio();
    if (audio.state !== 'running') void audio.resume().catch(() => {});
  } catch { /* audio availability varies by browser */ }
}

export function playSound(cue: Cue) {
  if (!audio || audio.state !== 'running' || !soundEnabled()) return;
  let start = audio.currentTime + .01;
  for (const [frequency, duration] of cues[cue]) {
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    tone.type = cue === 'tick' ? 'triangle' : 'square';
    tone.frequency.value = frequency;
    envelope.gain.setValueAtTime(.001, start);
    envelope.gain.exponentialRampToValueAtTime(.035, start + .008);
    envelope.gain.exponentialRampToValueAtTime(.001, start + duration);
    tone.connect(envelope).connect(audio.destination);
    tone.start(start);
    tone.stop(start + duration);
    start += duration + .015;
  }
}
