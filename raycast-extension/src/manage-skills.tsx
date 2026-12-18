import { Action, ActionPanel, Color, Icon, List, Toast, showInFinder, showToast } from "@raycast/api";
import { useCallback, useEffect, useState } from "react";
import {
  DriftStatus,
  SkillStatusRow,
  checkSkills,
  fanoutSkills,
  getStatusRows,
  linkRepoSkills,
  loadSkillSyncConfig,
  packSkills,
  pullSkillsFromLive,
} from "./core/engine";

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

export default function ManageSkillsCommand() {
  const [rows, setRows] = useState<SkillStatusRow[]>([]);
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [loading, setLoading] = useState<boolean>(true);
  const [repos, setRepos] = useState<string[]>([]);

  const reload = useCallback(() => {
    setLoading(true);
    try {
      const cfg = loadSkillSyncConfig();
      setRepos(Object.keys(cfg.repos));
      setRows(getStatusRows(cfg));
    } catch (e) {
      showToast({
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

  const filtered = rows.filter((r) => (repoFilter === "all" ? true : r.repo === repoFilter));

  async function handlePull(r: SkillStatusRow) {
    try {
      const cfg = loadSkillSyncConfig();
      const res = pullSkillsFromLive(cfg, [r.skill], r.repo)[0];
      if (res?.pulled) {
        await showToast({ style: Toast.Style.Success, title: `Pulled ${r.skill} into ${r.repo}` });
        reload();
      } else {
        await showToast({ style: Toast.Style.Failure, title: `Cannot pull ${r.skill}`, message: res?.reason });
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
        title: `Packed ${packed.length} .skill archive(s)`,
        primaryAction: packed[0]
          ? { title: "Show in Finder", onAction: () => void showInFinder(packed[0]!.archivePath) }
          : undefined,
      });
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Pack failed", message: String(e) });
    }
  }

  async function handleLinkAndFanout() {
    try {
      const cfg = loadSkillSyncConfig();
      const lnk = linkRepoSkills(cfg);
      const fan = fanoutSkills(cfg, true);
      await showToast({
        style: Toast.Style.Success,
        title: `Linked ${lnk.linked.length}, fanned out ${fan.newlyLinked} new (${fan.alreadyPresent} existing)`,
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
        title: res.ok ? "Policy check passed (0 secrets, 0 banned terms)" : `${res.findings.length} policy finding(s)!`,
      });
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Check failed", message: String(e) });
    }
  }

  return (
    <List
      isLoading={loading}
      searchBarPlaceholder="Search skills by name or repository..."
      searchBarAccessory={
        <List.Dropdown tooltip="Filter Repository" value={repoFilter} onChange={setRepoFilter}>
          <List.Dropdown.Item title={`All Repositories (${rows.length})`} value="all" />
          {repos.map((rk) => (
            <List.Dropdown.Item key={rk} title={rk} value={rk} />
          ))}
        </List.Dropdown>
      }
    >
      {filtered.map((r) => (
        <List.Item
          key={`${r.repo}:${r.skill}`}
          icon={statusIcon(r.status)}
          title={r.skill}
          subtitle={r.repo}
          accessories={[{ text: `#${r.repoHash}` }, { tag: statusTag(r.status) }]}
          actions={
            <ActionPanel>
              <ActionPanel.Section title="Skill Actions">
                <Action
                  title="Pack .skill Archive"
                  icon={Icon.Box}
                  onAction={() => void handlePack(r)}
                />
                {r.livePath && (
                  <Action
                    title="Pull Newest Live Copy into Repo"
                    icon={Icon.ArrowDownCircle}
                    shortcut={{ modifiers: ["cmd"], key: "l" }}
                    onAction={() => void handlePull(r)}
                  />
                )}
              </ActionPanel.Section>
              <ActionPanel.Section title="Global Repository Sync">
                <Action
                  title="Link & Fanout All Skills"
                  icon={Icon.Link}
                  shortcut={{ modifiers: ["cmd"], key: "f" }}
                  onAction={() => void handleLinkAndFanout()}
                />
                <Action
                  title="Pack All Skills"
                  icon={Icon.Box}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}
                  onAction={() => void handlePack()}
                />
                <Action
                  title="Run Secret & Banned-Terms Gate"
                  icon={Icon.Shield}
                  shortcut={{ modifiers: ["cmd"], key: "g" }}
                  onAction={() => void handleCheck()}
                />
                <Action
                  title="Refresh Status"
                  icon={Icon.ArrowClockwise}
                  shortcut={{ modifiers: ["cmd"], key: "r" }}
                  onAction={reload}
                />
              </ActionPanel.Section>
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
