# Auto-update to the latest version (Windows; called from start-windows.bat).
# Downloads the latest "main" from GitHub and replaces the program files only.
# data\ (progress, COIN, edited content) is kept. In media\ only bundled files (story videos etc.) that are
# missing or changed are copied; uploaded videos/images are kept.
$ErrorActionPreference = 'Stop'
# Without this, Windows PowerShell 5.1 downloads large files very slowly (progress bar redraw)
$ProgressPreference = 'SilentlyContinue'
$repo = 'kurawork-oss/game'
$branch = 'main'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if ($env:LIVANT_NO_UPDATE) { exit 0 }
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

if (Test-Path (Join-Path $root '.git')) {
  Write-Host 'Checking for updates (git)...'
  try { git pull --ff-only } catch { Write-Host '(Could not update. Starting the current version.)' }
  exit 0
}

try {
  $latest = [string](Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 -Headers @{ Accept = 'application/vnd.github.sha' } -Uri "https://api.github.com/repos/$repo/commits/$branch")
  $latest = $latest.Trim()
} catch { $latest = '' }
if ($latest -notmatch '^[0-9a-f]{40}$') {
  Write-Host '(Skipped the update check: no internet. Starting the current version.)'
  exit 0
}
$verFile = Join-Path $root '.version'
$current = if (Test-Path $verFile) { (Get-Content $verFile -Raw).Trim() } else { '' }
if ($latest -eq $current) {
  Write-Host ('Up to date (' + $latest.Substring(0, 7) + ')')
  exit 0
}

Write-Host 'Downloading the new version... (includes the story videos, so this can take a few minutes)'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('livant-update-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  $zip = Join-Path $tmp 'update.zip'
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 900 -Uri "https://codeload.github.com/$repo/zip/refs/heads/$branch" -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp 'x') -Force
  $src = Get-ChildItem -Directory (Join-Path $tmp 'x') | Select-Object -First 1
  if (-not $src -or -not (Test-Path (Join-Path $src.FullName 'server.js'))) { throw 'unexpected archive' }
  $lock = Join-Path $root 'package-lock.json'
  $before = if (Test-Path $lock) { (Get-FileHash $lock).Hash } else { '' }
  $base = $src.FullName.TrimEnd('\', '/')
  foreach ($f in Get-ChildItem -Path $base -Recurse -File) {
    $rel = $f.FullName.Substring($base.Length + 1)
    $top = ($rel -split '[\\/]')[0]
    if (@('data', 'node_modules', 'bin') -contains $top) { continue }
    # The running .bat file must not be replaced while cmd is reading it
    if ($rel -eq 'start-windows.bat') { continue }
    $dest = Join-Path $root $rel
    # Bundled media (story videos etc.): copy only when missing or changed (size differs)
    if ($top -eq 'media' -and (Test-Path -LiteralPath $dest) -and ((Get-Item -LiteralPath $dest).Length -eq $f.Length)) { continue }
    $dir = Split-Path -Parent $dest
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Copy-Item -LiteralPath $f.FullName -Destination ($dest + '.updating') -Force
    Move-Item -LiteralPath ($dest + '.updating') -Destination $dest -Force
  }
  Get-ChildItem -Path $root -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '[\\/]node_modules[\\/]' } | ForEach-Object { try { Unblock-File -LiteralPath $_.FullName } catch { } }
  Set-Content -Path $verFile -Value $latest -NoNewline
  $after = if (Test-Path $lock) { (Get-FileHash $lock).Hash } else { '' }
  if ($before -ne $after) { Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $root 'node_modules/.livant-installed') }
  Write-Host ('Updated to the latest version (' + $latest.Substring(0, 7) + ')')
} catch {
  Write-Host ('(Update failed: ' + $_.Exception.Message + '. Starting the current version.)')
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmp
}
exit 0
