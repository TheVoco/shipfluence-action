import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildUpload, changedSchedules, list, mediaRefs, truthy } from "../src/lib.mjs";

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
