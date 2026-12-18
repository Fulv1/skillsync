import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildDeterministicZip, crc32 } from "../dist/core/zip.js";
import {
  checkSkills,
  computeTreeHash,
  fanoutSkills,
  getStatusRows,
  linkRepoSkills,
  packSkills,
  pullSkillsFromLive,
} from "../dist/core/engine.js";

test("crc32 matches IEEE 802.3 standard vector ('123456789' -> 0xCBF43926)", () => {
  assert.equal(crc32(Buffer.from("123456789", "utf8")), 0xcbf43926);
});

test("buildDeterministicZip produces valid reproducible ZIP archives readable by system unzip", () => {
  const z1 = buildDeterministicZip([
    { archivePath: "alpha/SKILL.md", data: Buffer.from("# Alpha Skill\n".repeat(20), "utf8") },
    { archivePath: "alpha/notes.txt", data: Buffer.from("tiny", "utf8") },
  ]);
  const z2 = buildDeterministicZip([
    { archivePath: "alpha/SKILL.md", data: Buffer.from("# Alpha Skill\n".repeat(20), "utf8") },
    { archivePath: "alpha/notes.txt", data: Buffer.from("tiny", "utf8") },
  ]);
  assert.deepEqual(z1, z2, "ZIP output must be byte-for-byte deterministic");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-zip-"));
  try {
    const zPath = path.join(tmpDir, "alpha.skill");
    fs.writeFileSync(zPath, z1);
    const listOut = execFileSync("/usr/bin/unzip", ["-t", zPath], { encoding: "utf8" });
    assert.match(listOut, /No errors detected/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("computeTreeHash changes whenever file contents or relative paths change", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-hash-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "SKILL.md"), "v1");
    const h1 = computeTreeHash(tmpDir);
    fs.writeFileSync(path.join(tmpDir, "SKILL.md"), "v2");
    const h2 = computeTreeHash(tmpDir);
    assert.notEqual(h1, h2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("status, pull, link, and pack lifecycle works end-to-end in isolated directories", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-life-"));
  try {
    const repoDir = path.join(tmpDir, "repo-personal");
    const liveDir = path.join(tmpDir, "live-cache", "demo-skill");
    const primaryDir = path.join(tmpDir, "primary-skills");
    const agentsDir = path.join(tmpDir, "agents-skills");

    fs.mkdirSync(path.join(repoDir, "skills", "demo-skill"), { recursive: true });
    fs.mkdirSync(liveDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "demo-skill", "SKILL.md"), "# Old\n");
    // Ensure live copy has strictly newer mtime
    const future = new Date(Date.now() + 10_000);
    fs.writeFileSync(path.join(liveDir, "SKILL.md"), "# Updated Live\n");
    fs.utimesSync(path.join(liveDir, "SKILL.md"), future, future);

    const cfg = {
      repos: { personal: { path: repoDir, strict: true } },
      primary_skills_dir: primaryDir,
      agents_skills_dir: agentsDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [path.join(tmpDir, "live-cache", "%s")],
    };

    const st1 = getStatusRows(cfg);
    assert.equal(st1[0].status, "live-newer");

    const pulled = pullSkillsFromLive(cfg, ["demo-skill"]);
    assert.equal(pulled[0].pulled, true);
    assert.equal(getStatusRows(cfg)[0].status, "in-sync");

    const lnk = linkRepoSkills(cfg);
    assert.equal(lnk.linked.length, 1);
    assert.ok(fs.lstatSync(path.join(primaryDir, "demo-skill")).isSymbolicLink());

    const packed = packSkills(cfg);
    assert.equal(packed.length, 1);
    assert.ok(fs.existsSync(packed[0].archivePath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("fanoutSkills symlinks regular skills, materializes explicit-only skills, and prunes broken links", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-fan-"));
  try {
    const srcDir = path.join(tmpDir, "src-skills");
    const agentsDir = path.join(tmpDir, "agents-skills");
    fs.mkdirSync(path.join(srcDir, "auto-skill"), { recursive: true });
    fs.mkdirSync(path.join(srcDir, "manual-skill"), { recursive: true });
    fs.mkdirSync(agentsDir, { recursive: true });

    fs.writeFileSync(path.join(srcDir, "auto-skill", "SKILL.md"), "---\nname: auto\n---\nBody\n");
    fs.writeFileSync(
      path.join(srcDir, "manual-skill", "SKILL.md"),
      "---\nname: manual\ndisable-model-invocation: true\n---\nExplicit body\n",
    );
    // Plant a broken symlink in agentsDir
    fs.symlinkSync(path.join(tmpDir, "gone"), path.join(agentsDir, "stale-link"));

    const cfg = {
      repos: {},
      primary_skills_dir: srcDir,
      agents_skills_dir: agentsDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
      include_plugins: false,
    };

    const res = fanoutSkills(cfg, true);
    assert.equal(res.prunedBroken, 1);
    assert.equal(res.newlyLinked, 2);
    assert.ok(fs.lstatSync(path.join(agentsDir, "auto-skill")).isSymbolicLink());
    assert.ok(!fs.lstatSync(path.join(agentsDir, "manual-skill")).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(agentsDir, "manual-skill", "agents", "openai.yaml")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkSkills detects embedded secret tokens in any repository", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-sec-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(path.join(repoDir, "skills", "leaky"), { recursive: true });
    const fakeGh = "ghp_" + "A".repeat(28);
    fs.writeFileSync(path.join(repoDir, "skills", "leaky", "SKILL.md"), `token=${fakeGh}\n`);
    const cfg = {
      repos: { work: { path: repoDir, strict: false } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
      include_plugins: false,
    };
    const res = checkSkills(cfg, { cfgDir: tmpDir });
    assert.equal(res.ok, false);
    assert.equal(res.findings[0].kind, "SECRET");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkSkills enforces plain and regex banned terms on strict repositories", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-ban-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(path.join(repoDir, "skills", "s1"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "s1", "SKILL.md"), "Confidential acmecorp reference.\n");
    fs.writeFileSync(path.join(tmpDir, "banned.txt"), "# banned\nre:\\bacmecorp\\b\n");
    const cfg = {
      repos: { personal: { path: repoDir, strict: true } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
      include_plugins: false,
    };
    const res = checkSkills(cfg, { cfgDir: tmpDir });
    assert.equal(res.ok, false);
    assert.equal(res.findings[0].kind, "BANNED");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkSkills passes cleanly when skills contain neither secrets nor banned terms", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-ok-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(path.join(repoDir, "skills", "clean"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "clean", "SKILL.md"), "# Clean generic skill\n");
    fs.writeFileSync(path.join(tmpDir, "banned.txt"), "forbidden_word\n");
    const cfg = {
      repos: { personal: { path: repoDir, strict: true } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
      include_plugins: false,
    };
    const res = checkSkills(cfg, { cfgDir: tmpDir });
    assert.equal(res.ok, true);
    assert.equal(res.findings.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
