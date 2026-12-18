#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Skills: Link and Fan Out
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.packageName Skills Sync

# Documentation:
# @raycast.description Symlink repo skills into primary directory and preview ~/.agents/skills fan-out.
# @raycast.author Fulv1

set -euo pipefail
"$HOME/.local/bin/skillsync" link && "$HOME/.local/bin/skillsync" fanout
