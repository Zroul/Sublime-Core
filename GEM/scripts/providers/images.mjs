import fs from "node:fs";
import path from "node:path";

function resolveSafeOverlayFile(overlaysRootDir, fileName) {
  if (typeof fileName !== "string" || fileName.trim().length === 0) {
    throw new Error("Missing overlay file name in manifest.");
  }
  const raw = fileName.trim();
  if (
    raw.startsWith("/") ||
    raw.startsWith("\\") ||
    /^[a-zA-Z]:/.test(raw) ||
    raw.includes("\0")
  ) {
    throw new Error(`Absolute, drive-qualified, or UNC overlay path rejected: ${fileName}`);
  }
  const normalized = raw.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`Overlay path traversal rejected: ${fileName}`);
  }
  const safeRel = segments.filter((seg) => seg.length > 0 && seg !== ".").join("/");
  if (!safeRel) {
    throw new Error(`Invalid overlay file name: ${fileName}`);
  }
  const rootResolved = path.resolve(overlaysRootDir);
  const abs = path.resolve(rootResolved, safeRel);
  const rel = path.relative(rootResolved, abs).replaceAll("\\", "/");
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Overlay path escapes overlays directory: ${fileName}`);
  }
  return rel;
}

export function stageEpisodeAssets({ episodeDir, manifest, projectDir }) {
  const epAssetsDir = path.join(projectDir, "assets/episode");
  const overlaysOutDir = path.join(epAssetsDir, "overlays");
  fs.rmSync(overlaysOutDir, { recursive: true, force: true });
  fs.mkdirSync(overlaysOutDir, { recursive: true });

  const vendorDest = path.join(projectDir, "assets/vendor/gsap.min.js");
  const vendorSrc = path.resolve("node_modules/gsap/dist/gsap.min.js");
  if (!fs.existsSync(vendorSrc)) {
    throw new Error(`Missing local GSAP at ${vendorSrc}. Run npm install first.`);
  }
  fs.mkdirSync(path.dirname(vendorDest), { recursive: true });
  fs.copyFileSync(vendorSrc, vendorDest);

  const overlaysRootDir = path.join(episodeDir, "assets/overlays");

  return (manifest.overlays || []).map((ov, idx) => {
    const safeFile = resolveSafeOverlayFile(overlaysRootDir, ov.file);
    const src = path.join(overlaysRootDir, safeFile);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing overlay image: ${src}`);
    }
    const dest = path.join(overlaysOutDir, safeFile);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return {
      id: ov.id || `ov-${idx + 1}`,
      src: `assets/episode/overlays/${safeFile}`,
      start: Number(ov.start),
      duration: Number(ov.duration)
    };
  });
}
