/**
 * ShipFluence schedule import — GitHub Action entry point (runs on node24).
 *
 * Syncs the brand profile (shipfluence/brand.json: guidelines, logo, colours)
 * through POST /api/v1/brand, then imports one or more schedule.json files
 * (https://www.shipfluence.eu/llms-full.txt) with their images through
 * POST /api/v1/import. Zero dependencies: Node's fetch, FormData, Blob and fs.glob.
 *
 * Also runs locally:
 *   INPUT_TOKEN=sf_… INPUT_DRY-RUN=true node src/main.mjs shipfluence/campaigns/x/schedule.json
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { glob } from "node:fs/promises";

import { buildProfile, buildUpload, changedSchedules, DEFAULT_BRAND_PROFILE, list, profileChanged, truthy } from "./lib.mjs";

const VERSION = "1.2.0";
/** Where campaigns live; `brand/campaigns/` is the layout of v1.0 setups, still found. */
const DEFAULT_SCHEDULES = ["shipfluence/campaigns/*/schedule.json", "brand/campaigns/*/schedule.json"];
const IN_ACTIONS = process.env.GITHUB_ACTIONS === "true";
const input = (name, fallback = "") => (process.env[`INPUT_${name.toUpperCase()}`] ?? fallback).trim();
const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const log = (kind, msg) => (IN_ACTIONS ? console.log(`::${kind}::${esc(msg)}`) : console[kind === "error" ? "error" : "warn"](`${kind}: ${msg}`));
const setOutput = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${String(v).replace(/\r?\n/g, " ")}\n`);
const summary = (md) => process.env.GITHUB_STEP_SUMMARY && appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");

/** The commit to compare with: the PR base, or the commit before the push. Null = unknown (import everything). */
function baseCommit() {
  try {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"));
    const sha = event.pull_request?.base?.sha ?? event.before;
    if (!sha || /^0+$/.test(sha)) return null;
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
    return sha;
  } catch {
    return null;
  }
}

function changedFiles(base) {
  const out = execFileSync("git", ["diff", "--name-only", "--no-renames", base, "HEAD"], { encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

/** The repository this runs in (https://github.com/owner/name), so ShipFluence can show which repository feeds a brand. */
function repositoryUrl() {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo } = process.env;
  return IN_ACTIONS && server && repo ? `${server.replace(/\/+$/, "")}/${repo}` : "";
}

/** POSTs a multipart body, retrying gateway errors (both endpoints are idempotent). Returns { ok, body } or { ok: false, error, problems }. */
async function send(url, form, token) {
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "User-Agent": `shipfluence-action/${VERSION}`,
          ...(repositoryUrl() ? { "X-ShipFluence-Repository": repositoryUrl() } : {}),
        },
        body: form,
        signal: AbortSignal.timeout(300_000),
      });
      if (![502, 503, 504].includes(res.status) || attempt >= 3) break;
      console.log(`Server answered ${res.status}; retrying (${attempt}/2)…`);
    } catch (err) {
      if (attempt >= 3) return { ok: false, error: `Could not reach ${url.origin}: ${err.cause?.message ?? err.message}`, problems: [] };
      console.log(`Request failed; retrying (${attempt}/2)…`);
    }
    // Imports and profile syncs are idempotent, so retrying after a gateway error is safe.
    await new Promise((r) => setTimeout(r, attempt * 5_000));
  }
  const raw = await res.text();
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {}
  if (!res.ok || !body) {
    const hint = { 401: " — check the token (revoked, or from another workspace?)", 402: " — the workspace's trial has ended; choose a plan", 404: " — check the brand slug", 429: " — rate limited; try again later" }[res.status] ?? "";
    return { ok: false, error: `${res.status}: ${body?.error ?? raw.slice(0, 300)}${hint}`, problems: Array.isArray(body?.problems) ? body.problems : [] };
  }
  return { ok: true, body };
}

function endpoint(apiUrl, route, { brand, dryRun }) {
  const url = new URL(`${apiUrl}${route}`);
  if (brand) url.searchParams.set("brand", brand);
  if (dryRun) url.searchParams.set("dryRun", "1");
  return url;
}

async function importOne(file, { token, apiUrl, brand, dryRun }) {
  const built = await buildUpload(file);
  if (built.problems) return { file, ok: false, error: `${built.problems.length} problem(s) before upload`, problems: built.problems };
  console.log(`${dryRun ? "Validating" : "Importing"} ${file} (${built.files.length} file(s), ${(built.total / 1048576).toFixed(1)} MB)`);
  const r = await send(endpoint(apiUrl, "/api/v1/import", { brand, dryRun }), built.form, token);
  return r.ok ? { file, ok: true, ...r.body } : { file, ...r };
}

async function syncProfile(built, file, { token, apiUrl, brand, dryRun }) {
  console.log(`${dryRun ? "Validating" : "Syncing"} the brand profile ${file} (${built.sources.length - 1} file(s) it names)`);
  const r = await send(endpoint(apiUrl, "/api/v1/brand", { brand, dryRun }), built.form, token);
  return r.ok ? { file, ok: true, ...r.body } : { file, ...r };
}

async function main() {
  const token = input("token");
  const apiUrl = (input("api-url") || "https://www.shipfluence.eu").replace(/\/+$/, "");
  const brand = input("brand");
  const dryRun = truthy(input("dry-run"));
  const patterns = [...list(input("schedules")), ...list(input("schedule")), ...process.argv.slice(2)];
  if (!patterns.length) patterns.push(...DEFAULT_SCHEDULES);

  const all = new Set();
  for (const p of patterns) for await (const f of glob(p)) all.add(f.split("\\").join("/"));
  let files = [...all].sort();

  // The brand profile: validated whenever the file exists (a broken path fails the run), sent when it changed.
  const profileInput = input("brand-profile") || DEFAULT_BRAND_PROFILE;
  const profileFile = /^(none|false|off)$/i.test(profileInput) ? null : profileInput;
  let profile = profileFile && existsSync(profileFile) ? await buildProfile(profileFile) : null;
  if (profile?.problems) {
    for (const p of profile.problems) log("error", `${profileFile}: ${p}`);
    process.exit(1);
  }

  if (truthy(input("changed-only"))) {
    const base = baseCommit();
    if (base) {
      const changed = changedFiles(base);
      files = changedSchedules(files, changed);
      console.log(`Changed since ${base.slice(0, 7)}: ${files.length ? files.join(", ") : "no schedule"}`);
      if (profile && !profileChanged(profile.sources, changed)) {
        console.log(`The brand profile (${profileFile} and the files it names) did not change.`);
        profile = null;
      }
    } else console.log("No base commit to compare with (first push, or shallow checkout without history): importing every schedule.");
  }
  setOutput("schedules", JSON.stringify(files));
  if (!files.length && !profile) {
    console.log(`Nothing to send: no schedule to import (patterns: ${patterns.join(", ")}) and no brand profile change.`);
    return;
  }

  if (!token) {
    // Pull requests from forks get no secrets: validate nothing rather than fail every outside contribution.
    if (dryRun) {
      log("warning", "No ShipFluence token (pull requests from forks get no secrets) — skipping the dry run.");
      return;
    }
    log("error", "No token: pass `token: ${{ secrets.SHIPFLUENCE_TOKEN }}` (ShipFluence → Settings → API tokens).");
    process.exit(1);
  }
  if (!token.startsWith("sf_")) {
    log("error", 'The token should start with "sf_" — create one under Settings → API tokens in ShipFluence.');
    process.exit(1);
  }

  // The profile first, so drafts made from the new campaigns already use the new guidelines.
  let profileResult = null;
  if (profile) {
    profileResult = await syncProfile(profile, profileFile, { token, apiUrl, brand, dryRun });
    if (profileResult.ok) {
      const what = dryRun ? `valid (${profileResult.fields.join(", ")})` : profileResult.changed.length ? `updated ${profileResult.changed.join(", ")}` : "unchanged";
      console.log(`✓ ${profileFile}: brand ${profileResult.brand} — ${what}.`);
      summary(`### ShipFluence brand profile\n\n\`${profileFile}\` → brand **${profileResult.brand}**: ${what}.\n`);
    } else {
      log("error", `${profileFile}: ${profileResult.error}`);
      for (const p of profileResult.problems) log("error", `${profileFile}: ${p}`);
      summary(`### ShipFluence brand profile\n\n\`${profileFile}\`: ❌ ${profileResult.error}\n`);
    }
  }
  setOutput("profile", profileResult ? (profileResult.ok ? (dryRun ? "valid" : profileResult.changed.length ? "updated" : "unchanged") : "failed") : "skipped");

  const results = [];
  for (const f of files) results.push(await importOne(f, { token, apiUrl, brand, dryRun }));

  const rows = results.map((r) =>
    r.ok
      ? `| \`${r.file}\` | ✅ | ${r.created ?? 0} | ${r.updated ?? 0} | ${r.cancelled ?? 0} | ${r.skippedPublished ?? 0} |`
      : `| \`${r.file}\` | ❌ ${r.error.replace(/\|/g, "\\|")} | | | | |`,
  );
  if (rows.length) summary(
    [`### ShipFluence ${dryRun ? "dry run" : "import"}`, "", "| schedule | result | created | updated | cancelled | kept (published) |", "|---|---|---|---|---|---|", ...rows].join("\n"),
  );
  let failed = 0;
  for (const r of results) {
    if (r.ok) {
      console.log(
        dryRun
          ? `✓ ${r.file}: valid — ${r.created ?? 0} deliveries would be imported.`
          : `✓ ${r.file}: campaign ${r.campaignId} — ${r.created} created, ${r.updated} updated, ${r.cancelled} cancelled, ${r.skippedPublished} kept (published).`,
      );
      for (const w of r.warnings ?? []) log("warning", `${r.file}: ${w}`);
    } else {
      failed++;
      log("error", `${r.file}: ${r.error}`);
      for (const p of r.problems) log("error", `${r.file}: ${p}`);
    }
  }
  const one = results.length === 1 && results[0].ok ? results[0] : null;
  setOutput("campaign-id", one?.campaignId ?? "");
  setOutput("imported", results.filter((r) => r.ok).length);
  setOutput("failed", failed);
  if (failed || profileResult?.ok === false) process.exit(1);
}

main().catch((err) => {
  log("error", err?.stack ?? String(err));
  process.exit(1);
});
