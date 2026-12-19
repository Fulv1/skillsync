import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  List,
  Toast,
  showInFinder,
  showToast,
} from "@raycast/api";
import os from "node:os";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DriftStatus,
  SkillDiffReport,
  SkillStatusRow,
  checkSkills,
  diffSkills,
  fanoutSkills,
  getStatusRows,
  linkRepoSkills,
  loadSkillSyncConfig,
  packSkills,
  pullSkillsFromLive,
  verifyPackedArchives,
} from "./core/engine";
import { FanoutTargetsView } from "./fanout-targets";

function statusTag(st: DriftStatus) {
  if (st === "in-sync") return { value: "in-sync", color: Color.Green };
  if (st === "live-newer") return { value: "live-newer", color: Color.Orange };
  if (st === "repo-newer") return { value: "repo-newer", color: Color.Blue };
  return { value: "repo-only", color: Color.SecondaryText };
}

function statusIcon(st: DriftStatus) {
  if (st === "in-sync") return { source: Icon.CheckCircle, tintColor: Color.Green };
  if (st === "live-newer") return { source: Icon.ArrowDownCircle, tintColor: Color.Orange };
  if (st === "repo-newer") return { source: Icon.ArrowUpCircle, tintColor: Color.Blue };
  return { source: Icon.Document, tintColor: Color.SecondaryText };
}

function buildDiffMarkdown(r: SkillStatusRow, rep?: SkillDiffReport): string {
  const lines: string[] = [`## \`${r.skill}\` (\`${r.repo}\`)`];
  lines.push(`**Status:** \`${r.status}\` · **Repo Tree Hash:** \`#${r.repoHash}\`${r.liveHash ? ` · **Live Hash:** \`#${r.liveHash}\`` : ""}`);

  if (r.livePath) {
    lines.push(`**Live Session Path:** \`${r.livePath.replace(os.homedir(), "~")}\``);
  }

  if (!rep) {
    if (r.status === "in-sync") {
      lines.push("\n_Git repository and live session cache match byte-for-byte._");
    } else if (r.status === "repo-only") {
      lines.push("\n_No separate live session copy exists outside the Git repository._");
    }
    return lines.join("\n");
  }

  if (rep.livePolicyFindings.length > 0) {
    lines.push(`\n> **POLICY GATE BLOCK (${rep.livePolicyFindings.length} finding(s) in live copy):**`);
    for (const f of rep.livePolicyFindings) {
      lines.push(`> - **[${f.kind}]** \`${f.detail}\` in \`${f.file}\``);
    }
  }

  if (!rep.diff || rep.diff.identical) {
    lines.push("\n_No file differences._");
    return lines.join("\n");
  }

  lines.push(
    `\n### Unified Diff (\`+${rep.diff.totalAddedLines}\` / \`-${rep.diff.totalRemovedLines}\` lines across ${rep.diff.files.length} file(s))`,
  );
  for (const fd of rep.diff.files) {
    const previewPatch = fd.unifiedPatch.length > 6000 ? `${fd.unifiedPatch.slice(0, 6000)}\n... (truncated)` : fd.unifiedPatch;
    lines.push(`\n\`\`\`diff\n${previewPatch}\n\`\`\``);
  }
  return lines.join("\n");
}

function FullDiffView({ row, report }: { row: SkillStatusRow; report: SkillDiffReport }) {
  return <Detail navigationTitle={`Diff: ${row.skill}`} markdown={buildDiffMarkdown(row, report)} />;
}

export default function ManageSkillsCommand() {
  const [rows, setRows] = useState<SkillStatusRow[]>([]);
  const [diffMap, setDiffMap] = useState<Record<string, SkillDiffReport>>({});
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [loading, setLoading] = useState<boolean>(true);
  const [repos, setRepos] = useState<string[]>([]);

  const reload = useCallback(() => {
    setLoading(true);
    try {
      const cfg = loadSkillSyncConfig();
      setRepos(Object.keys(cfg.repos));
      const statusList = getStatusRows(cfg);
      setRows(statusList);

      const drifted = diffSkills(cfg);
      const nextDiffs: Record<string, SkillDiffReport> = {};
      for (const d of drifted) {
        nextDiffs[`${d.repo}:${d.skill}`] = d;
      }
      setDiffMap(nextDiffs);
    } catch (e) {
      void showToast({
        style: Toast.Style.Failure,
        title: "Failed to load skills",
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const filtered = useMemo(
    () => rows.filter((r) => (repoFilter === "all" ? true : r.repo === repoFilter)),
    [rows, repoFilter],
  );

  async function handlePull(r: SkillStatusRow) {
    try {
      const cfg = loadSkillSyncConfig();
      const res = pullSkillsFromLive(cfg, [r.skill], r.repo)[0];
      if (res?.pulled) {
        await showToast({ style: Toast.Style.Success, title: `Pulled ${r.skill} into ${r.repo}` });
        reload();
      } else {
        await showToast({ style: Toast.Style.Failure, title: `Blocked: ${r.skill}`, message: res?.reason });
      }
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Pull failed", message: String(e) });
    }
  }

  async function handlePack(r?: SkillStatusRow) {
    try {
      const cfg = loadSkillSyncConfig();
      const packed = packSkills(cfg, r ? { onlyRepo: r.repo, skillNames: [r.skill] } : undefined);
      await showToast({
        style: Toast.Style.Success,
        title: `Packed ${packed.length} .skill archive(s) + SHA256SUMS`,
        primaryAction: packed[0]
          ? { title: "Show in Finder", onAction: () => void showInFinder(packed[0]!.archivePath) }
          : undefined,
      });
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Pack failed", message: String(e) });
    }
  }

  async function handleVerifyArchives() {
    try {
      const cfg = loadSkillSyncConfig();
      const res = verifyPackedArchives(cfg);
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok
          ? `Verified ${res.verifiedCount} .skill archive(s) against SHA256SUMS`
          : `Archive verification failed (${res.errors.length} error(s))`,
        message: res.errors[0],
      });
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Verification failed", message: String(e) });
    }
  }

  async function handleLinkAndFanout() {
    try {
      const cfg = loadSkillSyncConfig();
      const lnk = linkRepoSkills(cfg);
      const fan = fanoutSkills(cfg, true);
      await showToast({
        style: Toast.Style.Success,
        title: `Linked ${lnk.linked.length}, fanned out ${fan.newlyLinked} new (${Object.keys(fan.perTarget).join(", ")})`,
      });
      reload();
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Fanout failed", message: String(e) });
    }
  }

  async function handleCheck() {
    try {
      const cfg = loadSkillSyncConfig();
      const res = checkSkills(cfg);
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok
          ? "Policy check passed (0 secrets, 0 hidden Unicode, 0 banned terms)"
          : `${res.findings.length} policy finding(s)!`,
        message: res.findings[0] ? `${res.findings[0].kind}: ${res.findings[0].detail}` : undefined,
      });
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Check failed", message: String(e) });
    }
  }

  return (
    <List
      isLoading={loading}
      isShowingDetail
      searchBarPlaceholder="Search skills by name, drift status, or repository..."
      searchBarAccessory={
        <List.Dropdown tooltip="Filter Repository" value={repoFilter} onChange={setRepoFilter}>
          <List.Dropdown.Item title={`All Repositories (${rows.length})`} value="all" />
          <List.Dropdown.Item title="Drifted Only (live-newer / repo-newer)" value="__drifted__" />
          {repos.map((rk) => (
            <List.Dropdown.Item key={rk} title={rk} value={rk} />
          ))}
        </List.Dropdown>
      }
    >
      {filtered
        .filter((r) => (repoFilter === "__drifted__" ? r.status === "live-newer" || r.status === "repo-newer" : true))
        .map((r) => {
          const key = `${r.repo}:${r.skill}`;
          const rep = diffMap[key];
          const hasPolicyAlert = Boolean(rep && rep.livePolicyFindings.length > 0);

          return (
            <List.Item
              key={key}
              icon={statusIcon(r.status)}
              title={r.skill}
              subtitle={r.repo}
              keywords={[r.repo, r.status]}
              accessories={[
                ...(hasPolicyAlert ? [{ icon: Icon.ExclamationMark, tag: { value: "POLICY", color: Color.Red } }] : []),
                ...(rep?.diff && !rep.diff.identical
                  ? [{ text: `+${rep.diff.totalAddedLines}/-${rep.diff.totalRemovedLines}` }]
                  : [{ text: `#${r.repoHash}` }]),
                { tag: statusTag(r.status) },
              ]}
              detail={<List.Item.Detail markdown={buildDiffMarkdown(r, rep)} />}
              actions={
                <ActionPanel>
                  <ActionPanel.Section title="Skill Lifecycle">
                    {rep && rep.diff && !rep.diff.identical && (
                      <Action.Push
                        title="Open Full-Screen Diff"
                        icon={Icon.CodeBlock}
                        shortcut={{ modifiers: ["cmd"], key: "d" }}
                        target={<FullDiffView row={r} report={rep} />}
                      />
                    )}
                    <Action
                      title="Pack .skill Archive (+ SHA256SUMS)"
                      icon={Icon.Box}
                      onAction={() => void handlePack(r)}
                    />
                    {r.livePath && (
                      <Action
                        title="Pull Newest Live Copy into Repo (Policy-Guarded)"
                        icon={Icon.ArrowDownCircle}
                        shortcut={{ modifiers: ["cmd"], key: "l" }}
                        onAction={() => void handlePull(r)}
                      />
                    )}
                  </ActionPanel.Section>
                  <ActionPanel.Section title="Multi-Target Fan-Out & Verification">
                    <Action
                      title="Link & Fanout Across Enabled Targets"
                      icon={Icon.Link}
                      shortcut={{ modifiers: ["cmd"], key: "f" }}
                      onAction={() => void handleLinkAndFanout()}
                    />
                    <Action.Push
                      title="Manage Fan-Out Target Presets (Agents, Cursor, Windsurf)"
                      icon={Icon.Folder}
                      shortcut={{ modifiers: ["cmd"], key: "t" }}
                      target={<FanoutTargetsView />}
                    />
                    <Action
                      title="Pack All Skills (+ SHA256SUMS)"
                      icon={Icon.Box}
                      shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}
                      onAction={() => void handlePack()}
                    />
                    <Action
                      title="Verify Packed .skill Checksums"
                      icon={Icon.CheckRosette}
                      shortcut={{ modifiers: ["cmd"], key: "v" }}
                      onAction={() => void handleVerifyArchives()}
                    />
                    <Action
                      title="Run Secret, Unicode & Banned-Terms Gate"
                      icon={Icon.Shield}
                      shortcut={{ modifiers: ["cmd"], key: "g" }}
                      onAction={() => void handleCheck()}
                    />
                    <Action
                      title="Refresh Status & Diffs"
                      icon={Icon.ArrowClockwise}
                      shortcut={{ modifiers: ["cmd"], key: "r" }}
                      onAction={reload}
                    />
                  </ActionPanel.Section>
                </ActionPanel>
              }
            />
          );
        })}
    </List>
  );
}
