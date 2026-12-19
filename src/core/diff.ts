import fs from "node:fs";
import path from "node:path";

/**
 * Pure-TypeScript unified diff engine for skill directory trees (zero dependencies).
 * Uses Myers/LCS dynamic programming with prefix/suffix trimming so typical
 * `SKILL.md` and reference Markdown diffs run in < 2 ms.
 */

export interface FileDiffEntry {
  relativePath: string;
  changeType: "added" | "deleted" | "modified";
  addedLines: number;
  removedLines: number;
  unifiedPatch: string;
}

export interface SkillTreeDiff {
  skill: string;
  identical: boolean;
  totalAddedLines: number;
  totalRemovedLines: number;
  files: FileDiffEntry[];
}

interface DiffOp {
  type: "equal" | "insert" | "delete";
  line: string;
  oldLineNo?: number;
  newLineNo?: number;
}

export function computeLineDiffOps(oldLines: string[], newLines: string[]): DiffOp[] {
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i++) {
    ops.push({ type: "equal", line: oldLines[i]!, oldLineNo: i + 1, newLineNo: i + 1 });
  }

  const midOld = oldLines.slice(start, oldEnd + 1);
  const midNew = newLines.slice(start, newEnd + 1);
  const m = midOld.length;
  const n = midNew.length;

  if (m === 0 && n === 0) {
    // nothing in middle
  } else if (m * n > 250_000) {
    // Fallback for huge files (>500 changed lines each side) to stay bounded in RAM/CPU
    for (let i = 0; i < m; i++) {
      ops.push({ type: "delete", line: midOld[i]!, oldLineNo: start + i + 1 });
    }
    for (let j = 0; j < n; j++) {
      ops.push({ type: "insert", line: midNew[j]!, newLineNo: start + j + 1 });
    }
  } else {
    const dp = new Uint16Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * width + j]!;
          const right = dp[i * width + (j + 1)]!;
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({
          type: "equal",
          line: midOld[i]!,
          oldLineNo: start + i + 1,
          newLineNo: start + j + 1,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        ops.push({ type: "delete", line: midOld[i]!, oldLineNo: start + i + 1 });
        i++;
      } else {
        ops.push({ type: "insert", line: midNew[j]!, newLineNo: start + j + 1 });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "delete", line: midOld[i]!, oldLineNo: start + i + 1 });
      i++;
    }
    while (j < n) {
      ops.push({ type: "insert", line: midNew[j]!, newLineNo: start + j + 1 });
      j++;
    }
  }

  const suffixCount = oldLines.length - 1 - oldEnd;
  for (let k = 0; k < suffixCount; k++) {
    const oi = oldEnd + 1 + k;
    const ni = newEnd + 1 + k;
    ops.push({ type: "equal", line: oldLines[oi]!, oldLineNo: oi + 1, newLineNo: ni + 1 });
  }

  return ops;
}

export function formatUnifiedDiff(
  relPath: string,
  oldText: string,
  newText: string,
  contextLines = 3,
): { patch: string; added: number; removed: number } {
  if (oldText === newText) return { patch: "", added: 0, removed: 0 };

  const oldLines = oldText.length === 0 ? [] : oldText.replace(/\r\n/g, "\n").split("\n");
  const newLines = newText.length === 0 ? [] : newText.replace(/\r\n/g, "\n").split("\n");
  const ops = computeLineDiffOps(oldLines, newLines);

  let added = 0;
  let removed = 0;
  const changedIdx: number[] = [];
  ops.forEach((op, idx) => {
    if (op.type === "insert") {
      added++;
      changedIdx.push(idx);
    } else if (op.type === "delete") {
      removed++;
      changedIdx.push(idx);
    }
  });

  if (changedIdx.length === 0) return { patch: "", added: 0, removed: 0 };

  // Group changed indices into hunks with `contextLines` padding
  const hunks: Array<[number, number]> = [];
  for (const idx of changedIdx) {
    const hStart = Math.max(0, idx - contextLines);
    const hEnd = Math.min(ops.length - 1, idx + contextLines);
    const prev = hunks[hunks.length - 1];
    if (prev && hStart <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], hEnd);
    } else {
      hunks.push([hStart, hEnd]);
    }
  }

  const out: string[] = [`--- repo/${relPath}`, `+++ live/${relPath}`];
  for (const [hStart, hEnd] of hunks) {
    const slice = ops.slice(hStart, hEnd + 1);
    const oldStart = slice.find((s) => s.oldLineNo !== undefined)?.oldLineNo ?? 1;
    const newStart = slice.find((s) => s.newLineNo !== undefined)?.newLineNo ?? 1;
    const oldCount = slice.filter((s) => s.type !== "insert").length;
    const newCount = slice.filter((s) => s.type !== "delete").length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const s of slice) {
      const prefix = s.type === "insert" ? "+" : s.type === "delete" ? "-" : " ";
      out.push(`${prefix}${s.line}`);
    }
  }

  return { patch: out.join("\n"), added, removed };
}

function isLikelyBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 2048));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true;
  }
  return false;
}

export function diffSkillDirectories(
  skillName: string,
  repoDir: string,
  liveDir: string,
  walkFn: (dir: string) => string[],
): SkillTreeDiff {
  const repoFiles = new Map<string, string>();
  for (const f of walkFn(repoDir)) {
    repoFiles.set(path.relative(repoDir, f).split(path.sep).join("/"), f);
  }

  const liveFiles = new Map<string, string>();
  for (const f of walkFn(liveDir)) {
    liveFiles.set(path.relative(liveDir, f).split(path.sep).join("/"), f);
  }

  const allRels = [...new Set([...repoFiles.keys(), ...liveFiles.keys()])].sort();
  const files: FileDiffEntry[] = [];
  let totalAddedLines = 0;
  let totalRemovedLines = 0;

  for (const rel of allRels) {
    const rFile = repoFiles.get(rel);
    const lFile = liveFiles.get(rel);

    if (rFile && !lFile) {
      const rBuf = fs.readFileSync(rFile);
      if (isLikelyBinary(rBuf)) {
        files.push({
          relativePath: rel,
          changeType: "deleted",
          addedLines: 0,
          removedLines: 1,
          unifiedPatch: `Binary file repo/${rel} deleted in live copy`,
        });
        totalRemovedLines += 1;
      } else {
        const d = formatUnifiedDiff(rel, rBuf.toString("utf8"), "");
        files.push({
          relativePath: rel,
          changeType: "deleted",
          addedLines: d.added,
          removedLines: d.removed,
          unifiedPatch: d.patch,
        });
        totalRemovedLines += d.removed;
      }
      continue;
    }

    if (!rFile && lFile) {
      const lBuf = fs.readFileSync(lFile);
      if (isLikelyBinary(lBuf)) {
        files.push({
          relativePath: rel,
          changeType: "added",
          addedLines: 1,
          removedLines: 0,
          unifiedPatch: `Binary file live/${rel} added in live copy`,
        });
        totalAddedLines += 1;
      } else {
        const d = formatUnifiedDiff(rel, "", lBuf.toString("utf8"));
        files.push({
          relativePath: rel,
          changeType: "added",
          addedLines: d.added,
          removedLines: d.removed,
          unifiedPatch: d.patch,
        });
        totalAddedLines += d.added;
      }
      continue;
    }

    if (rFile && lFile) {
      const rBuf = fs.readFileSync(rFile);
      const lBuf = fs.readFileSync(lFile);
      if (rBuf.equals(lBuf)) continue;
      if (isLikelyBinary(rBuf) || isLikelyBinary(lBuf)) {
        files.push({
          relativePath: rel,
          changeType: "modified",
          addedLines: 1,
          removedLines: 1,
          unifiedPatch: `Binary file ${rel} differs (${rBuf.length}B in repo vs ${lBuf.length}B in live)`,
        });
        totalAddedLines += 1;
        totalRemovedLines += 1;
      } else {
        const d = formatUnifiedDiff(rel, rBuf.toString("utf8"), lBuf.toString("utf8"));
        if (d.patch) {
          files.push({
            relativePath: rel,
            changeType: "modified",
            addedLines: d.added,
            removedLines: d.removed,
            unifiedPatch: d.patch,
          });
          totalAddedLines += d.added;
          totalRemovedLines += d.removed;
        }
      }
    }
  }

  return {
    skill: skillName,
    identical: files.length === 0,
    totalAddedLines,
    totalRemovedLines,
    files,
  };
}
