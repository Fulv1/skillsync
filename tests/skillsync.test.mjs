import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildDeterministicZip, crc32 } from "../dist/core/zip.js";
import {
  checkSkills,
  computeTreeHash,
  diffSkills,
  fanoutSkills,
  formatUnifiedDiff,
  getStatusRows,
  linkRepoSkills,
  packSkills,
  pullSkillsFromLive,
  verifyPackedArchives,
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

    fs.writeFileSync(path.join(tmpDir, "banned.txt"), "# isolated banned list\n");
    const st1 = getStatusRows(cfg);
    assert.equal(st1[0].status, "live-newer");

    const pulled = pullSkillsFromLive(cfg, ["demo-skill"], undefined, { cfgDir: tmpDir });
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

test("formatUnifiedDiff and diffSkills produce accurate hunks across modified, added, and deleted files", () => {
  const d = formatUnifiedDiff("SKILL.md", "line1\nold\nline3\n", "line1\nnew\nextra\nline3\n");
  assert.equal(d.added, 2);
  assert.equal(d.removed, 1);
  assert.match(d.patch, /-old/);
  assert.match(d.patch, /\+new/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-diff-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    const liveDir = path.join(tmpDir, "live", "alpha");
    fs.mkdirSync(path.join(repoDir, "skills", "alpha", "refs"), { recursive: true });
    fs.mkdirSync(liveDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "alpha", "SKILL.md"), "# V1\n");
    fs.writeFileSync(path.join(repoDir, "skills", "alpha", "refs", "obsolete.md"), "remove me\n");

    const future = new Date(Date.now() + 10_000);
    fs.writeFileSync(path.join(liveDir, "SKILL.md"), "# V2\nAdded line\n");
    fs.writeFileSync(path.join(liveDir, "added.md"), "brand new\n");
    fs.utimesSync(path.join(liveDir, "SKILL.md"), future, future);
    fs.writeFileSync(path.join(tmpDir, "banned.txt"), "secretclient\n");

    const cfg = {
      repos: { personal: { path: repoDir, strict: true } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [path.join(tmpDir, "live", "%s")],
    };

    const reps = diffSkills(cfg, undefined, { cfgDir: tmpDir });
    assert.equal(reps.length, 1);
    assert.equal(reps[0].diff.files.length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("pullSkillsFromLive blocks tainted live copies with banned terms and mirrors file deletions when clean", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-pullguard-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    const liveDir = path.join(tmpDir, "live", "guarded");
    fs.mkdirSync(path.join(repoDir, "skills", "guarded"), { recursive: true });
    fs.mkdirSync(liveDir, { recursive: true });

    fs.writeFileSync(path.join(repoDir, "skills", "guarded", "SKILL.md"), "# Clean\n");
    fs.writeFileSync(path.join(repoDir, "skills", "guarded", "old-ref.md"), "stale\n");
    fs.writeFileSync(path.join(tmpDir, "banned.txt"), "confidential_client\n");

    // 1. Live copy contains banned term -> blocked!
    fs.writeFileSync(path.join(liveDir, "SKILL.md"), "# Leak confidential_client\n");
    const cfg = {
      repos: { personal: { path: repoDir, strict: true } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [path.join(tmpDir, "live", "%s")],
    };

    const blocked = pullSkillsFromLive(cfg, ["guarded"], undefined, { cfgDir: tmpDir });
    assert.equal(blocked[0].pulled, false);
    assert.equal(blocked[0].policyFindings.length, 1);
    assert.equal(fs.readFileSync(path.join(repoDir, "skills", "guarded", "SKILL.md"), "utf8"), "# Clean\n");

    // 2. Clean live copy (and `old-ref.md` absent in live) -> pulled AND `old-ref.md` pruned -> in-sync!
    fs.writeFileSync(path.join(liveDir, "SKILL.md"), "# Clean v2\n");
    const okPull = pullSkillsFromLive(cfg, ["guarded"], undefined, { cfgDir: tmpDir });
    assert.equal(okPull[0].pulled, true);
    assert.ok(!fs.existsSync(path.join(repoDir, "skills", "guarded", "old-ref.md")));
    assert.equal(getStatusRows(cfg)[0].status, "in-sync");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("multi-target fanout propagates skills across multiple enabled target directories", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-multi-"));
  try {
    const srcDir = path.join(tmpDir, "src");
    const tAgents = path.join(tmpDir, "t-agents");
    const tCursor = path.join(tmpDir, "t-cursor");
    fs.mkdirSync(path.join(srcDir, "net-audit"), { recursive: true });
    fs.writeFileSync(path.join(srcDir, "net-audit", "SKILL.md"), "# Net Audit\n");

    const cfg = {
      repos: {},
      primary_skills_dir: srcDir,
      agents_skills_dir: tAgents,
      fanout_targets: {
        agents: { id: "agents", label: "Agents", path: tAgents, enabled: true },
        cursor: { id: "cursor", label: "Cursor", path: tCursor, enabled: true },
      },
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
      include_plugins: false,
    };

    const res = fanoutSkills(cfg, true);
    assert.equal(res.perTarget.agents.newlyLinked, 1);
    assert.equal(res.perTarget.cursor.newlyLinked, 1);
    assert.ok(fs.existsSync(path.join(tAgents, "net-audit", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(tCursor, "net-audit", "SKILL.md")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("packSkills writes SHA256SUMS + Ed25519 signature and verifyPackedArchives detects tampering", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-sign-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(path.join(repoDir, "skills", "signed-skill"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "signed-skill", "SKILL.md"), "# Signed Skill\n");

    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    const privPath = path.join(tmpDir, "sign.pem");
    fs.writeFileSync(privPath, privateKey.export({ type: "pkcs8", format: "pem" }));

    const cfg = {
      repos: { personal: { path: repoDir, strict: false } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
    };

    const packed = packSkills(cfg, { signingKeyPath: privPath });
    assert.equal(packed[0].signed, true);
    assert.ok(fs.existsSync(path.join(repoDir, "dist", "SHA256SUMS")));
    assert.ok(fs.existsSync(path.join(repoDir, "dist", "SHA256SUMS.sig")));

    const vOk = verifyPackedArchives(cfg);
    assert.equal(vOk.ok, true);
    assert.equal(vOk.verifiedCount, 1);
    assert.deepEqual(vOk.signatureVerifiedRepos, ["personal"]);

    // Tamper with 1 byte of the .skill archive -> verification must fail!
    const zPath = packed[0].archivePath;
    const buf = fs.readFileSync(zPath);
    buf[buf.length - 1] ^= 0xff;
    fs.writeFileSync(zPath, buf);

    const vBad = verifyPackedArchives(cfg);
    assert.equal(vBad.ok, false);
    assert.equal(vBad.errors.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkSkills flags hidden BiDi and zero-width Unicode poisoning characters", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-uni-"));
  try {
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(path.join(repoDir, "skills", "poisoned"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "poisoned", "SKILL.md"), "Normal text\u202Ehidden\n");
    const cfg = {
      repos: { work: { path: repoDir, strict: false } },
      primary_skills_dir: tmpDir,
      agents_skills_dir: tmpDir,
      extra_fanout_sources: [],
      seed_dirs: [],
      live_globs: [],
    };
    const res = checkSkills(cfg, { cfgDir: tmpDir });
    assert.equal(res.ok, false);
    assert.equal(res.findings[0].kind, "POISONING");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
