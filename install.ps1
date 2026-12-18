$ErrorActionPreference = "Stop"
$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeDir = Join-Path $env:LOCALAPPDATA "skillsync-runtime"
$BinDir = Join-Path $HOME ".local\bin"

Push-Location $RepoDir
try {
  npm run build
} finally {
  Pop-Location
}

New-Item -ItemType Directory -Force -Path "$RuntimeDir\dist", $BinDir | Out-Null
Copy-Item -Recurse -Force "$RepoDir\dist\*" "$RuntimeDir\dist\"
Copy-Item -Force "$RepoDir\package.json" "$RuntimeDir\package.json"

$NodeExe = (Get-Command node).Source
$CmdLauncher = "@echo off`r`n`"$NodeExe`" `"$RuntimeDir\dist\cli.js`" %*`r`n"
Set-Content -Path "$BinDir\skillsync.cmd" -Value $CmdLauncher -Encoding ASCII

Write-Host "Installed skillsync runtime to $RuntimeDir and launcher $BinDir\skillsync.cmd"
