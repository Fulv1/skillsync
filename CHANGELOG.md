# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Planned
- Configurable multi-target directory presets (`~/.cursor/skills`, `~/.windsurf/skills`).
- Interactive Raycast diff preview before pulling newer live edits.

## [2.0.0] - 2026-12-18

### Added
- Strict TypeScript CLI and shared core (`Node.js >= 22`, zero runtime npm dependencies): `list`, `status`, `pull`, `link`, `fanout`, `pack`, `check`, and `hooks`.
- Deterministic pure-Node `.skill` ZIP archive builder (`src/core/zip.ts` using IEEE 802.3 CRC32 + `node:zlib`).
- Pre-push secret and confidential-term (`banned.txt`) policy gate.
- Native Raycast extension (`raycast-extension/`) with `Manage Skills` and `Link, Fanout & Check Skills`.

[Unreleased]: ../../compare/v2.0.0...HEAD
[2.0.0]: ../../releases/tag/v2.0.0
