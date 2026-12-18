#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Skills: Pull live copy into repo
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.packageName Skills Sync
# @raycast.argument1 { "type": "text", "placeholder": "skill name" }

# Documentation:
# @raycast.description After a save_skill, copy the live skill into its git repo (then commit).
# @raycast.author Fulv1

set -euo pipefail
"$HOME/.local/bin/skillsync" pull "$1"
