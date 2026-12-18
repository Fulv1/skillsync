# Security Policy

Never commit live credentials, API keys, private keys, or confidential client terms to this repository.

## Supported Versions

| Version | Supported |
|---|---|
| `2.0.x` | Yes |
| `< 2.0` | No |

## Threat Model

- `skillsync check` and `skillsync hooks` enforce pre-push scanning against secret token signatures and user-defined confidential term lists (`~/.config/skillsync/banned.txt`, kept outside Git) so work playbooks never leak into personal repositories.
- `.skill` archives are built deterministically in memory using Node's built-in `zlib` without invoking shell archive commands.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

- Use [GitHub Private Vulnerability Reporting](../../security/advisories/new) on this repository, or contact **Fulv1** (`@Fulv1`) privately on GitHub.
