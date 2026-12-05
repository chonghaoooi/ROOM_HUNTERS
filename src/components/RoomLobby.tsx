import { useEffect, useState } from 'react';
import { Camera, Copy, Play, Users } from 'lucide-react';
import { racerNames } from '../../shared/multiplayer';
import { playSound } from '../arcadeAudio';
import { RacerAvatar, SoundToggle } from './ArcadeControls';
import { RaceTrack } from './RaceTrack';
import type { RoomGame, RoomMembership, RoomState } from '../../shared/multiplayer';

interface RoomLobbyProps {
  initialCode: string;
  membership: RoomMembership | null;
  onJoin: (membership: RoomMembership) => void;
  onScan: () => void;
  onPlay: (game: RoomGame) => void;
  onExit: () => void;
}

function useRoomState(membership: RoomMembership | null, includeGame = false) {
  const [room, setRoom] = useState<RoomState | null>(null);
  const [status, setStatus] = useState('Connecting…');

  useEffect(() => {
    if (!membership) return;
    const controller = new AbortController();
    let timer: number;

    async function update(member: RoomMembership) {
      try {
        const res = await fetch('/api/rooms/' + member.code + (includeGame ? '?game=1' : ''), {
          headers: { 'X-Room-Token': member.token },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.status === 404) {
          setRoom(null);
          setStatus('Room expired.');
          return;
        }
        if (!res.ok) throw new Error();
        const data = await res.json() as RoomState;
        if (!controller.signal.aborted) {
          setRoom(data);
          setStatus('');
        }
      } catch {
        if (!controller.signal.aborted) setStatus('Reconnecting…');
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void update(member), includeGame ? 1000 : 800);
    }

    void update(membership);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [includeGame, membership]);

  return { room: room?.code === membership?.code ? room : null, status };
}

function RoomInvite({ invite }: { invite: string }) {
  const [image, setImage] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    import('qrcode')
      .then(({ default: qr }) => qr.toDataURL(invite, { width: 240, margin: 4, errorCorrectionLevel: 'M' }))
      .then((dataUrl) => { if (!cancelled) setImage(dataUrl); })
      .catch(() => { if (!cancelled) setNotice('QR unavailable. Use the room code or copy the invite.'); });
    return () => { cancelled = true; };
  }, [invite]);

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(invite);
      setNotice('Invite link copied.');
    } catch {
      setNotice(invite);
    }
  }

  return (
    <div className="room-invite">
      {image && <img className="room-qr" src={image} width={196} height={196} alt="QR code to join this Room Hunt lobby" />}
      <p>Scan with your phone camera to join.</p>
      <button type="button" className="btn btn-secondary" onClick={() => void copyInvite()}><Copy size={16} /> Copy Invite Link</button>
      {notice && <p className="helper-note" role="status">{notice}</p>}
    </div>
  );
}

export function RoomLobby({ initialCode, membership, onJoin, onScan, onPlay, onExit }: RoomLobbyProps) {
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState<number>();
  const [code, setCode] = useState(initialCode);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const { room, status } = useRoomState(membership, true);
  const game = room?.game;

  useEffect(() => {
    if (game) onPlay(game);
  }, [game, onPlay]);

  async function connect(join: boolean) {
    if (pending || !name.trim() || (join && code.length !== 6)) return;
    setPending(true);
    setNotice('');
    try {
      const res = await fetch(join ? '/api/rooms/' + encodeURIComponent(code) + '/join' : '/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, avatar }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      onJoin(await res.json() as RoomMembership);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not connect to the room.');
    } finally {
      setPending(false);
    }
  }

  async function runHostAction(action: 'scan' | 'start') {
    if (!membership || pending) return;
    setPending(true);
    setNotice('');
    try {
      const res = await fetch('/api/rooms/' + membership.code + '/' + action, {
        method: 'POST',
        headers: { 'X-Room-Token': membership.token },
      });
      if (!res.ok) throw new Error((await res.json()).error);
      if (action === 'scan') onScan();
      else setNotice('Starting the hunt…');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update the room.');
    } finally {
      setPending(false);
    }
  }

  const invite = membership ? new URL('/?room=' + membership.code, window.location.origin).href : '';
  const host = room?.players.find((player) => player.isHost);
  const ready = room?.phase === 'ready';
  const waitingMessage = !host ? 'Joining the lobby…' : ready
    ? 'Room scanned. Waiting for the host to start.'
    : room?.phase === 'scanning'
      ? host.name + ' is scanning the room…'
      : 'Waiting for ' + host.name + ' to scan the room.';

  return (
    <main className="page-shell">
      <section className="card room-card">
        <div className="card-top"><div className="brand-pill"><Users size={15} /> {membership ? membership.isHost ? 'Host Lobby' : 'Player Lobby' : 'Multiplayer'}</div><SoundToggle /></div>
        <h1 className="hero-title">{membership ? 'Room ' + membership.code : initialCode ? 'Join Room ' + initialCode : 'Hunt with friends'}</h1>
        {membership ? (
          <>
            {membership.isHost && <RoomInvite invite={invite} />}
            <div className="room-roster">
              <h2>{room?.players.length ?? 0} {(room?.players.length ?? 0) === 1 ? 'player' : 'players'} joined</h2>
              <ul>
                {room?.players.map((player) => (
                  <li key={player.id}>
                    <RacerAvatar index={player.avatar} />
                    <strong>{player.name}</strong>
                    <small>{player.isHost ? 'Host' : ''}{player.id === membership.playerId ? player.isHost ? ' · You' : 'You' : ''}</small>
                  </li>
                ))}
              </ul>
            </div>
            {status && <p className="helper-note" role="status">{status}</p>}
            {membership.isHost ? (
              <div className="stack">
                {room && ready ? (
                  <button type="button" className="btn btn-success" disabled={pending} onClick={() => void runHostAction('start')}><Play size={18} /> Start Hunt</button>
                ) : (
                  <button type="button" className="btn btn-primary" disabled={pending || !room} onClick={() => void runHostAction('scan')}><Camera size={18} /> Scan Shared Room</button>
                )}
              </div>
            ) : <p className="helper-note" role="status">{waitingMessage}</p>}
          </>
        ) : (
          <form className="stack" onSubmit={(event) => {
            event.preventDefault();
            void connect(Boolean(code));
          }}>
            <label>Your name
              <input value={name} onChange={(event) => setName(event.target.value)} maxLength={24} autoComplete="nickname" required />
            </label>
            <label>Room code
              <input value={code} onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} placeholder="Enter a code to join" autoCapitalize="characters" />
            </label>
            <fieldset className="avatar-picker">
              <legend>Choose your racer</legend>
              <div className="avatar-options">
                {racerNames.map((animal, index) => (
                  <button key={animal} type="button" title={animal} aria-label={animal} aria-pressed={avatar === index}
                    onClick={() => { setAvatar(index); playSound('capture'); }}><RacerAvatar index={index} /></button>
                ))}
              </div>
            </fieldset>
            <button type="submit" className="btn btn-primary" disabled={pending || !name.trim() || Boolean(code && code.length !== 6)}>
              {code ? 'Join Room' : 'Create Room'}
            </button>
          </form>
        )}
        {notice && <p className="helper-note" role="status">{notice}</p>}
        <button type="button" className="btn btn-ghost" onClick={onExit}>Back to Home</button>
      </section>
    </main>
  );
}

export function LiveLeaderboard({ membership, inGame = false }: { membership: RoomMembership; inGame?: boolean }) {
  const { room, status } = useRoomState(membership);
  return <RaceTrack players={room?.players ?? []} playerId={membership.playerId} inGame={inGame} status={status} />;
}
