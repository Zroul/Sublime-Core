import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { synthesizeEdgeTts } from "./providers/tts.mjs";
import { transcribeWithHyperFrames } from "./providers/transcribe.mjs";
import { stageEpisodeAssets } from "./providers/images.mjs";
import { resolveMusicConfig, resolveSfxCues } from "./providers/audio.mjs";

const DOM_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

function assertFileExists(filePath, label) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
    throw new Error(`Missing or empty ${label}: ${filePath}`);
  }
}

function probeDurationSec(filePath, label) {
  assertFileExists(filePath, label);
  const out = execFileSync(
    "ffprobe",
    [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      filePath
    ],
    { encoding: "utf8" }
  ).trim();
  const sec = Number(out);
  if (!Number.isFinite(sec) || sec <= 0) {
    throw new Error(`Invalid ${label} duration from ffprobe: "${out}"`);
  }
  return sec;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function assertSafeRelativePath(candidatePath, label) {
  if (typeof candidatePath !== "string" || candidatePath.trim().length === 0) {
    throw new Error(`Missing ${label} path.`);
  }
  const raw = candidatePath.trim();
  if (
    raw.startsWith("/") ||
    raw.startsWith("\\") ||
    /^[a-zA-Z]:/.test(raw) ||
    raw.includes("\0")
  ) {
    throw new Error(`Absolute, drive-qualified, or UNC path rejected for ${label}: ${candidatePath}`);
  }
  const normalized = raw.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`Path traversal rejected for ${label}: ${candidatePath}`);
  }
  return segments.filter((seg) => seg.length > 0 && seg !== ".").join("/");
}

function toProjectRelPath(projectDir, candidatePath, label) {
  const safeRel = assertSafeRelativePath(candidatePath, label);
  if (!safeRel) {
    throw new Error(`Empty relative path for ${label}: ${candidatePath}`);
  }
  const rootResolved = path.resolve(projectDir);
  const candidateResolved = path.resolve(rootResolved, safeRel);
  const rel = path.relative(rootResolved, candidateResolved).replaceAll("\\", "/");
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${label} path escapes project directory: ${candidatePath}`);
  }
  return rel;
}

function assertValidId(id, label) {
  if (typeof id !== "string" || !DOM_ID_PATTERN.test(id)) {
    throw new Error(`Invalid ${label} ID "${id}": must match /^[a-zA-Z][a-zA-Z0-9_-]*$/.`);
  }
  return id;
}

function assertNonNegativeFinite(value, label) {
  const num = Number(value);
  if (typeof value === "boolean" || value === null || value === "" || !Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid ${label}: expected finite non-negative number, got "${value}".`);
  }
  return num;
}

function assertPositiveFinite(value, label) {
  const num = assertNonNegativeFinite(value, label);
  if (num <= 0) {
    throw new Error(`Invalid ${label}: expected finite positive number, got "${value}".`);
  }
  return num;
}

function buildMusicDuckTweens(musicConfig, effectiveDurationSec) {
  if (!musicConfig) return "";

  const id = musicConfig.id;
  const baseVol = musicConfig.volume;
  const duckVol = Math.min(baseVol, musicConfig.duckVolume);
  const fadeIn = Math.min(musicConfig.fadeInSec, effectiveDurationSec);
  const fadeOut = Math.min(musicConfig.fadeOutSec, effectiveDurationSec);
  const fadeOutStart = Math.max(0, Number((effectiveDurationSec - fadeOut).toFixed(2)));

  const overlapsFadeIn = musicConfig.voStartSec < fadeIn;
  const lines = [];

  if (overlapsFadeIn) {
    // Narration starts before fade-in completes: ramp straight to duckVolume so music never rises over VO.
    const rampEnd = Math.min(effectiveDurationSec, Math.max(0.05, musicConfig.voStartSec + musicConfig.duckAttackSec));
    lines.push(
      `      tl.fromTo("#${id}", { volume: 0 }, { volume: ${duckVol}, duration: ${rampEnd.toFixed(2)}, ease: "power1.inOut" }, 0);`
    );
  } else {
    if (fadeIn > 0) {
      lines.push(
        `      tl.fromTo("#${id}", { volume: 0 }, { volume: ${baseVol}, duration: ${fadeIn}, ease: "power1.inOut" }, 0);`
      );
    } else {
      lines.push(`      tl.set("#${id}", { volume: ${baseVol} }, 0);`);
    }
    const attackEnd = Math.min(fadeOutStart, Number((musicConfig.duckStartSec + musicConfig.duckAttackSec).toFixed(2)));
    const attackDur = Math.max(0.01, Number((attackEnd - musicConfig.duckStartSec).toFixed(2)));
    lines.push(
      `      tl.to("#${id}", { volume: ${duckVol}, duration: ${attackDur}, ease: "power1.inOut" }, ${musicConfig.duckStartSec});`
    );
  }

  const releaseStart = Math.min(fadeOutStart, musicConfig.duckEndSec);
  const releaseEnd = Math.min(fadeOutStart, Number((releaseStart + musicConfig.duckReleaseSec).toFixed(2)));
  const releaseDur = Math.max(0.01, Number((releaseEnd - releaseStart).toFixed(2)));
  if (releaseStart < fadeOutStart && duckVol < baseVol) {
    lines.push(
      `      tl.to("#${id}", { volume: ${baseVol}, duration: ${releaseDur}, ease: "power1.inOut" }, ${releaseStart});`
    );
  }

  if (fadeOut > 0) {
    const startVol = releaseStart < fadeOutStart && duckVol < baseVol ? baseVol : duckVol;
    lines.push(
      `      tl.fromTo("#${id}", { volume: ${startVol} }, { volume: 0, duration: ${fadeOut}, ease: "power1.inOut" }, ${fadeOutStart});`
    );
  }

  return lines.join("\n");
}

const manifestArg = process.argv[2];
if (!manifestArg) {
  throw new Error("Usage: node scripts/build-episode.mjs <manifest.json>");
}

const rootDir = process.cwd();
const manifestPath = path.resolve(rootDir, manifestArg);
assertFileExists(manifestPath, "episode manifest");

const episodeDir = path.dirname(manifestPath);
const projectDir = path.resolve(rootDir, "project");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const gameplayRelSrc = toProjectRelPath(
  projectDir,
  manifest.shared?.gameplay || "assets/shared/obby-loop.mp4",
  "background gameplay"
);
const voiceoverRelSrc = "assets/episode/voiceover.mp3";

const gameplayPath = path.join(projectDir, gameplayRelSrc);
assertFileExists(gameplayPath, "background gameplay video");

const rawOverlays = Array.isArray(manifest.overlays) ? manifest.overlays : [];
const seenOverlayIds = new Set();

const validatedOverlays = rawOverlays.map((ov, idx) => {
  const id = assertValidId(ov.id ?? `ov-${idx + 1}`, `overlay[${idx}]`);
  if (seenOverlayIds.has(id)) {
    throw new Error(`Duplicate overlay ID "${id}" at overlay[${idx}].`);
  }
  seenOverlayIds.add(id);

  const file = assertSafeRelativePath(ov.file, `overlay[${idx}].file`);
  const start = assertNonNegativeFinite(ov.start, `overlay[${idx}].start`);
  const duration = assertPositiveFinite(ov.duration, `overlay[${idx}].duration`);

  assertFileExists(
    path.join(episodeDir, "assets/overlays", file),
    `overlay image (${id})`
  );

  return { id, file, start, duration };
});

const voPath = path.join(episodeDir, "assets/voiceover.mp3");
const vttPath = path.join(episodeDir, "assets/voiceover.vtt");
if (!fs.existsSync(voPath)) {
  synthesizeEdgeTts({
    text: manifest.narration.text,
    voice: manifest.tts?.voice,
    rate: manifest.tts?.rate,
    outMp3: voPath,
    outVtt: vttPath
  });
}

const voDurationSec = probeDurationSec(voPath, "voiceover");
const voStartSec = assertNonNegativeFinite(manifest.narration?.start ?? 0, "narration.start");
const voVolume = assertNonNegativeFinite(manifest.narration?.volume ?? 1.0, "narration.volume");

const tolerance = assertNonNegativeFinite(manifest.durationToleranceSec ?? 5, "durationToleranceSec");
const manifestDuration = assertPositiveFinite(manifest.durationSec, "durationSec");
if (Math.abs(voDurationSec - manifestDuration) > tolerance) {
  throw new Error(
    `VO duration ${voDurationSec.toFixed(2)}s outside ±${tolerance}s of manifest durationSec ${manifestDuration}s.`
  );
}

const effectiveDurationSec = Number(Math.max(manifestDuration, voStartSec + voDurationSec + 0.5).toFixed(2));
const gameplayDurationSec = probeDurationSec(gameplayPath, "background gameplay");
if (gameplayDurationSec < effectiveDurationSec) {
  throw new Error(
    `Gameplay video too short (${gameplayDurationSec.toFixed(2)}s < ${effectiveDurationSec}s). Provide a longer clip.`
  );
}

const musicConfig = resolveMusicConfig({
  manifest,
  projectDir,
  effectiveDurationSec,
  voStartSec,
  voDurationSec
});

const sfxCues = resolveSfxCues({
  manifest,
  projectDir,
  effectiveDurationSec
});

const stagedOverlays = stageEpisodeAssets({
  episodeDir,
  manifest: { ...manifest, overlays: validatedOverlays },
  projectDir
});

const overlays = validatedOverlays.map((ov, idx) => {
  const staged = stagedOverlays[idx];
  const src = toProjectRelPath(projectDir, staged.src, `overlay ${ov.id}`);
  return { ...ov, src };
});

const stagedVoPath = path.join(projectDir, voiceoverRelSrc);
fs.mkdirSync(path.dirname(stagedVoPath), { recursive: true });
fs.copyFileSync(voPath, stagedVoPath);

const cues = transcribeWithHyperFrames({
  audioPath: stagedVoPath,
  projectDir,
  outJsonPath: path.join(projectDir, "assets/episode/transcript.json"),
  fallbackVttPath: vttPath
});

const musicAudioHtml = musicConfig
  ? `<audio id="${escapeHtml(musicConfig.id)}" src="${escapeHtml(musicConfig.src)}" data-start="${musicConfig.start}" data-duration="${musicConfig.duration}" data-volume="${musicConfig.volume}"></audio>`
  : "";

const sfxAudioHtml = sfxCues
  .map(
    (cue) =>
      `<audio id="${escapeHtml(cue.id)}" src="${escapeHtml(cue.src)}" data-start="${cue.start}" data-duration="${cue.duration}" data-volume="${cue.volume}"></audio>`
  )
  .join("\n    ");

const overlaysHtml = overlays
  .map((ov) => {
    const endAt = ov.start + ov.duration;
    return [
      `      <div id="${escapeHtml(ov.id)}-clip" class="clip" data-start="${ov.start}" data-duration="${ov.duration}" data-track-index="1" style="z-index:2;">`,
      `        <img id="${escapeHtml(ov.id)}" class="overlay-card" data-start="${ov.start}" data-end="${endAt.toFixed(2)}" src="${escapeHtml(ov.src)}" alt="${escapeHtml(ov.id)}" />`,
      `      </div>`
    ].join("\n");
  })
  .join("\n");

const cuesHtml = cues
  .map((cue, i) => {
    const start = assertNonNegativeFinite(cue.start, `cue[${i}].start`);
    const end = assertNonNegativeFinite(cue.end, `cue[${i}].end`);
    const dur = Math.max(0.15, end - start);
    const cls = cue.mode === "embed" ? "caption-line is-embed" : "caption-line";
    return `      <div id="cue-${i}" class="clip ${cls}" data-start="${start.toFixed(2)}" data-duration="${dur.toFixed(2)}" data-track-index="2" style="z-index:3;">${escapeHtml(cue.text)}</div>`;
  })
  .join("\n");

const musicDuckTweens = buildMusicDuckTweens(musicConfig, effectiveDurationSec);

const tweenSpecs = [musicDuckTweens]
  .filter(Boolean)
  .concat(
    overlays.map((ov) => {
      const endAt = ov.start + ov.duration;
      const fadeOutAt = Math.max(ov.start + 0.3, endAt - 0.2).toFixed(2);
      return `      tl.fromTo("#${ov.id}", { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1, duration: 0.25, ease: "back.out(1.5)" }, ${ov.start})
        .to("#${ov.id}", { opacity: 0, duration: 0.2, ease: "power2.in" }, ${fadeOutAt});`;
    })
  )
  .concat(
    cues.map((cue, i) => {
      const start = assertNonNegativeFinite(cue.start, `cue[${i}].start`);
      const end = assertNonNegativeFinite(cue.end, `cue[${i}].end`);
      const dur = Math.max(0.15, end - start);
      const fadeOutAt = Math.max(start + 0.08, start + dur - 0.06).toFixed(2);
      return `      tl.fromTo("#cue-${i}", { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.08, ease: "power2.out" }, ${start.toFixed(2)})
        .to("#cue-${i}", { opacity: 0, duration: 0.06 }, ${fadeOutAt});`;
    })
  )
  .join("\n");

const fps = assertPositiveFinite(manifest.fps ?? 30, "fps");

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=1080, initial-scale=1" />
  <title>${escapeHtml(manifest.episodeId)}</title>
  <script src="assets/vendor/gsap.min.js"></script>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; width: 1080px; height: 1920px; overflow: hidden; background: #000; font-family: system-ui, -apple-system, sans-serif; }
    #root { position: relative; width: 1080px; height: 1920px; overflow: hidden; }
    #bg-video { position: absolute; inset: 0; width: 1080px; height: 1920px; object-fit: cover; z-index: 1; }
    .overlay-card { position: absolute; left: 50%; top: 50%; width: 780px; max-height: 760px; object-fit: cover; border-radius: 24px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65); transform: translate(-50%, -50%) scale(0.8); opacity: 0; }
    .caption-line { position: absolute; left: 50%; bottom: 160px; transform: translateX(-50%); width: 920px; text-align: center; font-size: 56px; font-weight: 800; line-height: 1.15; color: #fff; text-shadow: 0 4px 18px rgba(0, 0, 0, 0.92); opacity: 0; }
    .caption-line.is-embed { font-size: 72px; color: #ffd43b; }
  </style>
</head>
<body>
  <div id="root" data-composition-id="root" data-width="1080" data-height="1920" data-fps="${fps}" data-start="0" data-duration="${effectiveDurationSec}">
    <video id="bg-video" class="clip" src="${escapeHtml(gameplayRelSrc)}" data-start="0" data-duration="${effectiveDurationSec}" data-track-index="0" muted playsinline></video>
    <audio id="vo-audio" src="${escapeHtml(voiceoverRelSrc)}" data-start="${voStartSec}" data-duration="${voDurationSec.toFixed(2)}" data-volume="${voVolume}"></audio>
    ${musicAudioHtml}
    ${sfxAudioHtml}
    <div id="overlays-layer" data-track-kind="graphics">
${overlaysHtml}
    </div>
    <div id="captions-host" data-track-kind="captions">
${cuesHtml}
    </div>
  </div>
  <script>
    (function () {
      const tl = gsap.timeline({ paused: true });
${tweenSpecs}
      window.__timelines = window.__timelines || {};
      window.__timelines["root"] = tl;
    })();
  </script>
</body>
</html>
`;

fs.writeFileSync(path.join(projectDir, "index.html"), html);
console.log(
  `Generated project/index.html (${effectiveDurationSec}s, music=${musicConfig ? musicConfig.src : "none"}, sfx=${sfxCues.length}, overlays=${overlays.length}, cues=${cues.length}).`
);
