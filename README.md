<p align="center">
  <img src="docs/readme/room-hunt-banner.png" alt="Room Hunt arcade banner with all ten animal racers" width="100%">
</p>

# 360° Room Hunt

<img src="docs/readme/fox-profile.png" alt="Pixel-art fox mascot" width="88" align="right">

A mobile-first scavenger hunt web app where players race to find everyday objects in their own room—no app install or sign-in required.

Each round gives a plain-language category clue such as **"Find something that tells time."** Obvious answers score **+10** (smartphone), less common answers score **+25** (wall clock), and creative or unusual finds score **+50** (hourglass). Players decide whether to lock in a safe pick or keep searching before the timer runs out.

## Modes

- **Live AR Camera Hunt** — Uses the phone's rear camera as a live viewfinder over HTTPS, overlays the active clue and countdown, highlights recognized matches directly on the feed, and lets players confirm finds to score and advance.
- **Multiplayer QR Lobby** — Host creates a room and shares a QR code / 6-character room code. The host performs a 360° room sweep to generate shared clues, then everyone races simultaneously with a live leaderboard and race track.
- **360° Panorama Upload** — Upload a JPEG or PNG 360° room panorama. The server detects distinct objects, generates five multi-tier prompts, and lets you swipe 360° and tap items to lock in answers.
- **Built-in Sample Room** — Playable immediately from the landing page with no camera or API key required, featuring the classic *"Find something that tells time"* demo (Smartphone +10, Wall Clock +25, Hourglass +50).

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Lucide icons, `qrcode`
- **Backend:** Express 5, TypeScript (`tsx`), Multer
- **AI Vision & Prompt Generation:** `@google/genai` (`gemini-4-hydrogen`, server-side only)
- **Testing:** Vitest

## Project Structure

```text
├── public/               # Built-in sample room image, sprites, and fonts
├── server/               # Express API, Gemini vision analyzers, multiplayer rooms, session store
├── shared/               # Shared types, geometry/hit-testing, deduplication, and validation
├── src/                  # Mobile-first React UI, panorama canvas viewer, Live AR, lobby, arcade HUD
├── tests/                # Unit tests for scoring, validation, geometry, and multiplayer flow
├── Dockerfile            # Production container image (Cloud Run ready)
└── .env.example          # Server environment variable template
```

## Local Setup

### Prerequisites
- Node.js 22+ (tested on Node 24)
- `pnpm`

### 1. Install dependencies
```bash
pnpm install
```

### 2. Configure environment variables
Copy `.env.example` to `.env` and add your Gemini API key (optional if you only want to play the built-in Sample Room):

```env
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-4-hydrogen
PORT=3001
```

### 3. Run in development
```bash
pnpm dev
```
- Web app: `http://localhost:5173`
- API server: `http://localhost:3001`

### 4. Build & run production bundle
```bash
pnpm build
pnpm start
```
Serves both the built frontend and API on `http://localhost:3001`.

### 5. Run tests
```bash
pnpm test
```

## Privacy & Security

- `GEMINI_API_KEY` is read strictly on the server (never exposed to the browser bundle or committed to Git).
- Uploaded panoramas are stored ephemerally in memory, expire automatically, and are cleared when a hunt ends.
- Live rear-camera AR requires HTTPS on mobile browsers (e.g., Cloud Run HTTPS or a Tailscale HTTPS tunnel).

## Docker / Cloud Run

A production `Dockerfile` is included:

```bash
docker build -t room-hunt-360 .
docker run -p 8080:8080 -e PORT=8080 -e GEMINI_API_KEY=your-key room-hunt-360
```

When deploying to Cloud Run for multiplayer lobbies, set `--max-instances=1` so all players in the same lobby share in-memory room state across requests, and inject `GEMINI_API_KEY` from Secret Manager.
