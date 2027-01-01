import fs from "node:fs";
import path from "node:path";

const AUDIO_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

function assertSafeRelFile(candidate, label) {
  if (typeof candidate !== "string" || candidate.trim().length === 0) {
    throw new Error(`Missing ${label} file path.`);
  }
  const raw = candidate.trim();
  if (
    raw.startsWith("/") ||
    raw.startsWith("\\") ||
    /^[a-zA-Z]:/.test(raw) ||
    raw.includes("\0")
  ) {
    throw new Error(`Absolute, drive-qualified, or UNC path rejected for ${label}: ${candidate}`);
  }
  const segments = raw.replaceAll("\\", "/").split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`Path traversal rejected for ${label}: ${candidate}`);
  }
  const safeRel = segments.filter((seg) => seg.length > 0 && seg !== ".").join("/");
  if (!safeRel) {
    throw new Error(`Invalid ${label} file path: ${candidate}`);
  }
  return safeRel;
}

function assertVolume(value, label, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  if (typeof value === "boolean" || !Number.isFinite(num) || num < 0 || num > 2) {
    throw new Error(`Invalid ${label}: expected number in [0, 2], got "${value}".`);
  }
  return num;
}

function assertNonNegative(value, label, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  if (typeof value === "boolean" || !Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid ${label}: expected finite non-negative number, got "${value}".`);
  }
  return num;
}

function assertPositive(value, label) {
  const num = Number(value);
  if (typeof value === "boolean" || !Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid ${label}: expected finite positive number, got "${value}".`);
  }
  return num;
}

export function resolveMusicConfig({
  manifest,
  projectDir,
  effectiveDurationSec,
  voStartSec,
  voDurationSec
}) {
  const music = manifest.music;
  if (!music || !music.file) {
    return null;
  }

  const safeFile = assertSafeRelFile(music.file, "music.file");
  const musicRoot = path.resolve(projectDir, "assets/audio/music");
  const absPath = path.resolve(musicRoot, safeFile);
  const rel = path.relative(musicRoot, absPath).replaceAll("\\", "/");
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Music file escapes project/assets/audio/music: ${music.file}`);
  }
  if (!fs.existsSync(absPath) || fs.statSync(absPath).size === 0) {
    throw new Error(`Missing or empty music file: ${absPath}`);
  }

  const volume = assertVolume(music.volume, "music.volume", 0.22);
  const duckVolume = assertVolume(music.duckVolume, "music.duckVolume", Math.min(volume, 0.08));
  const fadeInSec = assertNonNegative(music.fadeInSec, "music.fadeInSec", 1.0);
  const fadeOutSec = assertNonNegative(music.fadeOutSec, "music.fadeOutSec", 1.5);
  const duckAttackSec = assertNonNegative(music.duckAttackSec, "music.duckAttackSec", 0.25);
  const duckReleaseSec = assertNonNegative(music.duckReleaseSec, "music.duckReleaseSec", 0.4);

  const voEndSec = Number((voStartSec + voDurationSec).toFixed(2));
  const duckStartSec = Number(Math.max(0, voStartSec - 0.1).toFixed(2));
  const duckEndSec = Number(Math.min(effectiveDurationSec, voEndSec + 0.15).toFixed(2));

  return {
    id: "bgm-track",
    src: `assets/audio/music/${rel}`,
    start: 0,
    duration: effectiveDurationSec,
    volume,
    duckVolume,
    fadeInSec,
    fadeOutSec,
    duckAttackSec,
    duckReleaseSec,
    duckStartSec,
    duckEndSec,
    voStartSec,
    voEndSec
  };
}

export function resolveSfxCues({ manifest, projectDir, effectiveDurationSec }) {
  const rawSfx = Array.isArray(manifest.sfx) ? manifest.sfx : [];
  const sfxRoot = path.resolve(projectDir, "assets/audio/sfx");
  const seenIds = new Set();

  return rawSfx.map((cue, idx) => {
    const id = String(cue.id ?? `sfx-${idx + 1}`);
    if (!AUDIO_ID_PATTERN.test(id)) {
      throw new Error(`Invalid SFX id "${id}": must match /^[a-zA-Z][a-zA-Z0-9_-]*$/.`);
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate SFX id "${id}" at sfx[${idx}].`);
    }
    seenIds.add(id);

    const safeFile = assertSafeRelFile(cue.file, `sfx[${idx}].file`);
    const absPath = path.resolve(sfxRoot, safeFile);
    const rel = path.relative(sfxRoot, absPath).replaceAll("\\", "/");
    if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`SFX file escapes project/assets/audio/sfx: ${cue.file}`);
    }
    if (!fs.existsSync(absPath) || fs.statSync(absPath).size === 0) {
      throw new Error(`Missing or empty SFX file: ${absPath}`);
    }

    const start = assertNonNegative(cue.start, `sfx[${idx}].start`, 0);
    const duration = assertPositive(cue.duration ?? 0.8, `sfx[${idx}].duration`);
    const volume = assertVolume(cue.volume, `sfx[${idx}].volume`, 0.45);

    if (start >= effectiveDurationSec) {
      throw new Error(
        `SFX "${id}" start time (${start}s) exceeds episode duration (${effectiveDurationSec}s).`
      );
    }

    return {
      id,
      src: `assets/audio/sfx/${rel}`,
      start,
      duration: Math.min(duration, Number((effectiveDurationSec - start).toFixed(2))),
      volume,
      reason: cue.reason ? String(cue.reason) : ""
    };
  });
}
