import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDeterministicZip } from "./zip.js";

export interface SkillRepoSpec {
  path: string;
  strict?: boolean;
}

export interface SkillSyncConfig {
  repos: Record<string, SkillRepoSpec>;
  primary_skills_dir: string;
  agents_skills_dir: string;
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
  livePath?: string;
}

export interface CheckFinding {
  repo: string;
  kind: "SECRET" | "BANNED";
  detail: string;
  file: string;
}

const VALID_SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const SECRET_PATTERN =
  /xox[bpa]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./g;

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
    agents_skills_dir: expandTilde(
      typeof raw.agents_skills_dir === "string" ? raw.agents_skills_dir : defaults.agents_skills_dir,
    ),
    extra_fanout_sources: extraSources,
    seed_dirs: seedDirs,
    ...(pluginRoot ? { plugin_registry_root: pluginRoot } : {}),
    live_globs: liveGlobs,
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
    h.update(path.relative(dirPath, f), "utf8");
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

export function getStatusRows(cfg: SkillSyncConfig, onlyRepo?: string): SkillStatusRow[] {
  const rows: SkillStatusRow[] = [];
  for (const [repoKey, spec] of pickRepos(cfg, onlyRepo)) {
    for (const skill of listSkillNamesInRepo(spec.path)) {
      const repoSkillDir = path.join(spec.path, "skills", skill);
      const repoHash = computeTreeHash(repoSkillDir);
      const liveDir = findNewestLiveCopy(skill, cfg.live_globs);
      let status: DriftStatus = "repo-only";
      if (liveDir) {
        const liveHash = computeTreeHash(liveDir);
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
        ...(liveDir ? { livePath: liveDir } : {}),
      });
    }
  }
  return rows;
}

export function pullSkillsFromLive(
  cfg: SkillSyncConfig,
  skillNames: string[],
  onlyRepo?: string,
): Array<{ skill: string; repo?: string; pulled: boolean; reason?: string }> {
  const out: Array<{ skill: string; repo?: string; pulled: boolean; reason?: string }> = [];
  for (const name of skillNames) {
    const match = pickRepos(cfg, onlyRepo).find(([, spec]) => listSkillNamesInRepo(spec.path).includes(name));
    const liveDir = findNewestLiveCopy(name, cfg.live_globs);
    if (!match || !liveDir) {
      out.push({ skill: name, pulled: false, reason: "not in a configured repo or no live copy found" });
      continue;
    }
    const [repoKey, spec] = match;
    const dstRoot = path.join(spec.path, "skills", name);
    for (const srcFile of walkSkillFiles(liveDir)) {
      const rel = path.relative(liveDir, srcFile);
      const dstFile = path.join(dstRoot, rel);
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      fs.copyFileSync(srcFile, dstFile);
    }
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

/**
 * Pure skill directory fan-out into `~/.agents/skills`.
 * Owns ONLY skill propagation (never touches MCP configuration files).
 */
export function fanoutSkills(
  cfg: SkillSyncConfig,
  apply: boolean,
): { prunedBroken: number; alreadyPresent: number; newlyLinked: number; tccSkipped: number } {
  fs.mkdirSync(cfg.agents_skills_dir, { recursive: true });
  let prunedBroken = 0;
  let alreadyPresent = 0;
  let newlyLinked = 0;
  let tccSkipped = 0;

  for (const ent of fs.readdirSync(cfg.agents_skills_dir)) {
    const p = path.join(cfg.agents_skills_dir, ent);
    try {
      if (fs.lstatSync(p).isSymbolicLink() && !fs.existsSync(p)) {
        if (apply) fs.unlinkSync(p);
        prunedBroken += 1;
      }
    } catch {
      // ignore
    }
  }

  const seen = new Set<string>();
  const seedRoots = [
    cfg.agents_skills_dir,
    ...(cfg.include_plugins === false ? [] : cfg.seed_dirs),
  ];
  for (const root of seedRoots) {
    if (!fs.existsSync(root)) continue;
    for (const f of walkSkillFiles(root)) {
      if (path.basename(f) === "SKILL.md") {
        seen.add(path.basename(path.dirname(f)));
      }
    }
  }

  const pluginDirs = cfg.include_plugins === false ? [] : discoverEnabledPluginSkillDirs(cfg.plugin_registry_root);
  const sources = [...cfg.extra_fanout_sources, cfg.primary_skills_dir, ...pluginDirs];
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
        // Gracefully skip symlink targets blocked by macOS TCC in background sessions
        tccSkipped += 1;
        continue;
      }

      const parts = mdText.split("---", 3);
      const explicit = parts.length >= 3 && /^disable-model-invocation:\s*true\s*$/m.test(parts[1] || "");
      const destDir = path.join(cfg.agents_skills_dir, entryName);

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

export function packSkills(
  cfg: SkillSyncConfig,
  opts?: { onlyRepo?: string; skillNames?: string[] },
): Array<{ repo: string; skill: string; archivePath: string; bytes: number; hash: string }> {
  const packed: Array<{ repo: string; skill: string; archivePath: string; bytes: number; hash: string }> = [];
  for (const [repoKey, spec] of pickRepos(cfg, opts?.onlyRepo)) {
    const available = listSkillNamesInRepo(spec.path);
    const targets = opts?.skillNames && opts.skillNames.length > 0 ? opts.skillNames.filter((n) => available.includes(n)) : available;
    if (targets.length === 0) continue;

    const distDir = path.join(spec.path, "dist");
    fs.mkdirSync(distDir, { recursive: true });
    const manifestPath = path.join(distDir, "manifest.json");
    const manifest: Record<string, { hash: string; bytes: number }> = fs.existsSync(manifestPath)
      ? (JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, { hash: string; bytes: number }>)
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
      manifest[skill] = { hash, bytes: zipBytes.length };
      packed.push({ repo: repoKey, skill, archivePath: outZip, bytes: zipBytes.length, hash });
    }
    writeFileAtomic0600(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 0o644);
  }
  return packed;
}

export function checkSkills(
  cfg: SkillSyncConfig,
  opts?: { onlyRepo?: string; cfgDir?: string },
): { ok: boolean; findings: CheckFinding[] } {
  const cfgDir = opts?.cfgDir || getDefaultConfigDir();
  const bannedFile = path.join(cfgDir, "banned.txt");
  const findings: CheckFinding[] = [];

  for (const [repoKey, spec] of pickRepos(cfg, opts?.onlyRepo)) {
    let terms: string[] = [];
    if (spec.strict) {
      if (!fs.existsSync(bannedFile)) {
        findings.push({ repo: repoKey, kind: "BANNED", detail: `strict repo missing ${bannedFile}`, file: "-" });
      } else {
        terms = fs
          .readFileSync(bannedFile, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#"));
      }
    }

    const skillsRoot = path.join(spec.path, "skills");
    for (const f of walkSkillFiles(skillsRoot)) {
      let text: string;
      try {
        text = fs.readFileSync(f, "utf8");
      } catch {
        continue;
      }
      if (text.includes("\u0000")) continue; // binary asset
      const rel = path.relative(spec.path, f);

      SECRET_PATTERN.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = SECRET_PATTERN.exec(text)) !== null) {
        findings.push({ repo: repoKey, kind: "SECRET", detail: `${m[0].slice(0, 8)}...`, file: rel });
      }

      const lower = text.toLowerCase();
      for (const term of terms) {
        const hit = term.startsWith("re:") ? new RegExp(term.slice(3), "i").test(lower) : lower.includes(term.toLowerCase());
        if (hit) {
          findings.push({ repo: repoKey, kind: "BANNED", detail: term, file: rel });
        }
      }
    }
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
