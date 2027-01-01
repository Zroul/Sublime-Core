# Roblox Shorts MVP (HyperFrames)

Unverified against HyperFrames CLI/FFmpeg in this environment (JavaScript syntax checked with `node --check` where available).

## Audio Library Layout
- `project/assets/audio/music/` — background music tracks
- `project/assets/audio/sfx/` — reusable sound effects

## Setup & Local Run (Windows PowerShell)

1. Place your real media files:
   - `project/assets/shared/obby-loop.mp4` (1080x1920, >= episode duration)
   - `episodes/ep-001-voyager/assets/overlays/record.png`
   - `episodes/ep-001-voyager/assets/overlays/interstellar.png`
   - Optionally add a music file under `project/assets/audio/music/` and set `music.file`, plus SFX under `project/assets/audio/sfx/` in `manifest.json`.
2. Install dependencies:
   ```powershell
   python -m pip install --upgrade edge-tts
   npm install
   ```
3. Build, check, preview, and render:
   ```powershell
   npm run build
   npm run doctor
   npm run lint
   npm run check
   npm run snapshot
   npm run preview
   npm run render
   ```
