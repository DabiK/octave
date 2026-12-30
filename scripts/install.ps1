# Native Windows, PowerShell 5.1+. Run from a checkout or as a standalone installer.
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$SkipChromium,
    [switch]$SkipDesktop,
    [switch]$NoPath,
    [switch]$NoShortcut
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# CI pins the standalone installer to the exact source it exercised.
$Revision = 'main'
$Remote = 'https://github.com/DabiK/octave.git'
if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem) {
    throw 'Use 64-bit Windows or run scripts/install.sh on macOS/Linux.'
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $identity.User.Equals($identity.Owner)) {
    throw 'This shell creates files owned by a group. Open a non-administrator PowerShell window and try again.'
}

function Check([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE). Close Octave and retry." }
}
function Tool([string]$Name, [string]$Package) {
    $cmd = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd) {
        if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
            throw "Install $Package and reopen PowerShell, or install App Installer (winget) from Microsoft Store."
        }
        Write-Host "Installing $Package via WinGet..."
        & winget.exe install --source winget --exact --id $Package | Out-Host
        Check $Package
        # Keep CI/toolchain paths added to this process, too.
        $env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
        $cmd = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $cmd) { throw "Reopen PowerShell and run this installer again to use $Package." }
    }
    return $cmd.Source
}
$git = Tool 'git.exe' 'Git.Git'
$node = Tool 'node.exe' 'OpenJS.NodeJS.LTS'
$uv = Tool 'uv.exe' 'astral-sh.uv'
$version = (& $node -p 'process.versions.node').Split('.')[0]
Check 'Node.js'
if ([int]$version -lt 24) { throw 'Upgrade Node.js to version 24 or later and reopen PowerShell.' }
$npm = Join-Path (Split-Path $node) 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path -LiteralPath $npm -PathType Leaf)) { throw 'Install the official Node.js distribution with npm.' }
$bash = $env:OCTAVE_GIT_BASH
if (-not $bash) { $bash = Join-Path (Split-Path (Split-Path $git)) 'bin\bash.exe' }
if (-not (Test-Path -LiteralPath $bash -PathType Leaf)) { throw 'Install Git for Windows with Bash or set OCTAVE_GIT_BASH to its absolute bin\bash.exe path.' }
$env:OCTAVE_GIT_BASH = (Resolve-Path -LiteralPath $bash).Path

$checkout = Split-Path $PSScriptRoot
if (-not $InstallDir -and (Test-Path -LiteralPath (Join-Path $checkout 'bin\octave.ts')) -and $Revision -eq 'main') {
    $InstallDir = $checkout
} else {
    if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'Octave\app' }
    $InstallDir = [IO.Path]::GetFullPath($InstallDir)
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        $stage = "$InstallDir.tmp-$([guid]::NewGuid())"
        try {
            & $git -c core.autocrlf=false clone --depth 1 --branch main --config core.autocrlf=false -- $Remote $stage
            Check 'git clone'
            if ($Revision -ne 'main' -and (& $git -C $stage rev-parse HEAD) -ne $Revision) {
                & $git -C $stage fetch --depth 1 origin $Revision
                Check 'git fetch'
                & $git -C $stage checkout --detach $Revision
                Check 'git checkout'
            }
            [IO.Directory]::Move($stage, $InstallDir)
        } finally {
            if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $InstallDir '.git')) -or
        (& $git -C $InstallDir remote get-url origin) -ne $Remote -or
        ($Revision -ne 'main' -and (& $git -C $InstallDir rev-parse HEAD) -ne $Revision)) {
        throw 'Destination is not this Octave checkout. Choose a fresh -InstallDir. No files were replaced.'
    }
}
$repo = (Resolve-Path -LiteralPath $InstallDir).Path
$bin = Join-Path $repo '.harness-state\bin'
$launcher = Join-Path $bin 'octave.cmd'
$marker = '@rem Octave Windows launcher'
if ((Test-Path -LiteralPath $launcher) -and (Get-Content -LiteralPath $launcher -TotalCount 1) -ne $marker) {
    throw "Refusing to overwrite $launcher."
}
Push-Location -LiteralPath $repo
try {
    & $node $npm ci --include=dev --include=optional --no-audit --no-fund
    Check 'npm ci'
    $options = @('--remember','--skip-gondolin')
    if ($SkipChromium) { $options += '--skip-chromium' }
    if ($SkipDesktop) { $options += '--skip-desktop' }
    & $node bin/prepare.ts @options
    Check 'Octave setup'
    [void][IO.Directory]::CreateDirectory($bin)
    # %~dp0 is relative to the launcher, not the caller's project. No shell eval of user input.
    $lines = @($marker, '@echo off', 'setlocal DisableDelayedExpansion',
        ('set "OCTAVE_GIT_BASH=' + $env:OCTAVE_GIT_BASH.Replace('%','%%') + '"'),
        ('"' + $node.Replace('%','%%') + '" "%~dp0..\..\bin\octave.ts" %*'), 'exit /b %errorlevel%')
    [IO.File]::WriteAllLines($launcher, $lines, [Text.Encoding]::GetEncoding([Console]::OutputEncoding.CodePage))
    if (-not $NoPath) {
        $userPath = [Environment]::GetEnvironmentVariable('Path','User')
        if (($userPath -split ';') -notcontains $bin) {
            [Environment]::SetEnvironmentVariable('Path', ("$userPath;$bin").Trim(';'), 'User')
        }
    }
    if (-not $SkipDesktop -and -not $NoShortcut) {
        $arch = & $node -p 'process.arch'
        $exe = Join-Path $repo "desktop\out\Octave-win32-$arch\Octave.exe"
        if (-not (Test-Path -LiteralPath $exe)) { throw 'Octave.exe was not packaged.' }
        $shell = New-Object -ComObject WScript.Shell
        $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'Octave.lnk'))
        if ($link.TargetPath -and $link.TargetPath -ne $exe) {
            Write-Warning "An existing Octave shortcut points elsewhere. Leaving it unchanged. Run octave --gui."
        } else {
            $link.TargetPath = $exe
            $link.Arguments = '--choose-folder'
            $link.WorkingDirectory = $env:USERPROFILE
            $link.Save()
        }
    }
} finally { Pop-Location }
Write-Host "Installed: $launcher"
Write-Host 'Local subagents run with your Windows permissions, without isolation. No Gondolin VM.'
Write-Host 'Open a new terminal and run: octave doctor'
