import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

function parseVttTime(ts) {
  const clean = ts.trim().split(/\s+/)[0].replace(",", ".");
  const parts = clean.split(":");
  const sec = Number(parts.pop());
  const min = Number(parts.pop() || 0);
  const hr = Number(parts.pop() || 0);
  if (!Number.isFinite(sec) || !Number.isFinite(min) || !Number.isFinite(hr)) {
    throw new Error(`Invalid VTT timestamp: "${ts}"`);
  }
  return hr * 3600 + min * 60 + sec;
}

function parseVttCues(vttText) {
  const blocks = vttText.replace(/\r/g, "").split(/\n\n+/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const timingLine = lines.find((l) => l.includes("-->"));
    if (!timingLine) continue;
    const [rawStart, rawEnd] = timingLine.split("-->");
    const text = lines.slice(lines.indexOf(timingLine) + 1).join(" ").trim();
    if (!text) continue;
    const start = parseVttTime(rawStart);
    const end = parseVttTime(rawEnd);
    if (end <= start) continue;
    cues.push({ start, end, text });
  }
  return cues;
}

function normalizeWordEntries(entries) {
  const words = entries
    .map((item) => ({
      text: String(item.text ?? item.word ?? "").trim(),
      start: Number(item.start),
      end: Number(item.end)
    }))
    .filter(
      (w) =>
        w.text.length > 0 &&
        Number.isFinite(w.start) &&
        Number.isFinite(w.end) &&
        w.end >= w.start
    );

  if (words.length === 0) return null;

  const cues = [];
  for (let i = 0; i < words.length; i += 4) {
    const slice = words.slice(i, i + 4);
    cues.push({
      start: slice[0].start,
      end: Math.max(slice[0].start + 0.15, slice[slice.length - 1].end),
      text: slice.map((x) => x.text).join(" "),
      mode: cues.length === 1 ? "embed" : "rail"
    });
  }
  return cues;
}

export function transcribeWithHyperFrames({
  audioPath,
  projectDir,
  outJsonPath,
  fallbackVttPath
}) {
  if (!fs.existsSync(audioPath)) {
    throw new Error(`Missing voiceover audio for transcription: ${audioPath}`);
  }
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });

  let cliSucceeded = false;
  try {
    execFileSync("npx", ["hyperframes", "transcribe", audioPath], {
      cwd: projectDir,
      stdio: "inherit"
    });
    cliSucceeded = true;
  } catch (err) {
    console.warn(`hyperframes transcribe failed (${err.message}); checking VTT fallback.`);
  }

  const candidatePaths = [
    outJsonPath,
    path.join(projectDir, "transcript.json"),
    path.join(path.dirname(audioPath), "transcript.json")
  ];

  if (cliSucceeded) {
    for (const candidate of candidatePaths) {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
      if (Array.isArray(parsed)) {
        const wordCues = normalizeWordEntries(parsed);
        if (wordCues) {
          if (path.resolve(candidate) !== path.resolve(outJsonPath)) {
            fs.copyFileSync(candidate, outJsonPath);
          }
          return wordCues;
        }
      }
    }
  }

  if (fallbackVttPath && fs.existsSync(fallbackVttPath)) {
    const vttCues = parseVttCues(fs.readFileSync(fallbackVttPath, "utf8"));
    if (vttCues.length > 0) {
      const cues = vttCues.map((c, i) => ({ ...c, mode: i === 1 ? "embed" : "rail" }));
      fs.writeFileSync(outJsonPath, JSON.stringify(cues, null, 2));
      return cues;
    }
  }

  throw new Error(
    `Unable to obtain real caption timestamps from hyperframes transcribe or VTT fallback (${fallbackVttPath}).`
  );
}
