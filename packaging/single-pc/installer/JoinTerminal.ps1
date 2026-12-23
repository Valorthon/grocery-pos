#Requires -Version 5.1
<#
.SYNOPSIS
    Joins a Windows terminal to the Grocery POS main PC (#397). Runs from
    the terminal package that "Make terminal package" wrote on the main PC
    (root.crt, terminal.json, this script). Needs administrator rights. No
    services and no Node on the terminal. The steps are joinPlan in
    terminal.mjs:

      join    verify root.crt's SHA-256, thumbprint and name constraints
              (#605: exactly the canonical blob below, critical), delete a
              different previously trusted root by its recorded thumbprint
              (a new main PC or a new root), trust this one (machine Root
              store, which Chrome on Windows honours), take Windows time
              from the main PC, create the "Grocery POS" Chrome shortcut and
              the "Rejoin Grocery POS" shortcut (this script, -Mode join,
              elevated), copy the package's help into the state folder
              and create "Grocery POS help" opening it from disk in Chrome
              (#637), then check TLS with a plain GET of the site root.
              With the same root already trusted (#636) it first checks the
              main PC: a certificate that does not chain to this root means
              the package is out of date (refused, nothing changed); with
              everything in place it changes nothing.
      rejoin  an alias of join, for older docs and shortcuts.
      leave   delete only the recorded root, the shortcuts and the help copy.

    "Join Grocery POS.cmd" in the package runs -Mode join -Pause -Elevate:
    the script names the package folder, then asks for administrator rights.

    It never calls /v1/health*, which the LAN site refuses (#394).
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\JoinTerminal.ps1 -Mode join
#>
[CmdletBinding()]
param(
    [ValidateSet('join', 'rejoin', 'leave')]
    [string]$Mode = 'join',
    # Set by the "Rejoin Grocery POS" shortcut: keep the window open at the end.
    [switch]$Pause,
    # Set by "Join Grocery POS.cmd" (#636): ask for administrator rights.
    [switch]$Elevate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 may default to older TLS; Caddy needs 1.2 or later.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Exit-Script([int]$Code) {
    if ($Pause) { Read-Host 'Press Enter to close' | Out-Null }
    exit $Code
}
function Stop-Refused([string]$Text) {
    Write-Host "Refused: $Text Nothing was changed." -ForegroundColor Yellow
    Exit-Script 3
}
function Stop-Failed([string]$Text) {
    Write-Host "Failed: $Text" -ForegroundColor Red
    Exit-Script 1
}

# The only name constraints a Grocery POS root may carry (#605): the DER of
# its nameConstraints extension (2.5.29.30), permitting dNSName localhost
# and iPAddress 127.0.0.1/32, ::1/128, 10.0.0.0/8, 172.16.0.0/12 and
# 192.168.0.0/16. Shipped here, not only in terminal.json. Must equal
# NAME_CONSTRAINTS_HEX in root-ca.mjs (terminal.test.mjs pins it).
$ExpectedNameConstraints = '3063a061300b82096c6f63616c686f7374300a87087f000001ffffffff3022872000000000000000000000000000000001ffffffffffffffffffffffffffffffff300a87080a000000ff000000300a8708ac100000fff00000300a8708c0a80000ffff0000'

$here = Split-Path -Parent $PSCommandPath

# #636: name the package before anything else (and before UAC), so the
# operator sees which package a shortcut uses.
if ($Mode -ne 'leave') {
    $made = ''
    try {
        $madeAt = (Get-Content -LiteralPath (Join-Path $here 'terminal.json') -Raw | ConvertFrom-Json).madeAt
        if ($madeAt) {
            $made = ', made ' + [DateTimeOffset]::Parse($madeAt, [Globalization.CultureInfo]::InvariantCulture).ToLocalTime().ToString('yyyy-MM-dd HH:mm', [Globalization.CultureInfo]::InvariantCulture)
        }
    } catch {
        # Checked properly below.
    }
    Write-Host "Using the terminal package in $here$made"
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    if ($Elevate) {
        $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Mode', $Mode, '-Pause')
        try {
            Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $arguments
        } catch {
            Stop-Refused 'Administrator rights are needed (the prompt was declined).'
        }
        exit 0
    }
    Stop-Refused 'Run this from an administrator PowerShell window.'
}

$stateDir = Join-Path $env:ProgramData 'Valorthon\GroceryPOS-Terminal'
$stateFile = Join-Path $stateDir 'terminal.json'
# The app icon is kept here (#610), so the shortcut keeps it once the
# package folder or USB drive is gone.
$appIcon = Join-Path $stateDir 'grocery-pos.ico'
$shortcuts = @(
    (Join-Path $env:PUBLIC 'Desktop\Grocery POS.lnk'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Grocery POS.lnk')
)
# #637: the local help, copied from the package, read from this PC's disk.
$helpDir = Join-Path $stateDir 'help'
$helpIcon = Join-Path $stateDir 'grocery-pos-help.ico'
$helpShortcuts = @(
    (Join-Path $env:PUBLIC 'Desktop\Grocery POS help.lnk'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Grocery POS help.lnk')
)
$rejoinShortcuts = @(
    (Join-Path $env:PUBLIC 'Desktop\Rejoin Grocery POS.lnk'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Rejoin Grocery POS.lnk')
)

$recorded = $null
if (Test-Path -LiteralPath $stateFile) {
    try {
        $recorded = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        $recordedOk = $recorded.thumbprint -match '^[0-9A-F]{40}$'
    } catch {
        $recordedOk = $false
    }
    if (-not $recordedOk) {
        Stop-Failed "$stateFile is damaged; remove the Grocery POS certificate by hand (certlm.msc) and delete that file."
    }
}

function Remove-Root([string]$Thumbprint) {
    & certutil.exe -delstore Root $Thumbprint | Out-Null
    if ($LASTEXITCODE -ne 0 -and (Test-Path -LiteralPath "Cert:\LocalMachine\Root\$Thumbprint")) {
        Stop-Failed "Could not remove the old Grocery POS certificate ($Thumbprint)."
    }
}

if ($Mode -eq 'leave') {
    if (-not $recorded) { Stop-Refused 'This terminal is not joined to a Grocery POS main PC.' }
    Remove-Root $recorded.thumbprint
    foreach ($link in ($shortcuts + $rejoinShortcuts + $helpShortcuts)) { Remove-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $stateFile -Force
    Remove-Item -LiteralPath $appIcon -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $helpIcon -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $helpDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host 'Done. This terminal no longer trusts the main PC and its Grocery POS shortcuts are gone.'
    Exit-Script 0
}

# ---------------------------------------------------------------- join/rejoin
$rootFile = Join-Path $here 'root.crt'
$infoFile = Join-Path $here 'terminal.json'
if (-not (Test-Path -LiteralPath $rootFile) -or -not (Test-Path -LiteralPath $infoFile)) {
    Stop-Refused 'root.crt or terminal.json is missing. Run this from the terminal package folder.'
}
try {
    $info = Get-Content -LiteralPath $infoFile -Raw | ConvertFrom-Json
    $infoOk = ($info.schema -eq 1 -and $info.port -eq 1443 -and
        $info.lanIp -match '^\d{1,3}(\.\d{1,3}){3}$' -and
        $info.serverUrl -eq ('https://' + $info.lanIp + ':1443') -and
        $info.rootSha256 -match '^[0-9a-f]{64}$' -and
        $info.rootThumbprint -cmatch '^[0-9A-F]{40}$')
} catch {
    $infoOk = $false
}
if (-not $infoOk) { Stop-Refused 'terminal.json is not valid.' }
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $rootFile).Hash.ToLowerInvariant()
if ($actual -ne $info.rootSha256) {
    Stop-Refused 'root.crt does not match this package (SHA-256 differs). Make a new terminal package on the main PC.'
}
# The shortcut icons (#610), when terminal.json lists them (older
# packages have none), must be the ones the package was made with.
if ($info.iconSha256) {
    foreach ($entry in $info.iconSha256.PSObject.Properties) {
        $iconFile = Join-Path $here $entry.Name
        if ($entry.Name -notmatch '^[a-z-]+\.ico$' -or -not (Test-Path -LiteralPath $iconFile) -or
            (Get-FileHash -Algorithm SHA256 -LiteralPath $iconFile).Hash.ToLowerInvariant() -ne $entry.Value) {
            Stop-Refused ($entry.Name + ' does not match this package (SHA-256 differs). Make a new terminal package on the main PC.')
        }
    }
}
# The help (#637), when terminal.json lists it (older packages have none):
# every listed file must be the one the package was made with.
$hasHelp = [bool]($info.PSObject.Properties['helpSha256'] -and $info.helpSha256)
if ($hasHelp) {
    foreach ($entry in $info.helpSha256.PSObject.Properties) {
        $helpFile = Join-Path (Join-Path $here 'help') $entry.Name
        if ($entry.Name -notmatch '^[A-Za-z-]+\.(html|css)$' -or -not (Test-Path -LiteralPath $helpFile) -or
            (Get-FileHash -Algorithm SHA256 -LiteralPath $helpFile).Hash.ToLowerInvariant() -ne $entry.Value) {
            Stop-Refused ('help\' + $entry.Name + ' does not match this package (SHA-256 differs). Make a new terminal package on the main PC.')
        }
    }
}
# The file itself must be the CA certificate terminal.json names; the
# thumbprint recorded is the certificate's own.
try {
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $rootFile
    $thumbprint = $cert.Thumbprint.ToUpperInvariant()
    $basic = @($cert.Extensions | Where-Object {
            $_ -is [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension] })
    $isCa = ($basic.Count -eq 1 -and $basic[0].CertificateAuthority)
    # PowerShell 5.1 has no decoder for 2.5.29.30: compare the raw
    # extension value and its critical flag with the shipped blob.
    $nc = @($cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.30' })
    $ncHex = ''
    if ($nc.Count -eq 1) { $ncHex = (($nc[0].RawData | ForEach-Object { $_.ToString('x2') }) -join '') }
    $isConstrained = ($nc.Count -eq 1 -and $nc[0].Critical -and $ncHex -ceq $ExpectedNameConstraints)
} catch {
    Stop-Refused 'root.crt is not a certificate. Make a new terminal package on the main PC.'
}
if ($thumbprint -ne $info.rootThumbprint -or -not $isCa) {
    Stop-Refused 'root.crt is not the CA certificate this package names (thumbprint differs). Make a new terminal package on the main PC.'
}
if (-not $isConstrained) {
    Stop-Refused "root.crt is not name-constrained to this shop's addresses (made before this check). Run the installer in repair mode on the main PC first, then make a new terminal package."
}
$url = $info.serverUrl + '/'
# The package root's key id: a chain the main PC presents was issued by it
# when an element is this root or names this key as its authority (every
# Grocery POS root has the same subject, so names prove nothing).
$rootSki = ''
$skiExt = @($cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.14' })
if ($skiExt.Count -eq 1) { $rootSki = ([System.Security.Cryptography.X509Certificates.X509SubjectKeyIdentifierExtension]$skiExt[0]).SubjectKeyIdentifier.ToLowerInvariant() }
$script:issuedByPackageRoot = $false
# Records the presented chain; validation itself is unchanged (only a
# chain without policy errors is accepted).
[Net.ServicePointManager]::ServerCertificateValidationCallback = {
    param($sender, $certificate, $chain, $errors)
    try {
        if ($chain) {
            foreach ($element in $chain.ChainElements) {
                if ($element.Certificate.Thumbprint -eq $thumbprint) { $script:issuedByPackageRoot = $true }
                foreach ($ext in $element.Certificate.Extensions) {
                    if ($rootSki -and $ext.Oid.Value -eq '2.5.29.35' -and
                        (($ext.RawData | ForEach-Object { $_.ToString('x2') }) -join '').Contains($rootSki)) {
                        $script:issuedByPackageRoot = $true
                    }
                }
            }
        }
    } catch {
        # Unknown issuer: treated as not this package's root.
    }
    return $errors -eq [Net.Security.SslPolicyErrors]::None
}
function Get-TrustFailureText([bool]$FreshJoin) {
    if (-not $script:issuedByPackageRoot) {
        if ($FreshJoin) {
            return "The certificate from this package was installed, but the main PC now uses a newer one. Copy the new terminal package over $here and run Rejoin Grocery POS."
        }
        return $staleText
    }
    return "The main PC's certificate could not be verified. This PC's date and time: $(Get-Date). Check this PC's date and time, then run this again."
}

# A TLS failure because the certificate is not trusted (not an unreachable
# main PC): WebException status TrustFailure.
function Test-TrustFailure($ErrorRecord) {
    $e = $ErrorRecord.Exception
    while ($e) {
        if ($e -is [System.Net.WebException] -and $e.Status -eq [System.Net.WebExceptionStatus]::TrustFailure) { return $true }
        $e = $e.InnerException
    }
    return $false
}
$staleText = "This package is out of date: the main PC's certificate was renewed. Copy the new terminal package over $here and run Rejoin Grocery POS again."

# #636: join and rejoin are one step. A different recorded root is replaced;
# the same root already trusted is checked against the main PC first.
$replacing = $recorded -and ($recorded.thumbprint -ne $thumbprint)
$rootTrusted = Test-Path -LiteralPath "Cert:\LocalMachine\Root\$thumbprint"
if ($recorded -and -not $replacing -and $rootTrusted) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Uri $url
        if ($response.StatusCode -ne 200) { throw "HTTP $($response.StatusCode)" }
    } catch {
        if (Test-TrustFailure $_) {
            Write-Host "Failed: $(Get-TrustFailureText $false) Nothing was changed." -ForegroundColor Red
            Exit-Script 1
        }
        Stop-Failed ("The main PC did not answer at $url ($($_.Exception.Message)). Nothing was changed.`n" +
            'Check that the main PC is on and on the same network; then run this again.')
    }
    $complete = $true
    foreach ($link in ($shortcuts + $rejoinShortcuts)) {
        if (-not (Test-Path -LiteralPath $link)) { $complete = $false }
    }
    # #637: a newer package's help (or a missing copy) is not complete.
    if ($hasHelp) {
        if (-not (Test-Path -LiteralPath $helpIcon)) { $complete = $false }
        foreach ($link in $helpShortcuts) {
            if (-not (Test-Path -LiteralPath $link)) { $complete = $false }
        }
        foreach ($entry in $info.helpSha256.PSObject.Properties) {
            $copy = Join-Path $helpDir $entry.Name
            if (-not (Test-Path -LiteralPath $copy) -or
                (Get-FileHash -Algorithm SHA256 -LiteralPath $copy).Hash.ToLowerInvariant() -ne $entry.Value) {
                $complete = $false
            }
        }
    }
    if ($complete) {
        Write-Host "Already joined to $($info.serverUrl); nothing changed."
        Exit-Script 0
    }
}

if ($replacing) { Remove-Root $recorded.thumbprint }

# Display only: the owner compares it with what the main PC showed.
Write-Host "Certificate thumbprint: $thumbprint"
Write-Host 'Compare it with the thumbprint the main PC showed for its terminal package (and README.txt).'

& certutil.exe -addstore -f Root $rootFile | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-Failed 'Could not add the Grocery POS certificate to the Windows Root store.' }

New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
@{ thumbprint = $thumbprint; serverUrl = $info.serverUrl } |
    ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8
$packageIcon = Join-Path $here 'grocery-pos.ico'
if (Test-Path -LiteralPath $packageIcon) { Copy-Item -LiteralPath $packageIcon -Destination $appIcon -Force }

# Windows time from the main PC (it serves NTP since #398). w32time is
# trigger-start on workgroup PCs, so it starts automatically from now on,
# without the triggers that stop it again.
& sc.exe config w32time start= auto | Out-Null
& sc.exe triggerinfo w32time delete | Out-Null
Start-Service -Name w32time -ErrorAction SilentlyContinue
& w32tm.exe /config ('/manualpeerlist:' + $info.lanIp + ',0x8') /syncfromflags:manual /update | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-Failed 'Could not set Windows time to follow the main PC.' }
$timeWarning = ''
& w32tm.exe /resync /force | Out-Null
if ($LASTEXITCODE -ne 0) {
    $timeWarning = "`nWarning: the clock could not sync from the main PC yet. Check that the main PC is on; Windows retries by itself."
}

$chrome = $null
foreach ($hive in 'HKLM:', 'HKCU:') {
    $key = "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
    $item = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    if ($item -and $item.'(default)' -and (Test-Path -LiteralPath $item.'(default)')) {
        $chrome = $item.'(default)'
        break
    }
}
if (-not $chrome) { Stop-Failed 'Google Chrome is not installed. Install it, then run this again.' }
$shell = New-Object -ComObject WScript.Shell
foreach ($link in $shortcuts) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $link) | Out-Null
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = $chrome
    $shortcut.Arguments = '--profile-directory=Default --new-window ' + $url
    $shortcut.Description = 'Open Grocery POS in Google Chrome'
    $shortcut.IconLocation = $appIcon + ',0'
    $shortcut.Save()
}

# "Rejoin Grocery POS" (#605): this script from this package folder with
# -Mode join (#636; join replaces another root by itself). Copying a new package over this folder makes the rejoin one
# click. Marked "Run as administrator" (the .lnk RunAsUser flag, 0x20 in
# the LinkFlags byte at offset 0x15), as the script needs.
$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach ($link in $rejoinShortcuts) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $link) | Out-Null
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = $powershellExe
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Mode join -Pause'
    $shortcut.WorkingDirectory = $here
    $shortcut.Description = 'Rejoin the Grocery POS main PC with the terminal package in ' + $here
    $shortcut.IconLocation = (Join-Path $here 'rejoin-grocery-pos.ico') + ',0'
    $shortcut.Save()
    $bytes = [IO.File]::ReadAllBytes($link)
    $bytes[0x15] = $bytes[0x15] -bor 0x20
    [IO.File]::WriteAllBytes($link, $bytes)
}

# "Grocery POS help" (#637): the package's help copied to this PC (an old
# copy replaced), opened from disk in Chrome, so it works while the main PC
# is off or this terminal cannot connect. Not elevated.
if ($hasHelp) {
    $helpPartial = $helpDir + '.partial'
    Remove-Item -LiteralPath $helpPartial -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $helpPartial | Out-Null
    foreach ($entry in $info.helpSha256.PSObject.Properties) {
        Copy-Item -LiteralPath (Join-Path (Join-Path $here 'help') $entry.Name) -Destination (Join-Path $helpPartial $entry.Name) -Force
    }
    Remove-Item -LiteralPath $helpDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $helpDir) {
        Stop-Failed "Could not replace the old help in $helpDir (a file in it may be open). Close the help window, then run this again."
    }
    # A virus scanner may still hold a file that was just copied.
    for ($attempt = 1; ; $attempt++) {
        try {
            Rename-Item -LiteralPath $helpPartial -NewName 'help' -ErrorAction Stop
            break
        }
        catch {
            if ($attempt -ge 10) {
                Stop-Failed "Could not put the new help in $helpDir ($($_.Exception.Message)). Run this again."
            }
            Start-Sleep -Milliseconds 500
        }
    }
    $packageHelpIcon = Join-Path $here 'grocery-pos-help.ico'
    if (Test-Path -LiteralPath $packageHelpIcon) { Copy-Item -LiteralPath $packageHelpIcon -Destination $helpIcon -Force }
    $helpUri = ([System.Uri](Join-Path $helpDir 'index.html')).AbsoluteUri
    foreach ($link in $helpShortcuts) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $link) | Out-Null
        $shortcut = $shell.CreateShortcut($link)
        $shortcut.TargetPath = $chrome
        $shortcut.Arguments = '--profile-directory=Default --new-window "' + $helpUri + '"'
        $shortcut.WorkingDirectory = $helpDir
        $shortcut.Description = 'Grocery POS: guides and what to do when something goes wrong'
        $shortcut.IconLocation = $helpIcon + ',0'
        $shortcut.Save()
    }
}

# A plain GET of the site root over TLS checked against the Windows Root
# store: 200 means the main PC answers and its certificate is trusted.
try {
    $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Uri $url
    if ($response.StatusCode -ne 200) { throw "HTTP $($response.StatusCode)" }
} catch {
    if (Test-TrustFailure $_) { Stop-Failed (Get-TrustFailureText (-not $recorded -or $replacing)) }
    Stop-Failed ("Joined, but the main PC did not answer securely at $url ($($_.Exception.Message)).`n" +
        'Check that the main PC is on, on the same network, and that its date and time are right; then run this again.')
}

Write-Host ("Done. This terminal trusts the main PC and opens Grocery POS at $url" + $timeWarning)
Exit-Script 0
