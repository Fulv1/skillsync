import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileDiffEntry, SkillTreeDiff, diffSkillDirectories, formatUnifiedDiff } from "./diff.js";
import { buildDeterministicZip } from "./zip.js";

export { diffSkillDirectories, formatUnifiedDiff };
export type { FileDiffEntry, SkillTreeDiff };

export interface SkillRepoSpec {
  path: string;
  strict?: boolean;
}

export interface FanoutTargetSpec {
  id: string;
  label: string;
  path: string;
  enabled: boolean;
}

export interface SkillSyncConfig {
  repos: Record<string, SkillRepoSpec>;
  primary_skills_dir: string;
  agents_skills_dir: string;
  fanout_targets: Record<string, FanoutTargetSpec>;
  extra_fanout_sources: string[];
  seed_dirs: string[];
  plugin_registry_root?: string;
  live_globs: string[];
  include_plugins?: boolean;
}

export type DriftStatus = "in-sync" | "live-newer" | "repo-newer" | "repo-only";

export interface SkillStatusRow {
  repo: string;
  skill: string;
  status: DriftStatus;
  repoHash: string;
  liveHash?: string;
  livePath?: string;
}

export interface CheckFinding {
  repo: string;
  kind: "SECRET" | "BANNED" | "POISONING";
  detail: string;
  file: string;
}

export interface SkillDiffReport {
  repo: string;
  skill: string;
  status: DriftStatus;
  repoDir: string;
  liveDir: string | null;
  diff: SkillTreeDiff | null;
  livePolicyFindings: CheckFinding[];
}

const VALID_SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const SECRET_PATTERN =
  /xox[bpa]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./g;
const HIDDEN_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069]|\uDB40[\uDC00-\uDC7F]/;

export function expandTilde(p: string): string {
  const home = os.homedir();
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

export function writeFileAtomic0600(filePath: string, content: string | Buffer, mode = 0o600): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const suffix = `${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = `${filePath}.tmp.${suffix}`;
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

export function getDefaultConfigDir(): string {
  return process.env.SKILLSYNC_CONFIG_DIR || path.join(os.homedir(), ".config", "skillsync");
}

function buildPresetTargets(agentsDir: string): Record<string, FanoutTargetSpec> {
  const home = os.homedir();
  return {
    agents: {
      id: "agents",
      label: "Agents Shared (~/.agents/skills)",
      path: expandTilde(agentsDir),
      enabled: true,
    },
    cursor: {
      id: "cursor",
      label: "Cursor (~/.cursor/skills)",
      path: path.join(home, ".cursor", "skills"),
      enabled: false,
    },
    windsurf: {
      id: "windsurf",
      label: "Windsurf (~/.codeium/windsurf/skills)",
      path: path.join(home, ".codeium", "windsurf", "skills"),
      enabled: false,
    },
  };
}

export function loadSkillSyncConfig(cfgDir = getDefaultConfigDir()): SkillSyncConfig {
  const cfgPath = path.join(cfgDir, "config.json");
  const defaults = {
    repos: {
      personal: { path: "~/.local/share/skills-repos/personal-skills", strict: true },
    },
    primary_skills_dir: "~/.config/skillsync/linked",
    agents_skills_dir: "~/.agents/skills",
    extra_fanout_sources: [] as string[],
    seed_dirs: [] as string[],
    live_globs: [] as string[],
  };

  let raw: Record<string, unknown> = {};
  if (fs.existsSync(cfgPath)) {
    raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  } else {
    writeFileAtomic0600(cfgPath, `${JSON.stringify(defaults, null, 2)}\n`);
    raw = defaults;
  }

  const rawRepos = (raw.repos && typeof raw.repos === "object" ? raw.repos : defaults.repos) as Record<
    string,
    SkillRepoSpec
  >;
  const repos: Record<string, SkillRepoSpec> = {};
  for (const [k, v] of Object.entries(rawRepos)) {
    repos[k] = { path: expandTilde(v.path), strict: Boolean(v.strict) };
  }

  const agentsDir = expandTilde(
    typeof raw.agents_skills_dir === "string" ? raw.agents_skills_dir : defaults.agents_skills_dir,
  );

  const fanoutTargets = buildPresetTargets(agentsDir);
  if (raw.fanout_targets && typeof raw.fanout_targets === "object") {
    for (const [tid, tval] of Object.entries(raw.fanout_targets as Record<string, Partial<FanoutTargetSpec>>)) {
      if (!tval || typeof tval !== "object") continue;
      const existing = fanoutTargets[tid];
      const resolvedPath = tval.path ? expandTilde(tval.path) : existing?.path;
      if (!resolvedPath) continue;
      fanoutTargets[tid] = {
        id: tid,
        label: tval.label || existing?.label || tid,
        path: resolvedPath,
        enabled: typeof tval.enabled === "boolean" ? tval.enabled : Boolean(existing?.enabled),
      };
    }
  }

  const extraSources = Array.isArray(raw.extra_fanout_sources)
    ? raw.extra_fanout_sources.map((s) => expandTilde(String(s)))
    : [];
  const seedDirs = Array.isArray(raw.seed_dirs)
    ? raw.seed_dirs.map((s) => expandTilde(String(s)))
    : [];
  const liveGlobs = Array.isArray(raw.live_globs)
    ? raw.live_globs.map((s) => expandTilde(String(s)))
    : [];
  const pluginRoot = typeof raw.plugin_registry_root === "string" ? expandTilde(raw.plugin_registry_root) : undefined;

  return {
    repos,
    primary_skills_dir: expandTilde(
      typeof raw.primary_skills_dir === "string" ? raw.primary_skills_dir : defaults.primary_skills_dir,
    ),
    agents_skills_dir: agentsDir,
    fanout_targets: fanoutTargets,
    extra_fanout_sources: extraSources,
    seed_dirs: seedDirs,
    ...(pluginRoot ? { plugin_registry_root: pluginRoot } : {}),
    live_globs: liveGlobs,
  };
}

export function listFanoutTargets(cfg: SkillSyncConfig): Array<FanoutTargetSpec & { installedSkills: number }> {
  const targets = cfg.fanout_targets || buildPresetTargets(cfg.agents_skills_dir);
  return Object.values(targets).map((t) => {
    let installedSkills = 0;
    try {
      if (fs.existsSync(t.path) && fs.statSync(t.path).isDirectory()) {
        installedSkills = fs.readdirSync(t.path).filter((d) => fs.existsSync(path.join(t.path, d, "SKILL.md"))).length;
      }
    } catch {
      installedSkills = 0;
    }
    return { ...t, installedSkills };
  });
}

export function setFanoutTargetSync(
  targetId: string,
  opts: { enabled: boolean; customPath?: string; label?: string },
  cfgDir = getDefaultConfigDir(),
): FanoutTargetSpec {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(targetId)) {
    throw new Error(`Invalid target ID "${targetId}". Use lowercase letters, digits, hyphens, or underscores.`);
  }
  const cfgPath = path.join(cfgDir, "config.json");
  const raw = fs.existsSync(cfgPath)
    ? (JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>)
    : {};

  const curCfg = loadSkillSyncConfig(cfgDir);
  const existing = curCfg.fanout_targets[targetId];
  const finalPath = opts.customPath ? expandTilde(opts.customPath) : existing?.path;
  if (!finalPath) {
    throw new Error(`Unknown preset "${targetId}". Provide a directory path to create a custom target.`);
  }

  const rawTargets = (raw.fanout_targets && typeof raw.fanout_targets === "object" ? raw.fanout_targets : {}) as Record<
    string,
    unknown
  >;
  rawTargets[targetId] = {
    label: opts.label || existing?.label || targetId,
    path: opts.customPath || existing?.path || finalPath,
    enabled: opts.enabled,
  };
  raw.fanout_targets = rawTargets;
  writeFileAtomic0600(cfgPath, `${JSON.stringify(raw, null, 2)}\n`);

  return {
    id: targetId,
    label: opts.label || existing?.label || targetId,
    path: finalPath,
    enabled: opts.enabled,
  };
}

export function listSkillNamesInRepo(repoPath: string): string[] {
  const skillsDir = path.join(repoPath, "skills");
  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) return [];
  return fs
    .readdirSync(skillsDir)
    .filter((d) => fs.existsSync(path.join(skillsDir, d, "SKILL.md")) && fs.statSync(path.join(skillsDir, d, "SKILL.md")).isFile())
    .sort();
}

export function walkSkillFiles(dirPath: string): string[] {
  const results: string[] = [];
  const skipDirs = new Set(["__pycache__", "node_modules", ".git"]);
  function walk(cur: string) {
    if (!fs.existsSync(cur)) return;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) walk(full);
      } else if (ent.isFile() && ent.name !== ".DS_Store" && !ent.name.endsWith(".pyc")) {
        results.push(full);
      }
    }
  }
  walk(dirPath);
  return results;
}

export function computeTreeHash(dirPath: string): string {
  const h = crypto.createHash("sha256");
  for (const f of walkSkillFiles(dirPath)) {
    h.update(path.relative(dirPath, f).split(path.sep).join("/"), "utf8");
    h.update(fs.readFileSync(f));
  }
  return h.digest("hex").slice(0, 10);
}

function expandWildcardPattern(pattern: string): string[] {
  const parts = pattern.split(path.sep);
  let current = [pattern.startsWith(path.sep) ? path.sep : "."];
  for (const seg of parts.filter(Boolean)) {
    const next: string[] = [];
    const regex = seg.includes("*")
      ? new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+")}$`)
      : null;
    for (const base of current) {
      if (!regex) {
        const cand = path.join(base, seg);
        if (fs.existsSync(cand)) next.push(cand);
      } else {
        try {
          for (const ent of fs.readdirSync(base)) {
            if (regex.test(ent)) next.push(path.join(base, ent));
          }
        } catch {
          // skip unreadable directory
        }
      }
    }
    current = next;
    if (current.length === 0) break;
  }
  return current;
}

export function findNewestLiveCopy(skillName: string, liveGlobs: string[]): string | null {
  let newestMtime = -1;
  let newestDir: string | null = null;
  for (const tmpl of liveGlobs) {
    const pat = tmpl.replace("%s", skillName);
    for (const dir of expandWildcardPattern(pat)) {
      try {
        const lstat = fs.lstatSync(dir);
        if (lstat.isSymbolicLink() || !lstat.isDirectory()) continue;
        const skillMd = path.join(dir, "SKILL.md");
        if (!fs.existsSync(skillMd)) continue;
        const mtime = fs.statSync(skillMd).mtimeMs;
        if (mtime > newestMtime) {
          newestMtime = mtime;
          newestDir = dir;
        }
      } catch {
        // ignore
      }
    }
  }
  return newestDir;
}

function pickRepos(cfg: SkillSyncConfig, onlyRepo?: string): Array<[string, SkillRepoSpec]> {
  return Object.entries(cfg.repos).filter(([k]) => !onlyRepo || k === onlyRepo);
}

function loadBannedTerms(cfgDir: string): { exists: boolean; bannedFile: string; terms: string[] } {
  const bannedFile = path.join(cfgDir, "banned.txt");
  if (!fs.existsSync(bannedFile)) {
    return { exists: false, bannedFile, terms: [] };
  }
  const terms = fs
    .readFileSync(bannedFile, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  return { exists: true, bannedFile, terms };
}

export function scanTreeAgainstPolicy(
  repoKey: string,
  rootDir: string,
  baseLabelRoot: string,
  strict: boolean,
  cfgDir = getDefaultConfigDir(),
): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const banned = loadBannedTerms(cfgDir);
  if (strict && !banned.exists) {
    findings.push({ repo: repoKey, kind: "BANNED", detail: `strict repo missing ${banned.bannedFile}`, file: "-" });
  }

  for (const f of walkSkillFiles(rootDir)) {
    let text: string;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue; // binary asset
    const rel = path.relative(baseLabelRoot, f).split(path.sep).join("/");

    SECRET_PATTERN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SECRET_PATTERN.exec(text)) !== null) {
      findings.push({ repo: repoKey, kind: "SECRET", detail: `${m[0].slice(0, 8)}...`, file: rel });
    }

    if (HIDDEN_UNICODE_RE.test(text)) {
      findings.push({
        repo: repoKey,
        kind: "POISONING",
        detail: "hidden BiDi override, zero-width, or Unicode tag characters",
        file: rel,
      });
    }

    if (strict && banned.terms.length > 0) {
      const lower = text.toLowerCase();
      for (const term of banned.terms) {
        const hit = term.startsWith("re:") ? new RegExp(term.slice(3), "i").test(lower) : lower.includes(term.toLowerCase());
        if (hit) {
          findings.push({ repo: repoKey, kind: "BANNED", detail: term, file: rel });
        }
      }
    }
  }
  return findings;
}

export function getStatusRows(cfg: SkillSyncConfig, onlyRepo?: string): SkillStatusRow[] {
  const rows: SkillStatusRow[] = [];
  for (const [repoKey, spec] of pickRepos(cfg, onlyRepo)) {
    for (const skill of listSkillNamesInRepo(spec.path)) {
      const repoSkillDir = path.join(spec.path, "skills", skill);
      const repoHash = computeTreeHash(repoSkillDir);
      const liveDir = findNewestLiveCopy(skill, cfg.live_globs);
      let status: DriftStatus = "repo-only";
      let liveHash: string | undefined;
      if (liveDir) {
        liveHash = computeTreeHash(liveDir);
        if (liveHash === repoHash) {
          status = "in-sync";
        } else {
          const liveMtime = fs.statSync(path.join(liveDir, "SKILL.md")).mtimeMs;
          const repoMtime = fs.statSync(path.join(repoSkillDir, "SKILL.md")).mtimeMs;
          status = liveMtime > repoMtime ? "live-newer" : "repo-newer";
        }
      }
      rows.push({
        repo: repoKey,
        skill,
        status,
        repoHash,
        ...(liveHash ? { liveHash } : {}),
        ...(liveDir ? { livePath: liveDir } : {}),
      });
    }
  }
  return rows;
}

export function diffSkills(
  cfg: SkillSyncConfig,
  skillNames?: string[],
  opts?: { onlyRepo?: string; cfgDir?: string },
): SkillDiffReport[] {
  const cfgDir = opts?.cfgDir || getDefaultConfigDir();
  const statusRows = getStatusRows(cfg, opts?.onlyRepo);
  const selected =
    skillNames && skillNames.length > 0
      ? statusRows.filter((r) => skillNames.includes(r.skill))
      : statusRows.filter((r) => r.status === "live-newer" || r.status === "repo-newer");

  return selected.map((row) => {
    const spec = cfg.repos[row.repo]!;
    const repoDir = path.join(spec.path, "skills", row.skill);
    if (!row.livePath) {
      return {
        repo: row.repo,
        skill: row.skill,
        status: row.status,
        repoDir,
        liveDir: null,
        diff: null,
        livePolicyFindings: [],
      };
    }
    const diff = diffSkillDirectories(row.skill, repoDir, row.livePath, walkSkillFiles);
    const livePolicyFindings = scanTreeAgainstPolicy(
      row.repo,
      row.livePath,
      row.livePath,
      Boolean(spec.strict),
      cfgDir,
    );
    return {
      repo: row.repo,
      skill: row.skill,
      status: row.status,
      repoDir,
      liveDir: row.livePath,
      diff,
      livePolicyFindings,
    };
  });
}

function pruneEmptySubdirs(rootDir: string): void {
  if (!fs.existsSync(rootDir)) return;
  for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      const sub = path.join(rootDir, ent.name);
      pruneEmptySubdirs(sub);
      if (fs.readdirSync(sub).length === 0) {
        fs.rmdirSync(sub);
      }
    }
  }
}

export function pullSkillsFromLive(
  cfg: SkillSyncConfig,
  skillNames: string[],
  onlyRepo?: string,
  opts?: { force?: boolean; cfgDir?: string },
): Array<{ skill: string; repo?: string; pulled: boolean; reason?: string; policyFindings?: CheckFinding[] }> {
  const cfgDir = opts?.cfgDir || getDefaultConfigDir();
  const out: Array<{ skill: string; repo?: string; pulled: boolean; reason?: string; policyFindings?: CheckFinding[] }> = [];

  for (const name of skillNames) {
    const match = pickRepos(cfg, onlyRepo).find(([, spec]) => listSkillNamesInRepo(spec.path).includes(name));
    const liveDir = findNewestLiveCopy(name, cfg.live_globs);
    if (!match || !liveDir) {
      out.push({ skill: name, pulled: false, reason: "not in a configured repo or no live copy found" });
      continue;
    }
    const [repoKey, spec] = match;

    // Pre-pull leak & poisoning guard!
    if (!opts?.force) {
      const liveFindings = scanTreeAgainstPolicy(repoKey, liveDir, liveDir, Boolean(spec.strict), cfgDir);
      if (liveFindings.length > 0) {
        out.push({
          skill: name,
          repo: repoKey,
          pulled: false,
          reason: `blocked by policy gate (${liveFindings.length} finding(s): ${liveFindings[0]!.kind} ${liveFindings[0]!.detail}); inspect with 'skillsync diff ${name}'`,
          policyFindings: liveFindings,
        });
        continue;
      }
    }

    const dstRoot = path.join(spec.path, "skills", name);
    const liveRelSet = new Set<string>();
    for (const srcFile of walkSkillFiles(liveDir)) {
      const rel = path.relative(liveDir, srcFile);
      liveRelSet.add(rel);
      const dstFile = path.join(dstRoot, rel);
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      fs.copyFileSync(srcFile, dstFile);
    }

    // Mirror file deletions from liveDir into dstRoot so hashes match 100%
    for (const existingDst of walkSkillFiles(dstRoot)) {
      const rel = path.relative(dstRoot, existingDst);
      if (!liveRelSet.has(rel)) {
        fs.unlinkSync(existingDst);
      }
    }
    pruneEmptySubdirs(dstRoot);

    out.push({ skill: name, repo: repoKey, pulled: true });
  }
  return out;
}

export function linkRepoSkills(
  cfg: SkillSyncConfig,
  opts?: { onlyRepo?: string; force?: boolean },
): { linked: Array<{ skill: string; repo: string }>; skipped: string[] } {
  fs.mkdirSync(cfg.primary_skills_dir, { recursive: true });
  const outLinked: Array<{ skill: string; repo: string }> = [];
  const skipped: string[] = [];

  for (const [repoKey, spec] of pickRepos(cfg, opts?.onlyRepo)) {
    for (const skill of listSkillNamesInRepo(spec.path)) {
      const src = path.join(spec.path, "skills", skill);
      const dst = path.join(cfg.primary_skills_dir, skill);
      let existsLex = false;
      try {
        fs.lstatSync(dst);
        existsLex = true;
      } catch {
        existsLex = false;
      }
      if (existsLex) {
        try {
          if (fs.lstatSync(dst).isSymbolicLink() && fs.realpathSync(dst) === fs.realpathSync(src)) {
            continue;
          }
        } catch {
          // broken symlink -> replace if force
        }
        if (!opts?.force) {
          skipped.push(skill);
          continue;
        }
        const bak = `${dst}.bak-skillsync`;
        fs.rmSync(bak, { recursive: true, force: true });
        fs.renameSync(dst, bak);
      }
      fs.symlinkSync(src, dst, "dir");
      outLinked.push({ skill, repo: repoKey });
    }
  }
  return { linked: outLinked, skipped };
}

function discoverEnabledPluginSkillDirs(pluginRoot?: string): string[] {
  if (!pluginRoot) return [];
  const regFile = path.join(pluginRoot, "plugins", "installed_plugins.json");
  const setFile = path.join(pluginRoot, "settings.json");
  if (!fs.existsSync(regFile) || !fs.existsSync(setFile)) return [];
  try {
    const enabled = (JSON.parse(fs.readFileSync(setFile, "utf8")).enabledPlugins || {}) as Record<string, boolean>;
    const plugins = (JSON.parse(fs.readFileSync(regFile, "utf8")).plugins || {}) as Record<
      string,
      Array<{ scope?: string; installPath?: string }>
    >;
    const dirs: string[] = [];
    for (const [name, entries] of Object.entries(plugins)) {
      if (enabled[name] === true) {
        for (const e of entries) {
          if (e.scope === "user" && e.installPath) {
            dirs.push(path.join(e.installPath, "skills"));
          }
        }
      }
    }
    return dirs;
  } catch {
    return [];
  }
}

function syncExplicitInvocationSkill(srcDir: string, destDir: string, apply: boolean): void {
  const origMd = path.join(srcDir, "SKILL.md");
  const targetMd = path.join(destDir, "SKILL.md");
  const sigNew = path.join(destDir, ".skillsync.sha256");
  const sigLegacy = path.join(destDir, ".gpt-local-sync.sha256");
  const contents = fs.readFileSync(origMd);
  const wanted = crypto.createHash("sha256").update(contents).digest("hex");

  if (fs.existsSync(destDir)) {
    if (fs.lstatSync(destDir).isSymbolicLink()) return;
    const sigFile = fs.existsSync(sigNew) ? sigNew : fs.existsSync(sigLegacy) ? sigLegacy : null;
    if (fs.existsSync(targetMd) && fs.lstatSync(targetMd).isSymbolicLink()) {
      if (fs.realpathSync(targetMd) !== fs.realpathSync(origMd)) return;
    } else if (sigFile && fs.existsSync(targetMd)) {
      const curHash = crypto.createHash("sha256").update(fs.readFileSync(targetMd)).digest("hex");
      const recorded = fs.readFileSync(sigFile, "utf8").trim();
      if (curHash === wanted || curHash !== recorded) return;
    } else {
      return;
    }
  }
  if (!apply) return;

  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { mode: 0o700 });
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (ent.name === "SKILL.md") continue;
      const itemSrc = path.join(srcDir, ent.name);
      fs.symlinkSync(itemSrc, path.join(destDir, ent.name), ent.isDirectory() ? "dir" : "file");
    }
    const agentsSub = path.join(destDir, "agents");
    if (!fs.existsSync(agentsSub)) {
      fs.mkdirSync(agentsSub, { mode: 0o700 });
      writeFileAtomic0600(path.join(agentsSub, "openai.yaml"), "policy:\n  allow_implicit_invocation: false\n");
    }
  }
  writeFileAtomic0600(targetMd, contents);
  writeFileAtomic0600(sigNew, `${wanted}\n`);
}

function fanoutIntoSingleDirectory(
  targetDir: string,
  sources: string[],
  seedDirs: string[],
  apply: boolean,
): { prunedBroken: number; alreadyPresent: number; newlyLinked: number; tccSkipped: number } {
  if (apply) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  let prunedBroken = 0;
  let alreadyPresent = 0;
  let newlyLinked = 0;
  let tccSkipped = 0;

  if (fs.existsSync(targetDir)) {
    for (const ent of fs.readdirSync(targetDir)) {
      const p = path.join(targetDir, ent);
      try {
        if (fs.lstatSync(p).isSymbolicLink() && !fs.existsSync(p)) {
          if (apply) fs.unlinkSync(p);
          prunedBroken += 1;
        }
      } catch {
        // ignore
      }
    }
  }

  const seen = new Set<string>();
  for (const root of [targetDir, ...seedDirs]) {
    if (!fs.existsSync(root)) continue;
    for (const f of walkSkillFiles(root)) {
      if (path.basename(f) === "SKILL.md") {
        seen.add(path.basename(path.dirname(f)));
      }
    }
  }

  for (const base of sources) {
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) continue;
    for (const entryName of fs.readdirSync(base).sort()) {
      if (!VALID_SKILL_NAME_RE.test(entryName)) continue;
      const srcDir = path.join(base, entryName);
      const mdPath = path.join(srcDir, "SKILL.md");
      let mdText: string;
      try {
        if (!fs.existsSync(mdPath) || !fs.statSync(mdPath).isFile()) continue;
        mdText = fs.readFileSync(mdPath, "utf8");
      } catch {
        tccSkipped += 1;
        continue;
      }

      const parts = mdText.split("---", 3);
      const explicit = parts.length >= 3 && /^disable-model-invocation:\s*true\s*$/m.test(parts[1] || "");
      const destDir = path.join(targetDir, entryName);

      let destLexExists = false;
      try {
        fs.lstatSync(destDir);
        destLexExists = true;
      } catch {
        destLexExists = false;
      }

      if (seen.has(entryName) || destLexExists) {
        if (explicit && fs.existsSync(path.join(destDir, "agents", "openai.yaml"))) {
          try {
            syncExplicitInvocationSkill(srcDir, destDir, apply);
          } catch {
            tccSkipped += 1;
          }
        }
        alreadyPresent += 1;
        continue;
      }

      if (apply) {
        if (explicit) {
          syncExplicitInvocationSkill(srcDir, destDir, true);
        } else {
          fs.symlinkSync(srcDir, destDir, "dir");
        }
      }
      seen.add(entryName);
      newlyLinked += 1;
    }
  }

  return { prunedBroken, alreadyPresent, newlyLinked, tccSkipped };
}

/**
 * Pure skill directory fan-out across all enabled target presets (`~/.agents/skills`,
 * `~/.cursor/skills`, `~/.codeium/windsurf/skills`, or custom paths).
 * Owns ONLY skill propagation (never touches MCP configuration files).
 */
export function fanoutSkills(
  cfg: SkillSyncConfig,
  apply: boolean,
): {
  prunedBroken: number;
  alreadyPresent: number;
  newlyLinked: number;
  tccSkipped: number;
  perTarget: Record<string, { path: string; newlyLinked: number; alreadyPresent: number; prunedBroken: number }>;
} {
  const pluginDirs = cfg.include_plugins === false ? [] : discoverEnabledPluginSkillDirs(cfg.plugin_registry_root);
  const sources = [...cfg.extra_fanout_sources, cfg.primary_skills_dir, ...pluginDirs];
  const seedDirs = cfg.include_plugins === false ? [] : (cfg.seed_dirs || []);

  const targetsMap = cfg.fanout_targets || buildPresetTargets(cfg.agents_skills_dir);
  const activeTargets = Object.values(targetsMap).filter((t) => t.enabled);

  let prunedBroken = 0;
  let alreadyPresent = 0;
  let newlyLinked = 0;
  let tccSkipped = 0;
  const perTarget: Record<string, { path: string; newlyLinked: number; alreadyPresent: number; prunedBroken: number }> = {};

  for (const t of activeTargets) {
    // Only apply seedDirs deduplication on the primary `agents` target so secondary IDE targets receive full links
    const targetSeeds = t.id === "agents" ? seedDirs : [];
    const res = fanoutIntoSingleDirectory(t.path, sources, targetSeeds, apply);
    prunedBroken += res.prunedBroken;
    alreadyPresent += res.alreadyPresent;
    newlyLinked += res.newlyLinked;
    tccSkipped += res.tccSkipped;
    perTarget[t.id] = {
      path: t.path,
      newlyLinked: res.newlyLinked,
      alreadyPresent: res.alreadyPresent,
      prunedBroken: res.prunedBroken,
    };
  }

  return { prunedBroken, alreadyPresent, newlyLinked, tccSkipped, perTarget };
}

export function packSkills(
  cfg: SkillSyncConfig,
  opts?: { onlyRepo?: string; skillNames?: string[]; signingKeyPath?: string },
): Array<{ repo: string; skill: string; archivePath: string; bytes: number; hash: string; zipSha256: string; signed: boolean }> {
  const packed: Array<{
    repo: string;
    skill: string;
    archivePath: string;
    bytes: number;
    hash: string;
    zipSha256: string;
    signed: boolean;
  }> = [];

  const signKeyFile = opts?.signingKeyPath || process.env.SKILLSYNC_SIGNING_KEY;
  let privateKeyPem: string | null = null;
  if (signKeyFile && fs.existsSync(expandTilde(signKeyFile))) {
    privateKeyPem = fs.readFileSync(expandTilde(signKeyFile), "utf8");
  }

  for (const [repoKey, spec] of pickRepos(cfg, opts?.onlyRepo)) {
    const available = listSkillNamesInRepo(spec.path);
    const targets = opts?.skillNames && opts.skillNames.length > 0 ? opts.skillNames.filter((n) => available.includes(n)) : available;
    if (targets.length === 0) continue;

    const distDir = path.join(spec.path, "dist");
    fs.mkdirSync(distDir, { recursive: true });
    const manifestPath = path.join(distDir, "manifest.json");
    const manifest: Record<string, { hash: string; zipSha256?: string; bytes: number }> = fs.existsSync(manifestPath)
      ? (JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, { hash: string; zipSha256?: string; bytes: number }>)
      : {};

    for (const skill of targets) {
      const rootDir = path.join(spec.path, "skills", skill);
      const entries = walkSkillFiles(rootDir).map((f) => ({
        archivePath: path.posix.join(skill, path.relative(rootDir, f).split(path.sep).join("/")),
        data: fs.readFileSync(f),
      }));
      const zipBytes = buildDeterministicZip(entries);
      const outZip = path.join(distDir, `${skill}.skill`);
      writeFileAtomic0600(outZip, zipBytes, 0o644);
      const hash = computeTreeHash(rootDir);
      const zipSha256 = crypto.createHash("sha256").update(zipBytes).digest("hex");
      manifest[skill] = { hash, zipSha256, bytes: zipBytes.length };
      packed.push({
        repo: repoKey,
        skill,
        archivePath: outZip,
        bytes: zipBytes.length,
        hash,
        zipSha256,
        signed: Boolean(privateKeyPem),
      });
    }

    writeFileAtomic0600(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 0o644);

    // Build complete deterministic SHA256SUMS across all .skill archives present in dist/
    const sumLines: string[] = [];
    for (const fn of fs.readdirSync(distDir).filter((f) => f.endsWith(".skill")).sort()) {
      const digest = crypto.createHash("sha256").update(fs.readFileSync(path.join(distDir, fn))).digest("hex");
      sumLines.push(`${digest}  ${fn}`);
    }
    const sumsContent = `${sumLines.join("\n")}\n`;
    const sumsPath = path.join(distDir, "SHA256SUMS");
    writeFileAtomic0600(sumsPath, sumsContent, 0o644);

    if (privateKeyPem) {
      const privKey = crypto.createPrivateKey(privateKeyPem);
      const sig = crypto.sign(null, Buffer.from(sumsContent, "utf8"), privKey);
      const pubPem = crypto.createPublicKey(privKey).export({ type: "spki", format: "pem" }).toString();
      writeFileAtomic0600(path.join(distDir, "SHA256SUMS.sig"), `${sig.toString("base64")}\n`, 0o644);
      writeFileAtomic0600(path.join(distDir, "SHA256SUMS.pub"), pubPem, 0o644);
    }
  }
  return packed;
}

export function verifyPackedArchives(
  cfg: SkillSyncConfig,
  opts?: { onlyRepo?: string; publicKeyPath?: string },
): {
  ok: boolean;
  verifiedCount: number;
  signatureVerifiedRepos: string[];
  errors: string[];
} {
  let verifiedCount = 0;
  const signatureVerifiedRepos: string[] = [];
  const errors: string[] = [];

  for (const [repoKey, spec] of pickRepos(cfg, opts?.onlyRepo)) {
    const distDir = path.join(spec.path, "dist");
    const sumsPath = path.join(distDir, "SHA256SUMS");
    if (!fs.existsSync(sumsPath)) continue;

    const sumsContent = fs.readFileSync(sumsPath, "utf8");
    const sigPath = path.join(distDir, "SHA256SUMS.sig");
    const pubPath = opts?.publicKeyPath
      ? expandTilde(opts.publicKeyPath)
      : process.env.SKILLSYNC_VERIFY_PUBKEY
        ? expandTilde(process.env.SKILLSYNC_VERIFY_PUBKEY)
        : path.join(distDir, "SHA256SUMS.pub");

    if (fs.existsSync(sigPath)) {
      if (!fs.existsSync(pubPath)) {
        errors.push(`${repoKey}: SHA256SUMS.sig present but public key ${pubPath} is missing`);
      } else {
        try {
          const pubKey = crypto.createPublicKey(fs.readFileSync(pubPath, "utf8"));
          const sigBuf = Buffer.from(fs.readFileSync(sigPath, "utf8").trim(), "base64");
          const valid = crypto.verify(null, Buffer.from(sumsContent, "utf8"), pubKey, sigBuf);
          if (!valid) {
            errors.push(`${repoKey}: Ed25519 signature verification FAILED on SHA256SUMS`);
          } else {
            signatureVerifiedRepos.push(repoKey);
          }
        } catch (err) {
          errors.push(`${repoKey}: invalid signature or key (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    }

    for (const line of sumsContent.split(/\r?\n/).filter(Boolean)) {
      const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
      if (!m) continue;
      const expected = m[1]!.toLowerCase();
      const fn = m[2]!.trim();
      const fp = path.join(distDir, fn);
      if (!fs.existsSync(fp)) {
        errors.push(`${repoKey}: missing archive dist/${fn}`);
        continue;
      }
      const actual = crypto.createHash("sha256").update(fs.readFileSync(fp)).digest("hex");
      if (actual !== expected) {
        errors.push(`${repoKey}: SHA-256 mismatch on dist/${fn} (expected ${expected.slice(0, 12)}..., got ${actual.slice(0, 12)}...)`);
      } else {
        verifiedCount += 1;
      }
    }
  }

  return { ok: errors.length === 0, verifiedCount, signatureVerifiedRepos, errors };
}

export function checkSkills(
  cfg: SkillSyncConfig,
  opts?: { onlyRepo?: string; cfgDir?: string },
): { ok: boolean; findings: CheckFinding[] } {
  const cfgDir = opts?.cfgDir || getDefaultConfigDir();
  const findings: CheckFinding[] = [];

  for (const [repoKey, spec] of pickRepos(cfg, opts?.onlyRepo)) {
    const skillsRoot = path.join(spec.path, "skills");
    findings.push(...scanTreeAgainstPolicy(repoKey, skillsRoot, spec.path, Boolean(spec.strict), cfgDir));
  }
  return { ok: findings.length === 0, findings };
}

export function installPrePushHooks(cfg: SkillSyncConfig, onlyRepo?: string): string[] {
  const binPath = path.join(os.homedir(), ".local", "bin", "skillsync");
  const installed: string[] = [];
  for (const [repoKey, spec] of pickRepos(cfg, onlyRepo)) {
    const hooksDir = path.join(spec.path, ".git", "hooks");
    if (!fs.existsSync(hooksDir)) continue;
    const hookFile = path.join(hooksDir, "pre-push");
    const script = `#!/bin/sh\nexport PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\${PATH:-}"\nexec "${binPath}" -r ${repoKey} check\n`;
    writeFileAtomic0600(hookFile, script, 0o755);
    fs.chmodSync(hookFile, 0o755);
    installed.push(repoKey);
  }
  return installed;
}
