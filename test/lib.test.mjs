import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildProfile, buildUpload, changedSchedules, list, mediaRefs, profileChanged, truthy } from "../src/lib.mjs";

test("list and truthy parse inputs", () => {
  assert.deepEqual(list("a.json\n b.json , c.json\n\n"), ["a.json", "b.json", "c.json"]);
  assert.equal(truthy("TRUE"), true);
  assert.equal(truthy("false"), false);
  assert.equal(truthy(undefined), false);
});

test("a schedule counts as changed when its folder changed", () => {
  const all = ["brand/campaigns/a/schedule.json", "brand/campaigns/b/schedule.json", "brand/campaigns/ab/schedule.json"];
  assert.deepEqual(changedSchedules(all, ["brand/campaigns/a/posts/01/x.png"]), ["brand/campaigns/a/schedule.json"]);
  assert.deepEqual(changedSchedules(all, ["brand/campaigns/b/schedule.json", "README.md"]), ["brand/campaigns/b/schedule.json"]);
  assert.deepEqual(changedSchedules(all, ["src/index.ts"]), []);
});

test("mediaRefs skips library references", () => {
  const s = { posts: [{ deliveries: [{ media: ["posts/1/a.png", "media:123"] }, { media: ["posts/1/a.png", "b.jpg"] }] }] };
  assert.deepEqual(mediaRefs(s), ["b.jpg", "posts/1/a.png"]);
});

test("buildUpload reports missing files, bad types and escapes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sf-"));
  await mkdir(path.join(dir, "posts"));
  await writeFile(path.join(dir, "posts", "ok.png"), Buffer.alloc(10));
  await writeFile(path.join(dir, "notes.txt"), "x");
  const schedule = { version: 1, posts: [{ deliveries: [{ media: ["posts/ok.png", "posts/missing.png", "notes.txt", "../outside.png"] }] }] };
  await writeFile(path.join(dir, "schedule.json"), JSON.stringify(schedule));
  const r = await buildUpload(path.join(dir, "schedule.json"), dir);
  assert.ok(r.problems);
  assert.equal(r.problems.length, 3);
  assert.match(r.problems.join("\n"), /missing\.png.*not found/);
  assert.match(r.problems.join("\n"), /notes\.txt.*only PNG/);
  assert.match(r.problems.join("\n"), /outside\.png.*inside/);

  await writeFile(path.join(dir, "schedule.json"), JSON.stringify({ version: 1, posts: [{ deliveries: [{ media: ["posts/ok.png"] }] }] }));
  const ok = await buildUpload(path.join(dir, "schedule.json"), dir);
  assert.equal(ok.files.length, 1);
  assert.ok(ok.form.get("posts/ok.png"));
  assert.ok(ok.form.get("schedule"));
});

test("buildProfile joins the guideline files and attaches the logo", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sf-profile-"));
  await mkdir(path.join(dir, "brand", "guidelines"), { recursive: true });
  await mkdir(path.join(dir, "shipfluence"));
  await writeFile(path.join(dir, "brand", "guidelines", "voice.md"), "# Voice\nPlain.\n");
  await writeFile(path.join(dir, "brand", "guidelines", "identity.md"), "# Identity\nA coffee roaster.\n");
  await writeFile(path.join(dir, "brand", "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  await writeFile(
    path.join(dir, "shipfluence", "brand.json"),
    JSON.stringify({ brand: "acme", guidelines: ["brand/guidelines/identity.md", "brand/guidelines/voice.md"], logo: "brand/logo.svg", language: "de" }),
  );
  const r = await buildProfile("shipfluence/brand.json", dir);
  assert.equal(r.problems, undefined);
  assert.deepEqual(r.sources, ["shipfluence/brand.json", "brand/guidelines/identity.md", "brand/guidelines/voice.md", "brand/logo.svg"]);
  assert.equal(r.profile.guidelines, "<!-- brand/guidelines/identity.md -->\n\n# Identity\nA coffee roaster.\n\n<!-- brand/guidelines/voice.md -->\n\n# Voice\nPlain.");
  assert.equal(r.profile.language, "de");
  assert.equal(r.logo, true);
  assert.deepEqual(JSON.parse(r.form.get("profile")), r.profile);
  assert.equal(r.form.get("logo").type, "image/svg+xml");
  assert.ok(profileChanged(r.sources, ["brand/guidelines/voice.md"]));
  assert.ok(!profileChanged(r.sources, ["shipfluence/campaigns/a/schedule.json"]));
});

test("buildProfile reports missing paths, escapes, unknown fields and the size limit", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sf-profile-"));
  await writeFile(path.join(dir, "big.md"), "x".repeat(60_001));
  await writeFile(path.join(dir, "logo.gif"), "GIF89a");
  await writeFile(path.join(dir, "brand.json"), JSON.stringify({ guidelines: ["big.md", "missing.md", "../outside.md"], logo: "logo.gif", colour: "red" }));
  const r = await buildProfile("brand.json", dir);
  const text = (r.problems ?? []).join("\n");
  for (const want of ["unknown field(s) colour", '"missing.md" does not exist', '"../outside.md" must be a path inside the repository', "60,000", "PNG, JPEG, WebP or SVG"])
    assert.ok(text.includes(want), `${want} in:\n${text}`);
});
