#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Skills: Pack .skill Archives
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.packageName Skills Sync

# Documentation:
# @raycast.description Build deterministic dist/<name>.skill archives ready for upload.
# @raycast.author Fulv1

set -euo pipefail
"$HOME/.local/bin/skillsync" pack && open ~/.local/share/skills-repos
