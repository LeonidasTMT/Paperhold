# Publishes the live session URL to a gh-pages repo so a bookmarked
# launcher page (tools/launcher-page/index.html) auto-redirects to it.
#
#   tools\publish-link.ps1 -Repo yourname/yourname.github.io -Url https://xxx.trycloudflare.com
#
# Uses your own git credentials (same as any `git push`). Keeps a local
# clone under .link-repo/ so repeated publishes are fast.
param(
  [Parameter(Mandatory = $true)][string]$Repo,
  [Parameter(Mandatory = $true)][string]$Url,
  # optional subfolder inside the repo (e.g. "quest" when the launcher page
  # lives at <user>.github.io/<site>/quest/ and reads ./latest.json there)
  [string]$SubPath = ""
)

# git writes normal progress to stderr; PS 5.1 + Stop preference would
# turn that into a terminating error, so relax it around ALL git calls
# (not just the first-clone branch, or repeat publishes die on push stderr)
$ErrorActionPreference = "Continue"
$root = Split-Path $PSScriptRoot -Parent
$clone = Join-Path $root ".link-repo"

if (Test-Path (Join-Path $clone ".git")) {
  # the cached clone must belong to THIS repo, or we'd publish to whatever
  # repo a previous run cloned (silent wrong-remote publishes)
  $remote = git -C $clone remote get-url origin 2>$null
  if ($remote -notmatch [regex]::Escape($Repo)) {
    Write-Host "cached clone points at a different repo - refreshing."
    Remove-Item -Recurse -Force $clone
  }
}
if (-not (Test-Path (Join-Path $clone ".git"))) {
  New-Item -ItemType Directory -Force $clone | Out-Null
  git clone --depth 1 "https://github.com/$Repo.git" $clone 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "clone failed - create the repo on github.com first (see README), then retry." -ForegroundColor Red
    exit 1
  }
  # seed the launcher page on first publish - at the repo root and, when a
  # subfolder is configured, there too (the bookmark points at the subfolder)
  $seed = @($clone)
  if ($SubPath) { $seed += (Join-Path $clone ($SubPath -replace '/', '\')) }
  foreach ($dir in $seed) {
    $page = Join-Path $dir "index.html"
    if (-not (Test-Path $page)) {
      New-Item -ItemType Directory -Force $dir | Out-Null
      Copy-Item (Join-Path $PSScriptRoot "launcher-page\index.html") $page
      $rel = "index.html"
      if ($dir -ne $clone) {
        $rel = (($dir.Substring($clone.Length).TrimStart('\', '/') -replace '\\', '/')) + "/index.html"
      }
      git -C $clone add $rel
      git -C $clone -c user.name="vr-reader" -c user.email="vr-reader@local" commit -m "add vr-reader launcher page" | Out-Null
    }
  }
}

# same schema the original quest-link publisher used, so existing
# bookmarked launcher pages keep working unchanged
$json = @{ url = $Url; updated = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
$rel = if ($SubPath) { ($SubPath -replace '\\', '/') + '/latest.json' } else { 'latest.json' }
$dir = if ($SubPath) { Join-Path $clone $SubPath } else { $clone }
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Content -Path (Join-Path $dir "latest.json") -Value $json -NoNewline
git -C $clone add $rel
git -C $clone -c user.name="vr-reader" -c user.email="vr-reader@local" commit -m "session update" | Out-Null
git -C $clone push origin HEAD 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
  Write-Host "published session URL to $Repo (bookmark page redirects here)." -ForegroundColor Green
} else {
  Write-Host "push failed - check git credentials for $Repo." -ForegroundColor Red
}