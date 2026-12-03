param(
    [string]$InstallDir = "usatiyhudozhik",
    [string]$ModsDir = "",
    [switch]$SkipVoice,
    [switch]$SkipMod,
    [switch]$SkipOllama
)

$ErrorActionPreference = "Stop"
$RepoUrl = "https://github.com/SPIDIKSY/usatiyhudozhik.git"

function Ensure-WingetPackage($CommandName, $WingetId, $Label, [scriptblock]$CheckFn = $null) {
    $ok = if ($CheckFn) { & $CheckFn } else { [bool](Get-Command $CommandName -ErrorAction SilentlyContinue) }
    if ($ok) { return }
    Write-Host "[SETUP] Установка $Label через winget ($WingetId)..." -ForegroundColor Yellow
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "Не найден $Label и недоступен winget. Установи $Label вручную и перезапусти скрипт."
    }
    winget install --id $WingetId -e --accept-source-agreements --accept-package-agreements --silent
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

Ensure-WingetPackage "git" "Git.Git" "Git"
Ensure-WingetPackage "node" "OpenJS.NodeJS.LTS" "Node.js 22+" {
    $n = Get-Command node -ErrorAction SilentlyContinue
    if (-not $n) { return $false }
    $ver = (& node -v) -replace "^v", ""
    return ([int]($ver -split "\.")[0]) -ge 22
}
Ensure-WingetPackage "java" "EclipseAdoptium.Temurin.25.JDK" "Java 25 JDK" {
    $j = Get-Command java -ErrorAction SilentlyContinue
    if (-not $j) { return $false }
    $out = (& java -version 2>&1 | Out-String)
    return ($out -match 'version "(\d+)' -and [int]$Matches[1] -ge 25)
}
if (-not $SkipVoice) {
    Ensure-WingetPackage "python" "Python.Python.3.12" "Python 3.12"
}

if (-not (Test-Path "mindcraft-ce\package.json")) {
    if (-not (Test-Path $InstallDir)) {
        Write-Host "[STEP] Клонирование $RepoUrl -> $InstallDir..."
        git clone $RepoUrl $InstallDir 2>$null
        if ($LASTEXITCODE -ne 0) {
            git -c http.sslBackend=openssl clone $RepoUrl $InstallDir
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
    }
    Set-Location $InstallDir
}

$nodeArgs = @("scripts/install.mjs")
if ($ModsDir) { $nodeArgs += @("--mods-dir", $ModsDir) }
if ($SkipVoice) { $nodeArgs += "--skip-voice" }
if ($SkipMod) { $nodeArgs += "--skip-mod" }
if ($SkipOllama) { $nodeArgs += "--skip-ollama" }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
