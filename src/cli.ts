import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkSkills,
  fanoutSkills,
  getStatusRows,
  installPrePushHooks,
  linkRepoSkills,
  listSkillNamesInRepo,
  loadSkillSyncConfig,
  packSkills,
  pullSkillsFromLive,
} from "./core/engine.js";

export const SKILLSYNC_VERSION = "2.0.0";

const HELP_TEXT = `skillsync ${SKILLSYNC_VERSION} - Git-backed skill repository manager, fan-out & policy gate

Usage: skillsync [-r REPO] [--json] COMMAND [ARGS]
  list                  List configured repositories and skill counts
  status                Compare repo skills against live session copies (drift)
  pull <NAME>...        Copy newest live skill copy back into its git repository
  link [--force]        Symlink repo skills into primary skills directory
  fanout [--apply]      Propagate skills into ~/.agents/skills (dry-run by default)
  pack [NAME...]        Build deterministic dist/<name>.skill archives + manifest.json
  check                 Scan for secrets and banned terms (~/.config/skillsync/banned.txt)
  hooks                 Install git pre-push policy gate hooks in configured repos
  version               Print skillsync version
`;

export function runCli(argv = process.argv.slice(2)): number {
  const args = [...argv];
  let asJson = false;
  const jsonIdx = args.indexOf("--json");
  if (jsonIdx >= 0) {
    asJson = true;
    args.splice(jsonIdx, 1);
  }

  let onlyRepo: string | undefined;
  const repoFlagIdx = args.indexOf("-r");
  if (repoFlagIdx >= 0) {
    onlyRepo = args[repoFlagIdx + 1];
    args.splice(repoFlagIdx, 2);
  }

  const cmd = args[0];
  const rest = args.slice(1);
  if (!cmd || cmd === "help" || cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  if (cmd === "version" || cmd === "-v" || cmd === "--version") {
    console.log(SKILLSYNC_VERSION);
    return 0;
  }

  const cfg = loadSkillSyncConfig();
  if (onlyRepo && !(onlyRepo in cfg.repos)) {
    process.stderr.write(`skillsync: unknown repo '${onlyRepo}'\n`);
    return 2;
  }

  const out = (human: string, data: unknown) => {
    console.log(asJson ? JSON.stringify(data) : human);
  };

  if (cmd === "list") {
    const home = os.homedir();
    const rows = Object.entries(cfg.repos)
      .filter(([k]) => !onlyRepo || k === onlyRepo)
      .map(([k, v]) => ({ repo: k, skills: listSkillNamesInRepo(v.path), path: v.path }));
    out(
      rows.map((r) => `${r.repo.padEnd(9)} ${String(r.skills.length).padStart(3)} skills  ${r.path.replace(home, "~")}`).join("\n"),
      rows,
    );
    return 0;
  }

  if (cmd === "status") {
    const rows = getStatusRows(cfg, onlyRepo);
    out(
      rows.map((r) => `${r.repo.padEnd(9)} ${r.skill.padEnd(32)} ${r.status}`).join("\n"),
      rows,
    );
    return 0;
  }

  if (cmd === "pull") {
    const res = pullSkillsFromLive(cfg, rest, onlyRepo);
    out(
      res.map((r) => (r.pulled ? `${r.skill}: pulled into ${r.repo}` : `${r.skill}: ${r.reason}`)).join("\n"),
      res,
    );
    return 0;
  }

  if (cmd === "link") {
    const force = rest.includes("--force");
    const res = linkRepoSkills(cfg, { onlyRepo, force });
    if (asJson) {
      console.log(JSON.stringify(res));
    } else {
      for (const l of res.linked) console.log(`${l.skill}: linked (${l.repo})`);
      for (const sk of res.skipped) {
        console.log(`${sk}: exists in ${cfg.primary_skills_dir.replace(os.homedir(), "~")}, skipped (use --force to back up and replace)`);
      }
    }
    return 0;
  }

  if (cmd === "fanout") {
    const apply = rest.includes("--apply");
    const res = fanoutSkills(cfg, apply);
    out(
      `Skills (${apply ? "applied" : "preview"}): linked=${res.newlyLinked}, existing=${res.alreadyPresent}, pruned=${res.prunedBroken}${res.tccSkipped ? `, tcc_skipped=${res.tccSkipped}` : ""}`,
      res,
    );
    return 0;
  }

  if (cmd === "pack") {
    const skillNames = rest.filter((a) => !a.startsWith("-"));
    const res = packSkills(cfg, { onlyRepo, skillNames });
    out(
      res.map((p) => `${p.repo}: dist/${p.skill}.skill ${p.bytes} bytes`).join("\n"),
      res,
    );
    return 0;
  }

  if (cmd === "check") {
    const res = checkSkills(cfg, { onlyRepo });
    if (asJson) {
      console.log(JSON.stringify(res));
    } else {
      for (const f of res.findings) {
        console.log(`${f.repo}: ${f.kind} ${f.detail} in ${f.file}`);
      }
      console.log(`check: ${res.ok ? "ok" : "FAIL"} ${res.findings.length}`);
    }
    return res.ok ? 0 : 1;
  }

  if (cmd === "hooks") {
    const installed = installPrePushHooks(cfg, onlyRepo);
    out(
      installed.map((k) => `hook installed for ${k}`).join("\n"),
      { installed },
    );
    return 0;
  }

  process.stdout.write(HELP_TEXT);
  return 2;
}

const isMain = (() => {
  try {
    const entry = process.argv[1];
    return Boolean(entry && fs.realpathSync(entry).endsWith(path.join("dist", "cli.js")));
  } catch {
    return false;
  }
})();

if (isMain) {
  process.exit(runCli());
}
