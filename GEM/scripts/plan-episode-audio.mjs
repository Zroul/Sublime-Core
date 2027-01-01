import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_SFX_ID = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export function listAudioLibrary(projectDir) {
  const sfxRoot = path.resolve(projectDir, "assets/audio/sfx");
  const musicRoot = path.resolve(projectDir, "assets/audio/music");
  const sfxFiles = fs.existsSync(sfxRoot)
    ? fs.readdirSync(sfxRoot).filter((f) => /\.(mp3|wav|ogg|m4a)$/i.test(f)).sort()
    : [];
  const musicFiles = fs.existsSync(musicRoot)
    ? fs.readdirSync(musicRoot).filter((f) => /\.(mp3|wav|ogg|m4a)$/i.test(f)).sort()
    : [];
  return { sfxFiles, musicFiles };
}

export function applyPlannedAudioToManifest({ manifestPath, projectDir, music, sfx }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const { sfxFiles, musicFiles } = listAudioLibrary(projectDir);

  if (music && music.file) {
    if (!musicFiles.includes(music.file)) {
      throw new Error(`Planned music file "${music.file}" not found in project/assets/audio/music/.`);
    }
    manifest.music = {
      file: music.file,
      volume: music.volume ?? 0.22,
      duckVolume: music.duckVolume ?? 0.08,
      fadeInSec: music.fadeInSec ?? 1.5,
      fadeOutSec: music.fadeOutSec ?? 2.0
    };
  }

  const plannedSfx = [];
  const seen = new Set();
  for (const cue of sfx || []) {
    if (!ALLOWED_SFX_ID.test(cue.id)) {
      throw new Error(`Invalid planned SFX id: ${cue.id}`);
    }
    if (seen.has(cue.id)) {
      throw new Error(`Duplicate planned SFX id: ${cue.id}`);
    }
    seen.add(cue.id);
    if (!sfxFiles.includes(cue.file)) {
      throw new Error(`Planned SFX file "${cue.file}" not found in project/assets/audio/sfx/.`);
    }
    plannedSfx.push({
      id: cue.id,
      file: cue.file,
      start: Number(cue.start),
      duration: Number(cue.duration ?? 0.8),
      volume: Number(cue.volume ?? 0.4),
      reason: String(cue.reason || "")
    });
  }

  manifest.sfx = plannedSfx;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  return { manifest, sfxFiles, musicFiles };
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const projectDir = path.resolve("project");
  if (cmd === "scan") {
    console.log(JSON.stringify(listAudioLibrary(projectDir), null, 2));
  } else if (cmd === "apply") {
    const manifestArg = args[1];
    const planArg = args[2];
    if (!manifestArg || !planArg) {
      throw new Error("Usage: node scripts/plan-episode-audio.mjs apply <manifest.json> <plan.json>");
    }
    const plan = JSON.parse(fs.readFileSync(path.resolve(planArg), "utf8"));
    const res = applyPlannedAudioToManifest({
      manifestPath: path.resolve(manifestArg),
      projectDir,
      music: plan.music,
      sfx: plan.sfx
    });
    console.log(JSON.stringify({ ok: true, sfxCount: res.manifest.sfx.length, music: res.manifest.music ?? null }, null, 2));
  } else {
    throw new Error("Usage: node scripts/plan-episode-audio.mjs <scan|apply> [manifest.json] [plan.json]");
  }
}
