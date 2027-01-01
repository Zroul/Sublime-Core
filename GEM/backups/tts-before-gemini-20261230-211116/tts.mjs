import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export function synthesizeEdgeTts({ text, voice, rate, outMp3, outVtt }) {
  fs.mkdirSync(path.dirname(outMp3), { recursive: true });
  const args = [
    "--voice", voice || "en-US-GuyNeural",
    "--text", text,
    "--write-media", outMp3,
    "--write-subtitles", outVtt
  ];
  if (rate) args.push("--rate", rate);

  execFileSync("edge-tts", args, { stdio: "inherit" });

  if (!fs.existsSync(outMp3) || fs.statSync(outMp3).size === 0) {
    throw new Error(`edge-tts failed to produce non-empty audio at ${outMp3}`);
  }
  return { outMp3, outVtt };
}
