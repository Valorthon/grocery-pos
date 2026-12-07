#Requires -Version 5.1
<#
.SYNOPSIS
    "Renew local certificate" shortcut target (#607). Makes a new local
    certificate authority (renew-ca.mjs renew) every time it is run. When
    the current one is still valid it first asks, naming its expiry date;
    No changes nothing. It refuses while a shift is open or an offline
    lease is active. It needs administrator rights, so it asks for
    elevation through the normal Windows prompt.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$DataRoot,
    [Parameter(Mandatory = $true)][string]$Release
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

$title = 'Grocery POS: Renew local certificate'

function Show-Message([string]$Text, [string]$Icon = 'Information') {
    [void][System.Windows.Forms.MessageBox]::Show(
        $Text, $title,
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::$Icon)
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    try {
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
            '-File', ('"' + $PSCommandPath + '"'),
            '-DataRoot', ('"' + $DataRoot + '"'),
            '-Release', ('"' + $Release + '"'))
    } catch {
        Show-Message 'Renewing the local certificate needs administrator permission. Nothing was changed.' 'Warning'
    }
    exit 0
}

$node = Join-Path $Release 'node\node.exe'
$script = Join-Path $Release 'tools\installer\renew-ca.mjs'

function Invoke-Renew([string[]]$Extra) {
    $err = [System.IO.Path]::GetTempFileName()
    $out = [System.IO.Path]::GetTempFileName()
    try {
        $quoted = @(@($script, 'renew', '--data-root', $DataRoot, '--release', $Release) |
            ForEach-Object { '"' + ($_ -replace '(\\+)$', '$1$1') + '"' }) + $Extra
        $process = Start-Process -FilePath $node -ArgumentList $quoted -Wait -PassThru `
            -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
        return @{
            Code = $process.ExitCode
            Out = @(Get-Content -LiteralPath $out)
            Err = @(Get-Content -LiteralPath $err | Where-Object { $_ -match '^(Refused: |Failed: )' })
        }
    } finally {
        Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
    }
}

$run = Invoke-Renew @()
if ($run.Code -eq 4) {
    # Still valid: renew only when the owner says yes (owner decision 2026-12-07).
    $confirm = @($run.Out | Where-Object { $_ -match '^Confirm: ' })
    $valid = 'The local certificate is still valid.'
    if ($confirm.Count) { $valid = 'The local certificate is still valid until ' + $confirm[-1].Substring(9) + '.' }
    $answer = [System.Windows.Forms.MessageBox]::Show(
        ("$valid`n`n" +
            'Renewing it now means every LAN terminal must rejoin right away ' +
            '(until then they cannot connect).' + "`n`nRenew it anyway?"),
        $title,
        [System.Windows.Forms.MessageBoxButtons]::YesNo,
        [System.Windows.Forms.MessageBoxIcon]::Question,
        [System.Windows.Forms.MessageBoxDefaultButton]::Button2)
    if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) {
        Show-Message 'Nothing was changed.'
        exit 0
    }
    $run = Invoke-Renew @('--confirm')
}
if ($run.Code -ne 0) {
    $reason = 'The renewal tool reported an error.'
    if ($run.Err.Count) { $reason = $run.Err[-1] }
    Show-Message ("The local certificate was not renewed.`n`n$reason") 'Error'
    exit 1
}
$done = @($run.Out | Where-Object { $_ -match '^(Done|Root thumbprint|Warning): ' })
$next = @($run.Out | Where-Object { $_ -match '^Next: ' } | ForEach-Object { '- ' + $_.Substring(6) })
Show-Message (($done -join "`n") + "`n`nNext steps:`n" + ($next -join "`n"))
exit 0
