/**
 * Pure helpers (unit-tested in test/lib.test.mjs): input parsing, which
 * schedules changed, the multipart body. No GitHub or network calls here.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

/** Server-side limits (checked here too, to fail fast with a useful message). */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
export const CONTENT_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

export const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

/** A multi-line or comma-separated input → its non-empty entries. */
export const list = (v) =>
  String(v ?? "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

const posix = (p) => p.split(path.sep).join("/");

/**
 * Which schedules to import, given every schedule file and the files changed
 * since the base. A schedule counts as changed when anything in its folder
 * (or below) changed: the JSON or one of its images.
 */
export function changedSchedules(schedules, changedFiles) {
  const changed = changedFiles.map(posix);
  return schedules.filter((s) => {
    const dir = posix(path.dirname(s));
    const prefix = dir === "." ? "" : `${dir}/`;
    return changed.some((f) => f === posix(s) || f.startsWith(prefix));
  });
}

/** Every media path in a schedule that is a file (not a library reference "media:<uuid>"). */
export function mediaRefs(schedule) {
  const refs = new Set();
  for (const post of Array.isArray(schedule?.posts) ? schedule.posts : []) {
    for (const d of Array.isArray(post?.deliveries) ? post.deliveries : []) {
      for (const m of Array.isArray(d?.media) ? d.media : []) {
        if (typeof m === "string" && m && !m.startsWith("media:")) refs.add(m);
      }
    }
  }
  return [...refs].sort();
}

/**
 * Reads a schedule and its files and builds the request body. Returns
 * { form, files, total } or { problems } — never throws for bad input.
 */
export async function buildUpload(schedulePath, cwd = process.cwd()) {
  let text;
  try {
    text = await readFile(schedulePath, "utf8");
  } catch (err) {
    return { problems: [`Cannot read ${schedulePath}: ${err.message}`] };
  }
  let schedule;
  try {
    schedule = JSON.parse(text);
  } catch (err) {
    return { problems: [`${schedulePath} is not valid JSON: ${err.message}`] };
  }
  if (!schedule || typeof schedule !== "object" || !Array.isArray(schedule.posts)) {
    return { problems: [`${schedulePath} does not look like a schedule (no "posts" array). Format: https://www.shipfluence.eu/llms-full.txt`] };
  }

  const baseDir = path.dirname(path.resolve(cwd, schedulePath));
  const problems = [];
  const files = [];
  let total = Buffer.byteLength(text);
  for (const ref of mediaRefs(schedule)) {
    const abs = path.resolve(baseDir, ref);
    if (!abs.startsWith(baseDir + path.sep)) {
      problems.push(`"${ref}": must be inside the schedule's folder.`);
      continue;
    }
    let info;
    try {
      info = await stat(abs);
    } catch {
      problems.push(`"${ref}": file not found (looked for ${posix(path.relative(cwd, abs))}).`);
      continue;
    }
    if (!info.isFile()) {
      problems.push(`"${ref}": not a file.`);
      continue;
    }
    const ext = path.extname(abs).toLowerCase();
    if (!CONTENT_TYPES[ext]) problems.push(`"${ref}": only PNG, JPEG, WebP and GIF images are accepted.`);
    if (info.size > MAX_FILE_BYTES) problems.push(`"${ref}": ${(info.size / 1048576).toFixed(1)} MB — images may be at most 8 MB.`);
    total += info.size;
    files.push({ ref, abs, ext, size: info.size });
  }
  if (total > MAX_TOTAL_BYTES) problems.push(`The upload would be ${(total / 1048576).toFixed(0)} MB; the limit is 200 MB per import.`);
  if (problems.length) return { problems };

  const form = new FormData();
  form.append("schedule", text);
  for (const f of files) {
    // The field NAME is the path exactly as written in the schedule: that is how the server matches it.
    form.append(f.ref, new Blob([await readFile(f.abs)], { type: CONTENT_TYPES[f.ext] }), path.basename(f.abs));
  }
  return { form, files, total };
}
