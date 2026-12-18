import { Action, ActionPanel, Detail, Icon } from "@raycast/api";
import { useCallback, useEffect, useState } from "react";
import { checkSkills, fanoutSkills, linkRepoSkills, loadSkillSyncConfig } from "./core/engine";

export default function SyncAllCommand() {
  const [md, setMd] = useState<string>("Running skill link, fan-out, and policy gate...");
  const [loading, setLoading] = useState<boolean>(true);

  const runAll = useCallback(() => {
    setLoading(true);
    try {
      const cfg = loadSkillSyncConfig();
      const lnk = linkRepoSkills(cfg);
      const fan = fanoutSkills(cfg, true);
      const chk = checkSkills(cfg);

      const lines = [
        "# SkillSync Pipeline Report",
        "",
        `- **Link**: \`${lnk.linked.length}\` newly linked, \`${lnk.skipped.length}\` existing skipped`,
        `- **Fan-out**: \`${fan.newlyLinked}\` newly fanned out, \`${fan.alreadyPresent}\` already present, \`${fan.prunedBroken}\` broken symlinks pruned`,
        `- **Policy Gate**: **${chk.ok ? "PASSED (0 findings)" : `FAILED (${chk.findings.length} findings)`}**`,
      ];
      if (!chk.ok) {
        lines.push("\n## Findings");
        for (const f of chk.findings) {
          lines.push(`- \`[${f.repo}]\` **${f.kind}** \`${f.detail}\` in \`${f.file}\``);
        }
      }
      setMd(lines.join("\n"));
    } catch (e) {
      setMd(`# Error\n\n${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    runAll();
  }, [runAll]);

  return (
    <Detail
      isLoading={loading}
      markdown={md}
      actions={
        <ActionPanel>
          <Action title="Re-run Sync & Gate" icon={Icon.ArrowClockwise} onAction={runAll} />
        </ActionPanel>
      }
    />
  );
}
