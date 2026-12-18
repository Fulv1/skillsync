#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Skills: Check (secrets and banned terms)
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.packageName Skills Sync

# Documentation:
# @raycast.description Scan the skills repos for secrets and customer names before pushing.
# @raycast.author Fulv1

set -euo pipefail
"$HOME/.local/bin/skillsync" check
