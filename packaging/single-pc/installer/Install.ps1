<#
.SYNOPSIS
    Grocery POS single-PC installer bootstrap (#362).
.DESCRIPTION
    Run from the root of a prepared offline bundle, in an elevated Windows
    PowerShell. -ManifestSha256 is the bundle-manifest.json SHA-256 that
    bundle.mjs printed on the vendor's build machine, compared out of band
    (the manifest travels with the files it describes, so it alone only
    detects corruption). Nothing is executed from the bundle folder itself,
    which may be user-writable (USB stick, Downloads): node\ and tools\ are
    copied into a fresh folder under %ProgramFiles% (administrators only),
    unlisted files are refused, every file is verified there, and the copy
    runs install.mjs, which verifies the release before changing anything.
    Nothing is downloaded.
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode install -AdminUsername owner
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode repair
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode repair -LanIp 192.168.1.10
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode uninstall
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode handover-done
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode upgrade
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode upgrade-rollback -RestoreBackup <pre-upgrade backup id>
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode upgrade-status
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode restore-verify -From D:\GroceryPOS-backup-<id>
.EXAMPLE
    .\Install.ps1 -ManifestSha256 <hash> -Mode restore -From D:\GroceryPOS-backup-<id> -Confirm <id>
.NOTES
    restore and restore-verify (#366) run backup\restore.mjs and backup.mjs
    verify with node, mongod, the Database Tools and the API driver all from
    the verified admin-only copy, never from the bundle folder.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9A-Fa-f]{64}$')]
    [string]$ManifestSha256,
    [ValidateSet('install', 'repair', 'uninstall', 'handover-done',
        'upgrade', 'upgrade-rollback', 'upgrade-status',
        'restore', 'restore-verify')]
    [string]$Mode = 'install',
    [string]$AdminUsername,
    [string]$StoreTimezone,
    [string]$BackupTime,
    # LAN terminals (#396): this PC's fixed private IPv4 address, or 'none'.
    [ValidatePattern('^(none|[0-9]{1,3}(\.[0-9]{1,3}){3})$')]
    [string]$LanIp,
    [switch]$RemoveCaTrust,
    [ValidatePattern('^[0-9A-Za-z-]{1,80}$')]
    [string]$RestoreBackup,
    [switch]$AcceptNewerSales,
    [string]$From,
    [ValidatePattern('^[0-9A-Za-z-]{1,80}$')]
    [string]$Confirm,
    [switch]$AcceptOpenShifts,
    [switch]$AcceptPendingOffline
)

# Windows 10 1507/1511 ship PowerShell 5.0; a Requires directive would abort
# with PowerShell's own error, so check here in 5.0-safe syntax (#488).
if ($PSVersionTable.PSVersion -lt [version]'5.1') {
    [Console]::Error.WriteLine('This Windows 10 is too old to run the installer. Update Windows 10 to version 22H2, then run the installer again.')
    exit 1
}

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Stop-Refused([string]$Text) {
    Write-Host "Refused: $Text"
    exit 3
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Stop-Refused 'run Windows PowerShell as an administrator.'
}
# Mode-specific options are refused elsewhere, never silently ignored.
$restoreMode = ($Mode -eq 'restore' -or $Mode -eq 'restore-verify')
if ($RestoreBackup -and $Mode -ne 'upgrade-rollback') {
    Stop-Refused '-RestoreBackup only goes with -Mode upgrade-rollback.'
}
if ($AcceptNewerSales -and -not ($Mode -eq 'restore' -or ($Mode -eq 'upgrade-rollback' -and $RestoreBackup))) {
    Stop-Refused '-AcceptNewerSales only goes with -Mode restore or -Mode upgrade-rollback -RestoreBackup.'
}
if (($From -and -not $restoreMode) -or (($Confirm -or $AcceptOpenShifts -or $AcceptPendingOffline) -and $Mode -ne 'restore')) {
    Stop-Refused '-From only goes with -Mode restore or restore-verify; -Confirm, -AcceptOpenShifts and -AcceptPendingOffline only with -Mode restore.'
}
if ($LanIp -and $Mode -ne 'install' -and $Mode -ne 'repair') {
    Stop-Refused '-LanIp only goes with -Mode install or repair (an upgrade keeps the current LAN IP; change it afterwards with -Mode repair -LanIp).'
}
if ($restoreMode) {
    if (-not $From) { Stop-Refused "-Mode $Mode needs -From <backup folder>." }
    if ($Mode -eq 'restore' -and -not $Confirm) { Stop-Refused '-Mode restore needs -Confirm <backup id>.' }
    # Absolute only: nothing depends on the current directory.
    if (-not [System.IO.Path]::IsPathRooted($From)) { Stop-Refused '-From must be a full path (for example D:\GroceryPOS-backup-<id>).' }
    $From = [System.IO.Path]::GetFullPath($From)
    if (-not (Test-Path -LiteralPath $From -PathType Container)) { Stop-Refused "-From $From is not a folder." }
}

$bundle = $PSScriptRoot
$manifestPath = Join-Path $bundle 'bundle-manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
    Stop-Refused 'this folder is not a Grocery POS bundle.'
}
# Read once: the bytes that were hashed are the bytes that are parsed.
$manifestBytes = [System.IO.File]::ReadAllBytes($manifestPath)
$sha = [System.Security.Cryptography.SHA256]::Create()
$manifestHash = ([System.BitConverter]::ToString($sha.ComputeHash($manifestBytes)) -replace '-', '').ToLowerInvariant()
if ($manifestHash -ne $ManifestSha256.ToLowerInvariant()) {
    Stop-Refused ("bundle-manifest.json has SHA-256 $manifestHash, not the one the vendor " +
        'recorded. Do not install this bundle; rebuild or recopy it.')
}
$manifest = [System.Text.Encoding]::UTF8.GetString($manifestBytes) | ConvertFrom-Json

# Expected files of the code that runs: release/node/** and release/tools/**;
# a restore also runs mongod, the Database Tools and the API's driver.
$parts = @('node', 'tools')
if ($restoreMode) { $parts += @('mongodb', 'api') }
$partPattern = '^release/(' + ($parts -join '|') + ')/(.+)$'
$expected = @{}
foreach ($entry in $manifest.files.PSObject.Properties) {
    if ($entry.Name -match $partPattern) {
        $expected[$entry.Name.Substring('release/'.Length)] = $entry.Value
    }
}
if (-not $expected.ContainsKey('node/node.exe') -or
    -not $expected.ContainsKey('tools/installer/install.mjs')) {
    Stop-Refused 'the bundle manifest lists no installer.'
}

# A fresh folder under Program Files: only administrators and SYSTEM can
# write there, so nothing can change between verification and execution.
$programDir = Join-Path $env:ProgramFiles 'Valorthon\GroceryPOS'

# Removes a run folder (#622). Windows PowerShell 5.1's Remove-Item -Recurse
# fails on read-only files and while node.exe's handles are still closing,
# so clear the attributes, retry, then fall back to rd. Never throws.
function Remove-RunFolder([string]$path) {
    for ($try = 0; $try -lt 5 -and (Test-Path -LiteralPath $path); $try++) {
        if ($try -gt 0) { Start-Sleep -Seconds 1 }
        try {
            # Never follow a reparse point out of the folder.
            if ((Get-Item -LiteralPath $path -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return }
            Get-ChildItem -LiteralPath $path -Recurse -Force -Attributes !ReparsePoint -ErrorAction SilentlyContinue |
                Where-Object { -not $_.PSIsContainer -and $_.IsReadOnly } |
                ForEach-Object { $_.IsReadOnly = $false }
            Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop
        } catch {
            & cmd.exe /d /c rd /s /q "`"$path`"" 2>$null | Out-Null
        }
    }
}

# Every installer-run-* folder this script made: its own, and stale ones
# an earlier run could not remove. Runs after this run's node has exited.
function Remove-StaleRunFolders {
    if (-not (Test-Path -LiteralPath $programDir)) { return }
    foreach ($old in Get-ChildItem -LiteralPath $programDir -Directory -Force -Filter 'installer-run-*' -ErrorAction SilentlyContinue) {
        if ($old.Name -match '^installer-run-[0-9a-f]{32}$') { Remove-RunFolder $old.FullName }
    }
}

# One installer run at a time (#622): another run's cleanup would delete
# this run's folder. Held until the process exits.
$installerMutex = New-Object System.Threading.Mutex($false, 'Global\GroceryPOS-Installer')
try { $owned = $installerMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { Stop-Refused 'another Grocery POS installer is running. Wait for it to finish, then try again.' }

$run = Join-Path $programDir ('installer-run-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run -Force | Out-Null
$code = 1
try {
    foreach ($part in $parts) {
        Copy-Item -LiteralPath (Join-Path $bundle "release\$part") -Destination $run -Recurse
    }
    $seen = 0
    foreach ($file in Get-ChildItem -LiteralPath $run -Recurse -File -Force) {
        $relative = $file.FullName.Substring($run.Length + 1) -replace '\\', '/'
        if (-not $expected.ContainsKey($relative)) {
            throw "REFUSED:the bundle holds an unlisted file: release/$relative"
        }
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash.ToLowerInvariant()
        if ($hash -ne $expected[$relative]) {
            throw "REFUSED:release/$relative does not match the bundle manifest."
        }
        $seen++
    }
    if ($seen -ne $expected.Count) {
        throw 'REFUSED:the bundle is missing installer files.'
    }

    # Upgrades (#364) run the new bundle's upgrade tool from the same
    # verified copy; it re-verifies the whole release itself.
    $upgradeCommands = @{ 'upgrade' = 'upgrade'; 'upgrade-rollback' = 'rollback'; 'upgrade-status' = 'status' }
    if ($restoreMode) {
        foreach ($needed in 'tools/backup/restore.mjs', 'tools/backup/backup.mjs', 'mongodb/bin/mongod.exe',
            'mongodb/bin/mongorestore.exe', 'api/package.json') {
            if (-not $expected.ContainsKey($needed)) { throw "REFUSED:this bundle has no release/$needed." }
        }
        $dataRoot = Join-Path $env:ProgramData 'Valorthon\GroceryPOS'
        $runtime = @('--mongod', (Join-Path $run 'mongodb\bin\mongod.exe'),
            '--tools', (Join-Path $run 'mongodb\bin'), '--api', (Join-Path $run 'api'))
        if ($Mode -eq 'restore') {
            $nodeArgs = @((Join-Path $run 'tools\backup\restore.mjs'), '--data-root', $dataRoot,
                '--from', $From, '--confirm', $Confirm) + $runtime
            if ($AcceptOpenShifts) { $nodeArgs += '--accept-open-shifts' }
            if ($AcceptNewerSales) { $nodeArgs += '--accept-newer-sales' }
            if ($AcceptPendingOffline) { $nodeArgs += '--accept-pending-offline' }
        } else {
            $nodeArgs = @((Join-Path $run 'tools\backup\backup.mjs'), 'verify', '--data-root', $dataRoot) +
                $runtime + @('--from', $From)
        }
    } elseif ($upgradeCommands.ContainsKey($Mode)) {
        if (-not $expected.ContainsKey('tools/upgrade/upgrade.mjs')) {
            throw 'REFUSED:this bundle has no upgrade tool.'
        }
        $nodeArgs = @((Join-Path $run 'tools\upgrade\upgrade.mjs'), $upgradeCommands[$Mode])
    } else {
        $nodeArgs = @((Join-Path $run 'tools\installer\install.mjs'), $Mode)
    }
    if ($Mode -eq 'upgrade-rollback' -and $RestoreBackup) {
        $nodeArgs += @('--restore-backup', $RestoreBackup)
        if ($AcceptNewerSales) { $nodeArgs += '--accept-newer-sales' }
    }
    if ($Mode -eq 'install' -or $Mode -eq 'repair' -or $Mode -eq 'upgrade') {
        # The manifest bytes already checked against -ManifestSha256, written
        # into the admin-only run folder; install.mjs never reads the bundle's.
        $verifiedManifest = Join-Path $run 'bundle-manifest.json'
        [System.IO.File]::WriteAllBytes($verifiedManifest, $manifestBytes)
        $nodeArgs += @('--bundle', $bundle, '--manifest', $verifiedManifest,
            '--manifest-sha256', $manifestHash)
        if ($BackupTime -and $Mode -ne 'upgrade') { $nodeArgs += @('--backup-time', $BackupTime) }
        if ($LanIp) { $nodeArgs += @('--lan-ip', $LanIp) }
    }
    if ($Mode -eq 'install') {
        if ($AdminUsername) { $nodeArgs += @('--admin-username', $AdminUsername) }
        if ($StoreTimezone) { $nodeArgs += @('--store-timezone', $StoreTimezone) }
    }
    if ($Mode -eq 'uninstall' -and $RemoveCaTrust) { $nodeArgs += '--remove-ca-trust' }

    & (Join-Path $run 'node\node.exe') @nodeArgs
    $code = $LASTEXITCODE
} catch {
    # Refusals inside the try still reach the finally below, which an exit
    # here would not guarantee.
    if ($_.Exception.Message -notlike 'REFUSED:*') { throw }
    Write-Host ('Refused: ' + $_.Exception.Message.Substring(8))
    $code = 3
} finally {
    # This script runs from the bundle, never from $run, so nothing it
    # executes lives in the folder being removed.
    Remove-RunFolder $run
    Remove-StaleRunFolders
    if (Test-Path -LiteralPath $run) {
        Write-Host "Note: could not remove $run; the next installer run removes it."
    }
}
if ($Mode -eq 'uninstall' -and (Test-Path -LiteralPath $programDir) -and
    -not (Get-ChildItem -LiteralPath $programDir -Force)) {
    Remove-Item -LiteralPath $programDir -Force
}
exit $code
