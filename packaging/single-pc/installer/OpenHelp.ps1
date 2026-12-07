#Requires -Version 5.1
<#
.SYNOPSIS
    "Grocery POS help" shortcut target: opens the local help contents page
    (release\help\index.html) straight from disk in Google Chrome, found as
    Launch.ps1 finds it, else in the default browser. Needs no service, so it
    works while Grocery POS is stopped. Runs as the logged-on user.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Release,
    # A page of the help (CheckHealth.ps1 opens RECOVERY.html); default the contents.
    [ValidatePattern('^[A-Za-z-]+\.html$')][string]$Page = 'index.html'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$index = Join-Path (Join-Path $Release 'help') $Page
if (-not (Test-Path -LiteralPath $index)) {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show(
        'The Grocery POS help is missing. Run a repair, or contact your vendor.',
        'Grocery POS help',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Warning)
    exit 1
}
$uri = ([System.Uri](Resolve-Path -LiteralPath $index).ProviderPath).AbsoluteUri

$chrome = $null
foreach ($hive in 'HKLM:', 'HKCU:') {
    $key = "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
    $item = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    if ($item -and $item.'(default)' -and (Test-Path -LiteralPath $item.'(default)')) {
        $chrome = $item.'(default)'
        break
    }
}
if ($chrome) {
    Start-Process -FilePath $chrome -ArgumentList @('--new-window', $uri)
} else {
    # No Chrome: the default browser opens the same page.
    Start-Process -FilePath $index
}
exit 0
