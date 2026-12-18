<div align="center">

<img src="docs/assets/banner.svg" alt="skillsync: Git-backed skill repository manager, policy gate, and fan-out engine" width="100%">

<br>

<a href="CHANGELOG.md"><img src="docs/assets/badges/version.svg" alt="version 2.0.0"></a>
<a href="#quick-start"><img src="docs/assets/badges/status.svg" alt="status: stable"></a>
<a href="#tests"><img src="docs/assets/badges/tests.svg" alt="tests: 8/8 passing"></a>
<a href="LICENSE"><img src="docs/assets/badges/license.svg" alt="license: MIT"></a>

### Keep reusable `SKILL.md` playbooks in Git, leak-free, and synchronized across local environments.

[Why I built this](#why-i-built-this) · [What you get](#what-you-get) · [Quick start](#quick-start) · [Raycast Extension](#raycast-extension) · [Roadmap](#roadmap) · [Architecture](ARCHITECTURE.md) · [Tests](#tests)

</div>

---

## Why I built this

When you maintain reusable `SKILL.md` playbooks across personal projects and professional cybersecurity work, "Dropbox-style" auto-sync tools are a trap: one live edit during an engagement can quietly push a confidential client name, internal hostname, or token to a personal GitHub repository.

At the same time, copying skill folders manually across directories quickly drifts out of sync. I wanted a small, strict, Git-first tool that keeps separate repositories (`personal` vs `work`), enforces a pre-push secret and banned-term gate (`~/.config/skillsync/banned.txt`), propagates symlinks cleanly, and builds byte-for-byte deterministic `.skill` ZIP archives.

## What you get

<table>
<tr>
<td width="33%" valign="top">

### Multi-Repo & Leak Gate
Separate `strict` personal repositories from internal repositories. Pre-push Git hooks scan every file against secret regexes and your local `~/.config/skillsync/banned.txt` (plain terms and regexes).

</td>
<td width="33%" valign="top">

### Drift & Fan-Out Engine
Detect `in-sync`, `live-newer`, and `repo-newer` states at a glance, pull live session edits back to Git, and fan out skills into `~/.agents/skills` (including explicit-invocation policy wrappers).

</td>
<td width="33%" valign="top">

### Deterministic `.skill` Zips
Built-in IEEE 802.3 CRC32 + DEFLATE packager (`src/core/zip.ts`) with fixed timestamps so identical skill trees always produce identical archive hashes. Zero runtime npm dependencies.

</td>
</tr>
</table>

## Quick start

Requires **Node.js 22+** (zero runtime npm dependencies).

```bash
git clone https://github.com/Fulv1/skillsync.git
cd skillsync
npm install && npm run build
./install.sh
skillsync hooks
```

```bash
skillsync list                  # configured repos and skill counts
skillsync status                # drift check between Git and live caches
skillsync pull <name>...        # copy newer live skill edits back to Git
skillsync link [--force]        # create primary directory symlinks
skillsync fanout --apply        # propagate into ~/.agents/skills
skillsync pack [name...]        # build reproducible dist/<name>.skill archives
skillsync check                 # run secret + banned.txt policy scan
```

## Raycast Extension (`raycast-extension/`)

`./install.sh` also compiles the native TypeScript Raycast extension (**Manage Skills** and **Link, Fanout & Check Skills**), sharing 100% of `src/core/` with the CLI.

## Roadmap

- [ ] **Multi-target directory presets (`v2.1`)**: configurable fan-out presets for `~/.cursor/skills`, `~/.windsurf/skills`, and custom workspace paths.
- [ ] **Interactive Diff Preview (`v2.1`)**: side-by-side diff inside Raycast before pulling a `live-newer` skill into Git.
- [ ] **Signed Archive Manifests (`v2.2`)**: optional SHA-256 / SSH signature verification on packed `.skill` bundles.

## Tests

```bash
npm test
```

See [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md) for design details.

---

Crafted and maintained by [@Fulv1](https://github.com/Fulv1) · Released under the [MIT License](LICENSE).
