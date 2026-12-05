import { useState } from 'react';
import { Camera, RotateCw } from 'lucide-react';
import { playSound } from '../arcadeAudio';
import { SoundToggle } from './ArcadeControls';

type ZoomRange = { min: number; max: number };
type CameraTrack = MediaStreamTrack & {
  getSettings: () => MediaTrackSettings & { zoom?: number };
};

const rearLabel = /back|rear|environment|ultra.?wide|facing back|camera 0|camera 2/i;
const wideLabel = /ultra.?wide|0[.,]5\s*[x×]|wide.?angle/i;
const frontLabel = /front|user|selfie|facetime|true.?depth/i;

export async function setWidestZoom(stream: MediaStream) {
  const track = stream.getVideoTracks()[0] as CameraTrack | undefined;
  const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { zoom?: ZoomRange }) | undefined;
  const zoom = capabilities?.zoom;
  if (zoom && Number.isFinite(zoom.min)) {
    const constraint = { zoom: zoom.min } as MediaTrackConstraintSet;
    await track?.applyConstraints({ advanced: [constraint] }).catch(() => {});
  }
  return track?.getSettings().zoom;
}

export async function listRoomCameras(currentId?: string) {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((item) => item.kind === 'videoinput' &&
    (item.deviceId === currentId || !frontLabel.test(item.label)));
}

export function preferredWideCamera(cameras: MediaDeviceInfo[]) {
  return cameras.find((item) => /ultra.?wide|0[.,]5\s*[x×]/i.test(item.label)) ??
    cameras.find((item) => rearLabel.test(item.label) && wideLabel.test(item.label));
}

export function captureVideoFrame(video: HTMLVideoElement | null, canvas: HTMLCanvasElement, maxEdge: number, quality = 0.72) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.round(video.videoWidth * scale);
  const height = Math.round(video.videoHeight * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality).split(',')[1] || null;
}

const captureInterval = 1000;
const frameCount = 7;

export async function captureRoomSweep(capture: () => string | null, onProgress: (count: number) => void, signal: AbortSignal) {
  const frames: string[] = [];
  for (let step = 0; step < frameCount; step++) {
    if (step > 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, captureInterval));
    }
    signal.throwIfAborted();
    const frame = capture();
    if (frame) {
      frames.push(frame);
      playSound('capture');
    }
    onProgress(step + 1);
  }
  return frames;
}

export function RoomSweepControls({ cameraState, cameras, deviceId, lens, onCameraChange, onSweep, onExit, error }: {
  cameraState: 'starting' | 'ready' | 'error';
  cameras: MediaDeviceInfo[];
  deviceId: string;
  lens: string;
  onCameraChange: (id: string) => void;
  onSweep: (progress: (count: number) => void) => Promise<void>;
  onExit: () => void;
  error: string | null;
}) {
  const [step, setStep] = useState(0);
  const [active, setActive] = useState(false);
  const cameraReady = cameraState === 'ready';
  return (
    <div className="room-sweep">
      <div className="prompt-banner">
        <div className="sweep-title"><div className="prompt-kicker">{lens}</div><SoundToggle /></div>
        <h1 className="prompt-text">Scan your room</h1>
        <p role="status">{active && step === frameCount ? 'Finding objects and writing fresh clues…' :
          active ? 'Keep turning slowly until you face your starting point.' :
          'Tap Start, then turn through a full circle in about six seconds. Keep the items you want to hunt in view.'}</p>
        {active && <progress max={frameCount} value={step} aria-label="Room sweep progress" />}
      </div>
      {active && <div className="sweep-radar" aria-hidden="true"><strong>{step} / {frameCount}</strong></div>}
      <div className="selection-sheet">
        {!active && cameras.length > 1 && (
          <label className="lens-picker">Camera
            <select value={deviceId} disabled={!cameraReady} onChange={(event) => onCameraChange(event.target.value)}>
              {cameras.map((camera, index) => <option key={camera.deviceId} value={camera.deviceId}>{camera.label || 'Camera ' + (index + 1)}</option>)}
            </select>
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="selection-actions">
          <button type="button" className="btn-clear" onClick={onExit}>Exit</button>
          <button type="button" className="btn btn-primary" disabled={!cameraReady || active} onClick={async () => {
            setStep(0);
            setActive(true);
            try {
              await onSweep(setStep);
            } finally {
              setActive(false);
            }
          }}>
            {active ? <RotateCw size={18} /> : <Camera size={18} />}
            {active ? 'Scanning Room…' : cameraReady ? 'Start 360° Sweep' : 'Starting Camera…'}
          </button>
        </div>
      </div>
    </div>
  );
}
