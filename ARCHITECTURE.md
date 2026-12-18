# Architecture & Design

## 1. Origin: Why `skillsync` Exists

Once you maintain reusable playbooks and `SKILL.md` bundles across personal and work repositories, three operational hazards appear quickly:

1. **Silent drift**: editing a skill interactively inside a desktop session updates a cached plugin folder, leaving your Git repository behind unless you pull the live copy back.
2. **Confidentiality leaks between work and personal repos**: a generic playbook edited during a customer engagement can accidentally pick up a client name or internal hostname before being pushed to a personal GitHub repository.
3. **Cross-tool symlink & policy quirks**: some runtimes skip symlinked `SKILL.md` manifests when `disable-model-invocation: true` is set, requiring an explicit `agents/openai.yaml` policy wrapper and a real file copy guarded by a content hash.

`skillsync` keeps Git repositories as the single source of truth, enforces a pre-push secret and banned-term gate (`~/.config/skillsync/banned.txt`), handles directory fan-out natively without touching MCP server configurations, and packs deterministic `.skill` ZIP archives.

## 2. Core Choices

- **Zero runtime npm dependencies (`Node.js >= 22`, strict TypeScript)**: both the CLI and the native Raycast extension share `src/core/{engine,zip}.ts`, including an in-tree deterministic DEFLATE ZIP builder (`src/core/zip.ts` using `node:zlib` + IEEE 802.3 CRC32 with fixed `2020-01-01` timestamps so identical trees always hash to identical bytes).
- **Strict separation of concerns**: `skillsync` owns **only** skill repositories, symlinks, `.skill` archives, and leak-prevention gates; MCP server binaries and host configs belong exclusively to [`mcp-box`](https://github.com/Fulv1/mcp-box).
