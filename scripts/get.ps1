# Installs the latest published Octave on 64-bit Windows. No Node.js or Python needed.
#   irm https://github.com/DabiK/octave/releases/latest/download/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://github.com/DabiK/octave/releases/latest/download/install.ps1))) -SkipChromium
# Published as install.ps1 with each release. Run it again to repair or update.
[CmdletBinding()]
param([switch]$SkipChromium, [switch]$SkipDesktop, [switch]$NoPath, [switch]$NoShortcut)
# A child scope keeps these preferences out of the caller's session under iex.
& {
    param($SkipChromium, $SkipDesktop, $NoPath, $NoShortcut)
    $ErrorActionPreference = 'Stop'
    Set-StrictMode -Version Latest
    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitProcess) { throw 'Use 64-bit Windows and a 64-bit PowerShell window.' }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $identity.User.Equals($identity.Owner)) {
        throw 'This shell creates files owned by a group. Open a non-administrator PowerShell window and try again.'
    }
    function Check([string]$Step) { if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE)." } }

    # The agent runs its commands with Git Bash.
    $bash = $env:OCTAVE_GIT_BASH
    if (-not $bash) {
        $git = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $git) {
            if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { throw 'Install Git for Windows (https://gitforwindows.org), reopen PowerShell and try again.' }
            Write-Host 'Installing Git for Windows via WinGet...'
            & winget.exe install --source winget --exact --id Git.Git | Out-Host
            Check 'Git for Windows'
            $env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
            $git = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $git) { throw 'Reopen PowerShell and run this installer again.' }
        }
        $bash = Join-Path (Split-Path (Split-Path $git.Source)) 'bin\bash.exe'
    }
    if (-not (Test-Path -LiteralPath $bash -PathType Leaf)) { throw 'Install Git for Windows with Bash, or set OCTAVE_GIT_BASH to its absolute bin\bash.exe path.' }
    $env:OCTAVE_GIT_BASH = (Resolve-Path -LiteralPath $bash).Path

    # Windows on ARM runs the x64 version.
    $name = 'octave-win32-x64.tar.gz'
    $base = 'https://github.com/DabiK/octave/releases/latest/download'
    if ($env:OCTAVE_RELEASE_URL) { $base = $env:OCTAVE_RELEASE_URL.TrimEnd('/') }
    if ($base -notmatch '^(https|file)://') { throw 'OCTAVE_RELEASE_URL must start with https:// or file://.' }
    $root = Join-Path $env:LOCALAPPDATA 'Octave'
    if ($env:OCTAVE_INSTALL_DIR) { $root = [IO.Path]::GetFullPath($env:OCTAVE_INSTALL_DIR) }
    $app = Join-Path $root 'app'
    if (Test-Path -LiteralPath (Join-Path $app '.git')) { throw "$app is a Git checkout of Octave. Run octave update, or set OCTAVE_INSTALL_DIR to another folder." }
    $bin = Join-Path $app '.harness-state\bin'
    $launcher = Join-Path $bin 'octave.cmd'
    $marker = '@rem Octave Windows launcher'
    if ((Test-Path -LiteralPath $launcher) -and (Get-Content -LiteralPath $launcher -TotalCount 1) -ne $marker) { throw "Refusing to overwrite $launcher." }

    [void][IO.Directory]::CreateDirectory($root)
    $stage = Join-Path $root ".stage-$([guid]::NewGuid().ToString('N').Substring(0, 6))"
    [void][IO.Directory]::CreateDirectory($stage)
    $incomplete = $false
    try {
        $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
        $safe = @('--proto', '=https,file', '--proto-redir', '=https', '-fL', '--retry', '2', '--connect-timeout', '20')
        & $curl @safe -sS -o "$stage\SHA256SUMS" "$base/SHA256SUMS"
        Check 'Reaching the Octave releases'
        $expected = ''
        foreach ($line in Get-Content -LiteralPath "$stage\SHA256SUMS") {
            if ($line -match '^([0-9a-f]{64})\s+\*?(\S+)$' -and $Matches[2] -eq $name) { $expected = $Matches[1] }
        }
        if (-not $expected) { throw 'No version of Octave is published for Windows.' }
        Write-Host 'Downloading Octave for Windows...'
        & $curl @safe --progress-bar -o "$stage\$name" "$base/$name"
        Check 'Download'
        if ((Get-FileHash -LiteralPath "$stage\$name" -Algorithm SHA256).Hash -ne $expected) { throw 'The downloaded file does not match its published checksum. Nothing was installed. Try again.' }
        & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf "$stage\$name" -C $stage
        Check 'Unpacking'

        # A running node.exe locks its folder: put it in its final place before using it.
        $id = (Get-Content -LiteralPath "$stage\octave\app\octave-runtime" -TotalCount 1).Trim()
        if ($id -notmatch '^node-[0-9.]+-uv-[0-9.]+-win32-x64$') { throw 'The downloaded version is incomplete.' }
        $runtime = Join-Path $root "runtime\$id"
        # Strict mode refuses .Length on a missing file.
        $size = { param($folder, $file) $found = Get-Item -LiteralPath (Join-Path $folder $file) -ErrorAction SilentlyContinue; if ($found) { $found.Length } else { -1 } }
        if ('node.exe', 'npm.cmd', 'uv.exe' | Where-Object { (& $size $runtime $_) -ne (& $size "$stage\octave\runtime" $_) }) {
            [void][IO.Directory]::CreateDirectory((Join-Path $root 'runtime'))
            # Left incomplete by an interrupted installation or a power cut: set aside, deleted with the temporary folder.
            if (Test-Path -LiteralPath $runtime) { [IO.Directory]::Move($runtime, "$stage\incomplete-runtime") }
            [IO.Directory]::Move("$stage\octave\runtime", $runtime)
        }
        $options = @('--root', $root, '--stage', "$stage\octave")
        if ($SkipChromium) { $options += '--skip-chromium' }
        if ($SkipDesktop) { $options += '--skip-desktop' }
        & "$runtime\node.exe" "$stage\octave\app\bin\install-release.ts" @options
        # Exit 4: Octave is in place and the report names what is still missing. Keep a working command.
        $incomplete = $LASTEXITCODE -eq 4
        if (-not $incomplete) { Check 'Octave setup' }
    } finally {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }

    [void][IO.Directory]::CreateDirectory($bin)
    # Relative to the launcher, never to the caller's project. The runtime is read on each launch, so updates leave this file alone.
    $lines = @($marker, '@echo off', 'setlocal DisableDelayedExpansion',
        ('set "OCTAVE_GIT_BASH=' + $env:OCTAVE_GIT_BASH.Replace('%','%%') + '"'),
        'for /f "usebackq delims=" %%i in ("%~dp0..\..\octave-runtime") do set "octave_runtime=%~dp0..\..\..\runtime\%%i"',
        '"%octave_runtime%\node.exe" "%~dp0..\..\bin\octave.ts" %*', 'exit /b %errorlevel%')
    [IO.File]::WriteAllLines($launcher, $lines, [Text.Encoding]::GetEncoding([Console]::OutputEncoding.CodePage))
    if (-not $NoPath) {
        $userPath = [Environment]::GetEnvironmentVariable('Path','User')
        if (($userPath -split ';') -notcontains $bin) { [Environment]::SetEnvironmentVariable('Path', ("$userPath;$bin").Trim(';'), 'User') }
    }
    $exe = Join-Path $app 'desktop\out\Octave-win32-x64\Octave.exe'
    if (-not $SkipDesktop -and -not $NoShortcut) {
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'Octave.lnk'))
        if ($link.TargetPath -and $link.TargetPath -ne $exe) { Write-Warning 'An existing Octave shortcut points elsewhere. Leaving it unchanged. Run octave --gui.' }
        else { $link.TargetPath = $exe; $link.Arguments = '--choose-folder'; $link.WorkingDirectory = $env:USERPROFILE; $link.Save() }
    }
    Write-Host 'Local subagents run with your Windows permissions, without isolation.'
    if ($incomplete) { throw 'Octave is installed, but the report above shows a missing component. Follow its instructions, then run octave doctor.' }
    Write-Host 'Open Octave from the Start menu, or open a new terminal and run: octave'
} $SkipChromium $SkipDesktop $NoPath $NoShortcut
