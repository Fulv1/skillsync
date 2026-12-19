import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkSkills,
  diffSkills,
  fanoutSkills,
  getStatusRows,
  installPrePushHooks,
  linkRepoSkills,
  listFanoutTargets,
  listSkillNamesInRepo,
  loadSkillSyncConfig,
  packSkills,
  pullSkillsFromLive,
  setFanoutTargetSync,
  verifyPackedArchives,
} from "./core/engine.js";

export const SKILLSYNC_VERSION = "2.1.0";

const HELP_TEXT = `skillsync ${SKILLSYNC_VERSION} - Git-backed skill repository manager, diff, fan-out & policy gate

Usage: skillsync [-r REPO] [--json] COMMAND [ARGS]
  list                            List configured repositories and skill counts
  status                          Compare repo skills against live session copies (drift)
  diff [NAME...]                  Show unified diff + policy check between Git and live copies
  pull [--force] <NAME>...        Copy newest live skill copy into Git (guarded by policy gate)
  link [--force]                  Symlink repo skills into primary skills directory
  targets                         List fan-out target presets (~/.agents/skills, ~/.cursor/skills...)
  target <enable|disable> <ID> [PATH]
                                  Enable/disable a fan-out target preset or custom directory
  fanout [--apply]                Propagate skills across all enabled fan-out targets
  pack [--sign KEY] [NAME...]     Build deterministic dist/<name>.skill + SHA256SUMS (+ Ed25519 sig)
  verify-pack [--pubkey PUB]      Verify packed .skill archives against SHA256SUMS (& signature)
  check                           Scan for secrets, hidden Unicode, and banned.txt terms
  hooks                           Install git pre-push policy gate hooks in configured repos
  version                         Print skillsync version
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

  if (cmd === "diff") {
    const names = rest.filter((a) => !a.startsWith("-"));
    const reports = diffSkills(cfg, names.length > 0 ? names : undefined, { onlyRepo });
    if (asJson) {
      console.log(JSON.stringify(reports));
      return 0;
    }
    if (reports.length === 0) {
      console.log("No drifted skills (all skills are in-sync or repo-only).");
      return 0;
    }
    for (const rep of reports) {
      console.log(`=== ${rep.repo}/${rep.skill} [${rep.status}] ===`);
      if (rep.livePolicyFindings.length > 0) {
        for (const f of rep.livePolicyFindings) {
          console.log(`  POLICY ALERT in live copy: ${f.kind} ${f.detail} (${f.file})`);
        }
      }
      if (!rep.diff || rep.diff.identical) {
        console.log("  (no content differences)");
      } else {
        console.log(`  +${rep.diff.totalAddedLines} / -${rep.diff.totalRemovedLines} lines across ${rep.diff.files.length} file(s)`);
        for (const fd of rep.diff.files) {
          console.log(fd.unifiedPatch);
        }
      }
    }
    return 0;
  }

  if (cmd === "pull") {
    const force = rest.includes("--force");
    const names = rest.filter((a) => !a.startsWith("-"));
    const res = pullSkillsFromLive(cfg, names, onlyRepo, { force });
    out(
      res.map((r) => (r.pulled ? `${r.skill}: pulled into ${r.repo}` : `${r.skill}: ${r.reason}`)).join("\n"),
      res,
    );
    return res.every((r) => r.pulled) ? 0 : 1;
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

  if (cmd === "targets") {
    const home = os.homedir();
    const tList = listFanoutTargets(cfg);
    out(
      tList
        .map(
          (t) =>
            `${(t.enabled ? "[on] " : "[off]").padEnd(6)} ${t.id.padEnd(12)} ${String(t.installedSkills).padStart(4)} skills  ${t.path.replace(home, "~")}`,
        )
        .join("\n"),
      tList,
    );
    return 0;
  }

  if (cmd === "target") {
    const action = rest[0];
    const tid = rest[1];
    const customPath = rest[2];
    if (!action || !tid || !["enable", "disable", "add"].includes(action)) {
      process.stderr.write("Usage: skillsync target <enable|disable|add> <targetId> [customPath]\n");
      return 2;
    }
    const updated = setFanoutTargetSync(tid, {
      enabled: action !== "disable",
      customPath,
    });
    out(
      `${updated.id}: ${updated.enabled ? "enabled" : "disabled"} (${updated.path.replace(os.homedir(), "~")})`,
      updated,
    );
    return 0;
  }

  if (cmd === "fanout") {
    const apply = rest.includes("--apply");
    const res = fanoutSkills(cfg, apply);
    const activeNames = Object.keys(res.perTarget).join(", ");
    out(
      `Skills (${apply ? "applied" : "preview"} -> ${activeNames}): linked=${res.newlyLinked}, existing=${res.alreadyPresent}, pruned=${res.prunedBroken}${res.tccSkipped ? `, tcc_skipped=${res.tccSkipped}` : ""}`,
      res,
    );
    return 0;
  }

  if (cmd === "pack") {
    const signIdx = rest.indexOf("--sign");
    const signingKeyPath = signIdx >= 0 ? rest[signIdx + 1] : undefined;
    const skillNames = rest.filter((a, idx) => !a.startsWith("-") && (signIdx < 0 || idx !== signIdx + 1));
    const res = packSkills(cfg, { onlyRepo, skillNames, signingKeyPath });
    out(
      res
        .map(
          (p) =>
            `${p.repo}: dist/${p.skill}.skill ${p.bytes} bytes sha256:${p.zipSha256.slice(0, 12)}${p.signed ? " [Ed25519 signed]" : ""}`,
        )
        .join("\n"),
      res,
    );
    return 0;
  }

  if (cmd === "verify-pack") {
    const pubIdx = rest.indexOf("--pubkey");
    const publicKeyPath = pubIdx >= 0 ? rest[pubIdx + 1] : undefined;
    const res = verifyPackedArchives(cfg, { onlyRepo, publicKeyPath });
    if (asJson) {
      console.log(JSON.stringify(res));
    } else {
      for (const err of res.errors) console.log(`  FAIL ${err}`);
      const sigNote = res.signatureVerifiedRepos.length > 0 ? ` (Ed25519 verified: ${res.signatureVerifiedRepos.join(", ")})` : "";
      console.log(
        res.ok
          ? `verify-pack: ok (${res.verifiedCount} archive(s) verified${sigNote})`
          : `verify-pack: FAIL (${res.errors.length} error(s))`,
      );
    }
    return res.ok ? 0 : 1;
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
