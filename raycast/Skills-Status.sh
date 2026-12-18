#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Skills: Status (Repos vs Live)
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.packageName Skills Sync

# Documentation:
# @raycast.description Show drift status between git skill repositories and live session caches.
# @raycast.author Fulv1

set -euo pipefail
"$HOME/.local/bin/skillsync" status
