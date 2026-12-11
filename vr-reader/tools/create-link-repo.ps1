# One-time setup of YOUR gh-pages launcher page (the bookmark that always
# redirects to YOUR running session). Strangers need their own page - a
# shared entry page would redirect everyone to one person's PC.
#
#   tools\create-link-repo.ps1 -Repo yourname/yourname.github.io
#
# If the repo does not exist yet and git credentials are available, it is
# created for you via the GitHub API (same credentials `git push` uses).
# Otherwise create an empty repo on github.com first and re-run.
# Then put "publishRepo" + "bookmarkUrl" in config.json and bookmark the
# page URL on your Quest: launch once, then open the bookmark forever.
param(
  [Parameter(Mandatory = $true)][string]$Repo
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$clone = Join-Path $root ".link-repo"

# --- create the repo via the API if missing (uses stored git credentials) ---
$cred = "protocol=https`nhost=github.com`n`n" | git credential fill 2>$null
$token = ($cred | Select-String '^password=').Line
if ($token) { $token = $token.Substring(9) }
if ($token) {
  $h = @{
    Authorization = "Bearer $token"
    Accept        = 'application/vnd.github+json'
    'User-Agent'  = 'vr-reader-launcher'
  }
  try {
    $existing = Invoke-RestMethod -Headers $h -Uri "https://api.github.com/repos/$Repo"
    if ($existing.full_name) { Write-Host "repo $Repo already exists" }
  } catch {
    Invoke-RestMethod -Method Post -Headers $h -Uri 'https://api.github.com/user/repos' `
      -Body (@{ name = $Repo.Split('/')[1]; private = $false; auto_init = $true } | ConvertTo-Json) |
      Select-Object full_name, default_branch | Format-List
    Write-Host "created repo $Repo (enable GitHub Pages on it in repo Settings if you want the public URL)"
  }
}

# --- clone (or init) and seed the launcher page ---
if (Test-Path (Join-Path $clone ".git")) {
  # the cached clone must belong to THIS repo, or we'd seed and push into
  # whatever repo a previous run cloned (silent wrong-repo publishes)
  $remote = git -C $clone remote get-url origin 2>$null
  if ($remote -notmatch [regex]::Escape($Repo)) {
    Write-Host "cached clone points at a different repo - refreshing."
    Remove-Item -Recurse -Force $clone
  }
}
if (-not (Test-Path (Join-Path $clone ".git"))) {
  New-Item -ItemType Directory -Force $clone | Out-Null
  git clone "https://github.com/$Repo.git" $clone
  if ($LASTEXITCODE -ne 0) {
    Write-Host "clone failed - create the repo on github.com (or store git credentials), then re-run." -ForegroundColor Red
    exit 1
  }
}
Copy-Item (Join-Path $PSScriptRoot "launcher-page\index.html") (Join-Path $clone "index.html") -Force
Set-Content -Path (Join-Path $clone "latest.json") -Value '{"url":""}' -NoNewline
git -C $clone add index.html latest.json
git -C $clone -c user.name="vr-reader" -c user.email="vr-reader@local" commit -m "vr-reader launcher page" | Out-Null
git -C $clone push origin HEAD
if ($LASTEXITCODE -ne 0) {
  Write-Host "push failed - check git credentials for $Repo." -ForegroundColor Red
  exit 1
}

# --- enable GitHub Pages on the pushed branch, if credentials allow ---
if ($token) {
  try {
    Invoke-RestMethod -Method Post -Headers $h -Uri "https://api.github.com/repos/$Repo/pages" `
      -Body (@{ source = @{ branch = "main" } } | ConvertTo-Json) | Out-Null
    Write-Host "GitHub Pages enabled on branch main."
  } catch {
    Write-Host "(Pages already enabled, or enable it manually: repo Settings > Pages > branch main)"
  }
}
$pagesUrl = "https://$($Repo.Split('/')[0]).github.io/$($Repo.Split('/')[1])/"

# --- write config.json so the NEXT launch publishes here, no hand-editing ---
$cfgPath = Join-Path $root "config.json"
if (Test-Path $cfgPath) {
  $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
} else {
  $cfg = [pscustomobject]@{ }
}
$cfg | Add-Member -NotePropertyName "publishRepo" -NotePropertyValue $Repo -Force
$cfg | Add-Member -NotePropertyName "bookmarkUrl" -NotePropertyValue $pagesUrl -Force
# a stranger's launcher page lives at the repo ROOT, so clear any subfolder
# left over from a hand-written config (publish-path is for user-site setups)
$cfg | Add-Member -NotePropertyName "publishPath" -NotePropertyValue "" -Force
$cfg | ConvertTo-Json | Set-Content -Path $cfgPath -Encoding ascii

Write-Host "done." -ForegroundColor Green
Write-Host "  bookmark this on your Quest:  $pagesUrl" -ForegroundColor Green
Write-Host "  config.json already updated (publishRepo + bookmarkUrl)." -ForegroundColor Green