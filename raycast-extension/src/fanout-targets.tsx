import { Action, ActionPanel, Color, Icon, List, Toast, showToast } from "@raycast/api";
import os from "node:os";
import { useCallback, useEffect, useState } from "react";
import {
  FanoutTargetSpec,
  fanoutSkills,
  listFanoutTargets,
  loadSkillSyncConfig,
  setFanoutTargetSync,
} from "./core/engine";

export function FanoutTargetsView() {
  const [targets, setTargets] = useState<Array<FanoutTargetSpec & { installedSkills: number }>>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const reload = useCallback(() => {
    setLoading(true);
    try {
      const cfg = loadSkillSyncConfig();
      setTargets(listFanoutTargets(cfg));
    } catch (e) {
      void showToast({
        style: Toast.Style.Failure,
        title: "Failed to load fan-out targets",
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  async function handleToggle(t: FanoutTargetSpec) {
    try {
      const next = !t.enabled;
      setFanoutTargetSync(t.id, { enabled: next });
      if (next) {
        const freshCfg = loadSkillSyncConfig();
        const fan = fanoutSkills(freshCfg, true);
        await showToast({
          style: Toast.Style.Success,
          title: `Enabled ${t.id} & fanned out (${fan.perTarget[t.id]?.newlyLinked ?? 0} new)`,
        });
      } else {
        await showToast({
          style: Toast.Style.Success,
          title: `Disabled fan-out target ${t.id}`,
        });
      }
      reload();
    } catch (e) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Update failed",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const home = os.homedir();

  return (
    <List isLoading={loading} searchBarPlaceholder="Filter fan-out target presets...">
      <List.Section title="Skill Fan-Out Target Directories">
        {targets.map((t) => (
          <List.Item
            key={t.id}
            icon={{
              source: t.enabled ? Icon.CheckCircle : Icon.Circle,
              tintColor: t.enabled ? Color.Green : Color.SecondaryText,
            }}
            title={t.label}
            subtitle={t.path.replace(home, "~")}
            accessories={[
              { text: `${t.installedSkills} skills` },
              {
                tag: {
                  value: t.enabled ? "enabled" : "disabled",
                  color: t.enabled ? Color.Green : Color.SecondaryText,
                },
              },
            ]}
            actions={
              <ActionPanel>
                <Action
                  title={t.enabled ? `Disable ${t.id}` : `Enable ${t.id} & Fan Out`}
                  icon={Icon.Switch}
                  onAction={() => void handleToggle(t)}
                />
                <Action
                  title="Refresh Targets"
                  icon={Icon.ArrowClockwise}
                  shortcut={{ modifiers: ["cmd"], key: "r" }}
                  onAction={reload}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}

export default function Command() {
  return <FanoutTargetsView />;
}
