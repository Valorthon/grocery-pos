# Windows 10/11 x64 acceptance runbook (#357, #366)

The one executable runbook for accepting a single-PC release on the target.
It replaces [../proof/ACCEPTANCE-CHECKLIST.md](../proof/ACCEPTANCE-CHECKLIST.md)
and keeps that file's numbering: **A1–A6 and B1–B17 are unchanged**. **B18**
adds the customer display with the GCash QR (#603, #705). **C1–C8** collect
the Windows-only items that #358–#365 left open, **C9** adds the run lock
(#679), **C10** the certificate renewal (#607), and **R1** is the release check done before anything is installed.
**D1–D13** accept LAN terminals on two-PC hardware (#401, epic #402): a main
PC plus at least one Windows terminal joined to it.

**This file is a blank template.** Test rounds 1 to 9 ran on Windows 11;
Windows 10 has never been run (#493). Their results are on GitHub, not here:
#615 is round 9, and #677 lists what is still to test. Copy this file per
run, fill the copy, keep it with the evidence files outside the repository,
and never record a result that was not observed on the target. A blank or
failed item keeps #366 (Parts A to C) or #401 (Part D) open. `readiness.mjs`
refuses a committed runbook with a recorded result.

Fields marked `____` are filled by the operator. Each scenario names the
shipped tool to use, the expected result, the evidence to keep and the issue
it closes. Scenarios marked **[harness]** have an automated read-only part in
[acceptance.mjs](acceptance.mjs) (see "Harness" below); the rest are manual.

No scenario here may run against a customer's PC or customer data
(owner, 2026-11-14): use a vendor-owned test PC and test records only.

## Index

"Closes" names the issue each row came from. #357–#365, #393–#399 and #679
are already closed: a failure in one of their rows gets a new issue.

| Id  | Scenario                                            | Closes                | Harness |
| --- | --------------------------------------------------- | --------------------- | ------- |
| R1  | Release bundle verified before install              | #366                  | yes     |
| A1  | Target eligibility (CPU, OS, storage)               | #357                  | yes     |
| A2  | Component qualification                             | #357                  | partly  |
| A3  | Compiled-runtime proof (`proof/run.mjs`)            | #357                  | no      |
| A4  | Native password verification                        | #357                  | no      |
| A5  | Authenticated MongoDB transactions                  | #357                  | no      |
| A6  | Hardware measurements (4 GB target)                 | #357                  | no      |
| B1  | Clean install, first ADMIN, forced change           | #366, #361, #362      | partly  |
| B2  | Reboot before Windows logon                         | #366, #360, #362      | partly  |
| B3  | Internet off, local API reachable                   | #366, #359            | no      |
| B4  | Real API outage and recovery                        | #366, #359            | no      |
| B5  | Authenticated transactions on the installed DB      | #366                  | no      |
| B6  | LAN refusal                                         | #366, #358, #393–#396 | partly  |
| B7  | Replacement-PC restore                              | #366, #363            | partly  |
| B8  | Populated and interrupted upgrade                   | #366, #364            | partly  |
| B9  | Stale browser assets                                | #366, #364            | no      |
| B10 | Pending receipt preservation                        | #366, #364, #363      | no      |
| B11 | Crash and power-cut recovery                        | #366, #360, #362      | no      |
| B12 | Repair, uninstall, reinstall                        | #366, #362            | no      |
| B13 | Local HTTPS origin without warning                  | #366, #358, #362      | partly  |
| B14 | Workload on the 4 GB PC                             | #366, #357            | no      |
| B15 | Documentation followed as written                   | #366                  | no      |
| B16 | Installer ACLs                                      | #362, #360, #361      | yes     |
| B17 | Back up to USB drive                                | #362, #363            | no      |
| B18 | Customer display on a second screen, GCash QR       | #603, #705            | no      |
| C1  | Browser auth flows at the installed origin          | #358                  | no      |
| C2  | Service registration, accounts, env and TLS state   | #360, #362            | yes     |
| C3  | Listener binds                                      | #358, #360, #396      | yes     |
| C4  | Scheduled tasks, Windows backup tools, media checks | #362, #363            | partly  |
| C5  | Failure exercises                                   | #365                  | partly  |
| C6  | Owner tools: Check, help, standard user             | #365                  | partly  |
| C7  | Upgrade modes and the 30-minute window              | #364                  | partly  |
| C8  | Preflight refusals and stop timing                  | #362                  | no      |
| C9  | Run lock: two installers or backups at once         | #679, #622            | no      |
| C10 | Renew local certificate                             | #607, #605            | no      |
| D1  | LAN site service, firewall and shared root          | #401, #396            | partly  |
| D2  | Join, rejoin and leave a Windows terminal           | #401, #397            | no      |
| D3  | Concurrent sales on two terminals                   | #401, #395            | no      |
| D4  | Cable pull mid-shift, offline cash and sync         | #401, #359, #37       | no      |
| D5  | Upgrade with a stale terminal tab                   | #401, #364            | no      |
| D6  | Restore logs every terminal out                     | #401, #363            | no      |
| D7  | Replacement PC, then rejoin                         | #401, #363, #396      | no      |
| D8  | LAN IP change                                       | #401, #396, #397      | no      |
| D9  | Terminal clock ±5 min and ±3 h                      | #401, #398            | no      |
| D10 | Time server (NTP) rule and `timeServer` check       | #401, #398            | no      |
| D11 | Caddy leaf renewal: "not yet valid" watch           | #401, #398            | no      |
| D12 | `lanNetwork` and `lanProxy` diagnostics             | #401, #399, #396      | no      |
| D13 | Terminal label before a shift                       | #401, #399            | no      |

## 0. Run record

| Field                                         | Value  |
| --------------------------------------------- | ------ |
| Operator / date (store timezone)              | `____` |
| Source commit (full 40 characters)            | `____` |
| Bundle version and `bundle-manifest.json` SHA | `____` |
| Windows edition, version, build (`winver`)    | `____` |
| CPU model, vendor (Intel/AMD), cores          | `____` |
| Installed RAM (GB), type                      | `____` |
| Storage type (HDD/SATA SSD/NVMe), free GB     | `____` |
| Physical PC or VM (vCPUs, RAM, security)      | `____` |
| Chrome version (`chrome://version`)           | `____` |
| Joined Windows terminal (B6, D1–D13)          | `____` |
| Device on another subnet (for B6)             | `____` |
| Main PC LAN IP (and the D8 replacement IP)    | `____` |
| Two USB drives, one SD card (for B17/C4)      | `____` |
| Second screen, phone with GCash (for B18)     | `____` |
| Evidence folder path                          | `____` |

## Harness

On the target, after B1, copy the source's `packaging\single-pc\` folder
into an **admin-only** folder (for example
`C:\Program Files\Valorthon\GroceryPOS-Acceptance\`, which standard users
cannot write; never run it elevated from a USB stick, Downloads or the
Desktop), compare `Get-FileHash` of `acceptance\acceptance.mjs` with the
commit's file, and run it from there in an elevated Windows PowerShell (the
harness imports `..\runtime` and `..\installer`; it runs with the installed
release's own `node.exe`, so no developer tooling is needed). Delete the
folder after the run:

```powershell
.\acceptance\Acceptance.ps1 -Out <evidence folder>\checks-<n>.json -Commit <40 hex> `
    [-Bundle <bundle folder> -ManifestSha256 <recorded hash>]
```

It runs only read-only checks (platform facts, bundle verification,
services, listeners, Windows-trusted HTTPS, ACLs, tasks, shortcuts,
`diagnose.mjs check --json`, `backup.mjs status`, the upgrade journal) and
writes a new JSON (an existing file is refused). Connection strings,
`password=`/`secret=`/`token=` values, JWTs and long key-like strings are
redacted; SHA-256 digests are kept. Status per check: `pass`, `fail`,
`error` (the command could not run) or `manual` (needs the operator). It
lists every manual scenario. **A harness pass is not acceptance**: record
each scenario below. Exit 0 no failures, 1 something failed, 2 usage, 3
refused (not Windows, or the output exists). Run it again after each
lifecycle step (B2, B8, B11, B12) with a new `-Out`.

The harness has been tested on Linux with recorded Windows command output
only (`acceptance.test.mjs`); there is **no record of a run on Windows**. A PowerShell
parse error or a command whose output differs from the recordings is itself
a finding: record it in C2 and fix the harness.

## R1. Release bundle verified before install

Steps (vendor build machine, then target):

1. Build: `node packaging/single-pc/installer/bundle.mjs --out <new folder>`;
   note the printed `bundle-manifest.json SHA-256` in the build log kept apart
   from the USB stick.
2. `node packaging/single-pc/acceptance/readiness.mjs --bundle <folder>
--manifest-sha256 <hash> --caddy <caddy 2.11.9>` exits 0 (on Windows the
   bundle's caddy.exe adapts the configs without `--caddy`).
3. On the target: `(Get-FileHash .\bundle-manifest.json).Hash` equals the
   recorded hash.

Expected: readiness "Ready (bundle verified)"; the hashes match.

Evidence: build log `____`, readiness output `____`, `Get-FileHash` `____`.
Result (PASS/FAIL): `____`

## Part A: #357 platform proof

### A1. Target eligibility (CPU, OS, storage)

Steps:

1. `winver` and `Get-CimInstance Win32_OperatingSystem | Select Caption,Version,BuildNumber,OSArchitecture`.
2. `Get-CimInstance Win32_Processor | Select Name,Manufacturer,NumberOfCores,NumberOfLogicalProcessors,Architecture`.
3. `Get-PhysicalDisk | Select FriendlyName,MediaType,BusType,Size` and `Get-Volume`.
4. Check the CPU against Microsoft's supported processor lists for the
   installed Windows version and the build against its release health.

The harness `platform` check records steps 1–3 plus CPU AVX support
(`IsProcessorFeaturePresent`, the installer's detection) and whether Windows
10 is on 22H2 (build 19045). It fails a non-client edition (Server), non-x64,
non-Intel/AMD, a build outside Windows 10 10240–19045 or Windows 11 22000+, or
a CPU known to lack AVX. It warns (status `warn`, not a failure) for Windows
10 below 22H2 and for AVX support it could not read. Step 4 stays manual.

Expected: Windows 10 or Windows 11 client edition (owner decision
2026-11-24; not Server), x64, Intel/AMD (not ARM), AVX present; CPU on the
supported list. Windows 10 below 22H2 is recorded as a warning.

Evidence: command output `____`, CPU list entry/link `____`, servicing status
`____`. Result (PASS/FAIL): `____`

### A2. Component qualification

Steps:

1. Confirm the archives match [../components.json](../components.json)
   (version, URL, SHA-256); `run.mjs` and `bundle.mjs` refuse a mismatch; also
   record `Get-FileHash -Algorithm SHA256` per archive.
2. Preserve upstream signature/provenance and license files for Node and
   MongoDB (`release\notices\`).
3. Confirm MongoDB 7.0 lists Windows 11 x86_64 as supported for this build.
   It does not list Windows 10: running there is an accepted risk (owner
   decision 2026-11-24, #493), so only record it.

Expected: hashes match; licenses retained; upstream support covers Windows 11.

Evidence: pinned SHA-256 `____`, observed SHA-256 `____`, license files
`____`, upstream support link and date `____`. Result (PASS/FAIL): `____`

### A3. Compiled-runtime proof

Steps: follow [../proof/README.md](../proof/README.md) ("Prepare on the
Windows build machine", then "Run on the actual target"); run `run.mjs` with
`--api`, `--node-archive`, `--mongo-archive`, `--output` (new file) and
`--commit`.

Expected: exit 0 and a new evidence JSON covering native argon2 (A4),
authenticated transactions (A5), anonymous refusal and HTTP login/profile
through the compiled API.

Evidence: exit code `____`, console output `____`; on success the evidence
JSON path and SHA-256 `____`; on failure the fixed failure message `____`
(use a new output path for any retry). Result (PASS/FAIL): `____`

### A4. Native password verification

Steps: in the A3 evidence read `assertions.defaultArgon2CorrectAndWrongPassword`
and `observations.passwordProofMs`.

Expected: `true`; timing recorded.

Evidence: value `____`, `passwordProofMs` `____`. Result (PASS/FAIL): `____`

### A5. Authenticated MongoDB transactions

Steps: in the A3 evidence read `assertions.authenticatedPrimary`,
`unauthorizedReadRefused`, `transactionCommit`, `transactionRollback`.

Expected: all four `true`.

Evidence: values `____`. Result (PASS/FAIL): `____`

### A6. Hardware measurements (4 GB RAM target)

The 4 GB figure is a target to qualify, not a proven minimum.

Steps:

1. Record PC/VM identity (section 0; a VM needs 4 GB and 2+ vCPUs, and the
   expected low-end PC must also be covered).
2. Before A3: `Get-Counter '\Memory\Available MBytes','\Processor(_Total)\% Processor Time'`.
3. During A3: `Get-Counter ... -SampleInterval 2 -Continuous > a6-samples.txt`
   (stop after A3); record the peak and the A3 `observations`
   (`hostRamBytes`, `freeRamBytesAtEnd`, `cpuCount`).
4. Record MongoDB's WiredTiger cache (unset in `mongod.cfg`, so MongoDB's
   default of 50% of RAM − 1 GB applies) and decide an explicit cap with B14
   (#360/#357 qualification item).

Expected: A3 completes without paging stalls; these figures alone do not
qualify 4 GB.

Evidence: idle MB `____`, lowest MB `____`, CPU peak `____`, samples
`____`, observations `____`, cache decision `____`, limitations `____`.
Result (PASS/FAIL): `____`

## Part B: #366 package scenarios

Each needs the installed package version `____` and Chrome version `____`.
Use test records only.

### B1. Clean install

Steps: on a fresh Windows 10 or Windows 11 x64 without developer tools, follow
[../operations/INSTALL.md](../operations/INSTALL.md) exactly with the
network unplugged: `Install.ps1 -ManifestSha256 <hash> -Mode install
-AdminUsername <name>`. Open the "Grocery POS" shortcut, log in with the
handover password, change it when asked. Run the harness.

Expected: exit 0; three services running (four with `-LanIp`); the shortcut
opens Chrome at the app; login forces the password change; harness `services`, `shortcuts`,
`tasks` pass.

Evidence: installer console `____`, screenshots `____`, harness file
`____`, install duration (min) `____`. Result (PASS/FAIL): `____`

### B2. Reboot

Steps: restart Windows; do not log in for 3 minutes; from the lock screen
check nothing (or from another admin session: `Get-Service GroceryPOS-*`);
then log in to Windows, open the shortcut; harness again.

Expected: services Running before Windows logon; data intact; the app is
still logged in (no new login: a session lasts a fixed 7 days from login and
survives a service or PC restart by design, #21).

Evidence: service start times (`Get-WinEvent -LogName System
-FilterXPath "*[System[EventID=7036]]"`) `____`, harness `____`.
Result (PASS/FAIL): `____`

### B3. Internet off, local API reachable

Steps: unplug the network / disable Wi-Fi; confirm `Test-NetConnection
8.8.8.8` fails; in Chrome open/close a shift, product lookup and search,
checkout of an expiry-tracked item, a discount with ADMIN PIN approval, a
void with manager approval, inventory and stock history, a sales report and
store settings, each under the role that is allowed.

Expected: everything works under existing role rules; no "offline" banner
while the local API answers (#359).

Evidence: screenshots per step `____`, role used per step `____`.
Result (PASS/FAIL): `____`

### B4. Real API outage and recovery

Steps: with a shift open and "Offline cash ready" shown, `Stop-Service
GroceryPOS-API -Force` (elevated; also stops the proxies that depend on it);
record a cash sale offline (permitted path only); try a discount and GCash
(expect refusal); `Start-Service GroceryPOS-API, GroceryPOS-Proxy` (plus
`GroceryPOS-ProxyLan` with a LAN IP); watch the queue upload. Then a lost response: start a
checkout and stop the API right after pressing Charge (or block the
response), restart, let the register retry.

Expected: refusals as designed; queued receipt syncs exactly once; the
retried checkout yields one sale (same idempotency key), no duplicate; no
new login after the API restarts (sessions survive restarts, #21).

Evidence: screenshots `____`, Sales list before/after `____`.
Result (PASS/FAIL): `____`

### B5. Authenticated transactions on the installed DB

Steps: `mongodb\bin\mongod.exe` has no shell in the bundle; use the A3 proof
or, with `node.exe`, connect anonymously to `127.0.0.1:27018` and attempt a
read (expect refusal); make a sale that fails mid-way (e.g. stock conflict
from a second tab) and check no partial stock/sale.

Expected: anonymous access refused; no partial writes.

Evidence: output `____`. Result (PASS/FAIL): `____`

### B6. LAN refusal

Only Caddy's HTTPS on the configured LAN IP is reachable from the LAN, and
only from a joined terminal on the same subnet over a Private network
(#393–#396). Install or repair with `-LanIp <IP>` and join a terminal (D2)
first.

Steps: harness `listeners` (local). From the joined terminal:
`Test-NetConnection <IP> -Port 1443`, `13000`, `27018`; Chrome at
`https://<IP>:1443/`; `https://<IP>:1443/v1/health`, `/v1/health/live` and
`/v1/health/ready` (Chrome and `Invoke-WebRequest`). From a device on another
subnet (a second router or VLAN): `Test-NetConnection <IP> -Port 1443`. Then
switch the main PC's network profile to Public and repeat 1443 from the
terminal; switch it back to Private.

Expected: harness pass (loopback listeners plus `<IP>:1443`, only while
`GroceryPOS-ProxyLan` runs). From the terminal, 1443 connects and Chrome
shows the app with no certificate warning; 13000 and 27018 are refused or
time out; every `/v1/health*` URL on `https://<IP>:1443` is refused (404),
never a health answer. 1443 is refused or times out from the other subnet,
and from the terminal while the profile is Public.

Evidence: harness `____`, terminal output `____`, other-subnet output
`____`, Public-profile output `____`. Result (PASS/FAIL): `____`

### B7. Replacement-PC restore

Steps: on PC 1 make test sales, a backup and a USB export ("Back up to USB
drive"); on a second clean PC follow
[../operations/REPLACEMENT-PC.md](../operations/REPLACEMENT-PC.md) exactly
(`Install.ps1 -Mode restore-verify`, then `-Mode restore -From <full path>
-Confirm <id>`); record the restore duration. Before the real restore, on a
**copy** of the bundle, change one byte of
`release\mongodb\bin\mongorestore.exe`, and separately add an extra file
under `release\api\`; run `-Mode restore` from each copy. Also try
`-Mode restore` without `-Confirm` and with a relative `-From`. Hostile
folders, one at a time, each removed by an administrator afterwards. They
delete what is in `C:\ProgramData\Valorthon`, so only on a test PC with
nothing worth keeping there. Before each of (a), (b) and (d), as an
administrator, create `C:\ProgramData\Valorthon` if it does not exist and give
it back the rights older releases left (`icacls C:\ProgramData\Valorthon
/reset`): `restore-verify` and an earlier attempt secure it, and a standard
user can then create nothing in it. Before (c), delete
`C:\ProgramData\Valorthon` itself.
(a) as a **standard user**, create an empty
`C:\ProgramData\Valorthon\GroceryPOS`; (b) as an administrator, create it
and grant `Everyone` full control (`icacls <path> /grant *S-1-1-0:(OI)(CI)F`);
(c) as a standard user, create `C:\ProgramData\Valorthon` itself; (d) as an administrator, make
`C:\ProgramData\Valorthon\GroceryPOS` a junction to another folder
(`mklink /J`). Repeat (a), (c) and (d) with `-Mode install` instead of
`-Mode restore`, and (a) once more with `GroceryPOS-Handover` as the folder.
Then, for a PC that had Grocery POS before: as an
administrator, delete everything in `C:\ProgramData\Valorthon` but keep the
folder, and give it back the rights older releases left
(`icacls C:\ProgramData\Valorthon /reset`); do the real `restore-verify` and
restore on it. After the real restore, `icacls` on the data root and
`secrets\` shows owner Administrators, no inherited entries, SYSTEM and
Administrators only (plus the service grants after install).
`-Mode restore-verify` on the fresh PC must leave no
`C:\ProgramData\Valorthon\GroceryPOS` and no `…-Verify` folder behind;
kill one `-Mode restore-verify` during its test restore (Task Manager, end
`node.exe`) and run it again: it refuses and keeps the folder untouched.
Restart the PC, then as an administrator delete only
`C:\ProgramData\Valorthon\GroceryPOS-Verify` and retry: verification
succeeds. Also launch a second check while the first is still running: it
refuses, never stops the first check's database or removes its files.

Expected: the tampered and extra-file copies are refused (exit 3, "does not
match the bundle manifest" / "unlisted file") with nothing changed; missing
`-Confirm` and a relative `-From` are refused; hostile folders are refused
before any secret is copied: (a) "already exists and is owned by S-1-5-21-…",
(b) "is not admin-only (grants S-1-1-0)", (c) "C:\ProgramData\Valorthon is
already exists and is owned by …", (d) "is a link or junction"; `-Mode install` refuses each with
"Grocery POS cannot be installed here", the same reason and "Delete nothing;
ask your vendor", and creates no `releases` folder under Program Files; the
real
restore is not refused over the folder left behind, and
`icacls C:\ProgramData\Valorthon` then shows only SYSTEM and Administrators
`(F)` and Users `(RX)`, none with `(I)`; the real restore needs
`-Confirm`; data and logins restored; everyone must log in again; harness
`backup-status` passes after the first new backup.

Evidence: refusal outputs `____`, restore output `____`, duration (min)
`____`, screenshots `____`. Result (PASS/FAIL): `____`

### B8. Populated and interrupted upgrade

Steps: install release N, populate (products, sales, shifts closed, backup
verified); build N+1; follow [../operations/MAINTENANCE.md](../operations/MAINTENANCE.md)
"Upgrade" and time it. Repeat on a second populated copy, cutting power
during `migrate` (or `Stop-Process` the node upgrade process), then follow
RECOVERY.md "After an interrupted or failed upgrade". Harness after each.
Record who owns the folders after the real install of release N, before
anything else, and again after the upgrade (and after a `-Mode repair`), as an
administrator:

```powershell
$v = 'C:\ProgramData\Valorthon'
@($v) + (Get-ChildItem -LiteralPath $v -Force).FullName | ForEach-Object { "$_  $((Get-Acl -LiteralPath $_).Owner)" }
icacls $v
```

Expected: data kept; journal `complete`; harness `upgrade-window` pass (≤ 30
min); the interrupted run resumes or rolls back as documented. If the upgrade
prints "Rejoin every terminal" (it replaced the local certificate), every
terminal needs a new package (D2). Every owner is `BUILTIN\Administrators` or
`NT AUTHORITY\SYSTEM`, both times: a restore and a new install refuse any
other owner, so another one is a failure to report, not to fix by hand. After
the upgrade or repair, `icacls` lists only SYSTEM and Administrators `(F)` and
Users `(RX)`, none with `(I)`.

Owners after the install of N: `____`; after the upgrade: `____`; after the
repair: `____`.

Evidence: `-Mode upgrade-status` output `____`, harness `____`, total
minutes `____`. Result (PASS/FAIL): `____`

### B9. Stale browser assets

Steps: leave a Grocery POS tab open across an upgrade (contrary to the
procedure, on purpose); after the upgrade act in that tab.

Expected: if the two releases have a different `WIRE_VERSION` (contracts
`release.ts`), the "Grocery POS was updated" / "Reload to continue." dialog
with only Reload. If it is the same, no dialog: the tab keeps working. Either
way a reload loads the new version and the old service worker is replaced
(`chrome://serviceworker-internals`).

`WIRE_VERSION` old / new: `____` / `____`.

Evidence: screenshots `____`. Result (PASS/FAIL): `____`

### B10. Pending receipt preservation

Steps, part 1 (lifecycle):

1. Queue offline cash receipts (B4 method) and keep them pending. Attempt
   an upgrade: it must refuse the open shift/active offline lease before
   changing the release, and the pending count and receipt numbers stay.
2. Restore the API, upload the receipts, release offline mode and close all
   shifts. Upgrade normally; verify each original receipt exists exactly
   once, with no receipt left pending.
3. Separately queue new offline receipts. In Chrome DevTools enable
   request blocking for `*/v1/*`, then repair and uninstall/reinstall the
   same release (B12), retaining Chrome's profile and site data. Keep the
   blocking rule enabled while services restart, so a successful upload
   cannot clear the queue before inspection. After each operation, inspect
   the pending receipt numbers in IndexedDB/outbox. Remove the blocking rule
   and verify each receipt uploads exactly once.

Steps, part 2 (restore with queued receipts, #363/#37): on a test register
with an open shift and "Offline cash ready":

1. Make a backup (`backup.mjs create --kind manual`, or "Back up to USB
   drive"), note its id.
2. Stop the API (`Stop-Service GroceryPOS-ProxyLan -ErrorAction
SilentlyContinue; Stop-Service GroceryPOS-Proxy, GroceryPOS-API`) and record
   two offline cash sales: R1 and R2. Note their receipt numbers and the
   register's pending count (2).
3. Start the API and proxies (`Start-Service GroceryPOS-API,
GroceryPOS-Proxy`, plus `GroceryPOS-ProxyLan` with a LAN IP) and let only
   R1 upload (stop them again right after R1 shows as synced, in the step 2
   order or with `Stop-Service GroceryPOS-API -Force`; pending count 1). R1 is now a server sale made after
   the backup.
4. With the services stopped, restore the backup with
   `Install.ps1 -Mode restore -From <full path> -Confirm <id>`: it must
   refuse open shifts, active offline leases and newer sales; re-run with
   `-AcceptOpenShifts -AcceptPendingOffline -AcceptNewerSales`.
5. Start the services; in Chrome on the same register log in again (all
   sessions ended): R2 stays under "Pending offline cash sales" with "Ask an
   admin to log in on this terminal and reconcile this entry.", never uploaded
   automatically and never deleted.
6. As an ADMIN on that register, reconcile R2 with a reason. Then reload
   and check the queue is empty.
7. Sales list: R2 appears exactly once; R1 is gone with the restore (it was
   recorded after the backup) unless its receipt was still queued, in which
   case it is reconciled like R2, also exactly once. Count the drawer and
   record any cash sale that no longer exists anywhere by hand
   (backup README "Browser data").

Expected: part 1: upgrade refusal preserves the queue; after synchronization
and shift close the upgrade succeeds. Repair/reinstall keep Chrome receipts,
which upload exactly once. Part 2:
each `-Accept…` refusal shown; R2 survives the restore in Chrome, needs
ADMIN reconciliation with a reason, appears once; no duplicate receipt; the
restore audit entry `SYSTEM.DATABASE_RESTORED` lists the accepted overrides
(Audit Log).

Evidence: queue counts per step `____`, refusal outputs `____`, Sales list
before/after `____`, Audit Log screenshot `____`.
Result (PASS/FAIL): `____`

### B11. Crash recovery

Steps: End task on `mongod.exe`, then on the API's `node.exe`, then on
`caddy.exe` (Task Manager), watching each recover; then cut power once
mid-session.

Expected: SCM recovery restarts each (10 s / 30 s / 60 s); committed data
intact; no partial sale; no new login (sessions survive restarts, #21);
RECOVERY.md "Interrupted shutdown" holds.

Evidence: restart times `____`, harness `____`. Result (PASS/FAIL): `____`

### B12. Repair, uninstall, reinstall

Steps: `-Mode repair`; log in. `-Mode uninstall`; check the data root is
kept. `-Mode install` again (reinstall); log in with the owner's changed
password. Harness after the repair and the reinstall (it runs with the
installed release, so not after the uninstall).

Expected: database, backups, secrets and settings retained; no second admin;
login works after the repair and the reinstall. After the uninstall
`%ProgramFiles%\Valorthon\GroceryPOS` is gone (#622).

Evidence: outputs `____`, harness files `____`. Result (PASS/FAIL): `____`

### B13. Local HTTPS origin

Steps: Chrome at `https://localhost:1443`; harness `trusted-origin`.

Expected: no certificate warning; harness pass (Windows trust store).

Evidence: screenshot of the padlock/certificate viewer `____`, harness
`____`. Result (PASS/FAIL): `____`

### B14. Workload on target hardware

Steps: on the 4 GB PC with Chrome open: cold start to login (s), a
200-line checkout (s), a 30-day sales report (s), a stock count approval
(s); sample counters as in A6.

Expected: acceptable timings, no paging stalls; record peak memory.

Evidence: timings `____`, samples `____`. Result (PASS/FAIL): `____`

### B15. Documentation deliverable

Steps: perform INSTALL, MAINTENANCE (daily startup/shutdown, upgrade),
REPLACEMENT-PC, LAN-TERMINALS, HANDOVER and RECOVERY as written, noting every
deviation.

Expected: each procedure works as written; deviations fixed in the docs
before release.

Evidence: deviations list `____`. Result (PASS/FAIL): `____`

### B16. Installer ACLs

Steps: harness `acl-handover` and `acl-data` (it saves `icacls` for the data
root, `secrets\` and each secret file, `database\`, `tls\`, `logs\`,
`backups\` and the handover folder); as a standard user try `type
%ProgramData%\Valorthon\GroceryPOS\secrets\api.env` and the handover file.

Expected: the runtime README "Permissions" table only; handover: no
inherited entries, only SYSTEM and Administrators; the standard user is
denied.

Evidence: harness `____`, denial output `____`. Result (PASS/FAIL): `____`

### B17. Back up to USB drive

Steps: as the owner, "Back up to USB drive": with one USB stick, with two
(the list must show two entries: PowerShell 5.1 array nit, #362), with none,
with a full stick; accept and decline the UAC prompt; with a standard daily
account note that an administrator password is needed.

Expected: elevation asked; a fresh verified backup, labelled `manual`,
exported ("Done. The backup was checked and copied to …"). None: "No USB
drive was found."; full: "A backup was made on this computer, but it could
not be copied to …"; UAC declined: "The backup needs administrator
permission. It was not started." There is no "Back up now" button
in the app by design (its service account can't read `secrets\` or run
mongodump).

Evidence: screenshots `____`, export folder listing `____`.
Result (PASS/FAIL): `____`

### B18. Customer display on a second screen, with the GCash QR

Set-up: a real second screen, Windows set to **Extend these displays**, and a
scanner. As ADMIN, upload the store's GCash QR in Admin > Store settings >
**GCash QR** (it may ask for your password). Follow
[../operations/HANDOVER.md](../operations/HANDOVER.md) "A second screen for
the customer".

Steps:

1. With a shift open, press the screen button beside "Shift Active" ("Open
   customer display") and allow Chrome's question. Press it again.
2. Click once on the register, then scan. Sell for cash, with a weighed item
   and a discount.
3. Pay by GCash: scan the QR on the customer screen with a real phone. Cancel
   the payment. Then complete a GCash sale.
4. Press the button again, forget the click on the register and scan: note
   what happens.
5. Close the display and open it again.

Expected: 1: the display opens on the other screen ("Customer display opened
on the other screen. Press the button again to make it full screen."), then
goes full screen. 2: items, discount, total and change follow the sale, and
it stays full screen; "Welcome!" between sales. 3: the phone opens the
store's own GCash account; after the cancel the QR goes away; from Confirm on
it is not shown. 4: a note only, neither PASS nor FAIL (on Linux full screen
ended and that scan could be lost). The display never shows costs, stock,
names of people or a reference number.

Evidence: photos `____`, step 4 note `____`. Result (PASS/FAIL): `____`

## Part C: Windows-only items left by #358–#365, and the run lock

### C1. Browser auth flows at the installed origin (#358)

Steps: in Chrome at `https://localhost:1443`: login, wait for an access
token refresh (or force one), logout, own password change, a step-up
(create a user), a manager PIN approval (discount).

Expected: each works; cookies are host-only, Secure, `SameSite=Lax`
(DevTools > Application > Cookies).

Server role check (#427): log in as a SELLER-only user, open DevTools >
Console and run (the header is the installed release's `WIRE_VERSION`, in
contracts `release.ts`; without it, or with another value, every API call is
409 `CLIENT_OUTDATED` before any role check):

```js
for (const p of [
    '/v1/users',
    '/v1/audit',
    '/v1/suppliers',
    '/v1/reports/options',
])
    console.log(
        p,
        (await fetch(p, { headers: { 'x-wire-version': '2' } })).status,
    );
console.log('no header', (await fetch('/v1/users')).status);
```

Expected: 403 for each path, 409 for "no header"; never a 2xx. (The DB
suite's `seller-refused.db-spec.ts` covers every non-SELLER route.)

Evidence: screenshots `____`. Result (PASS/FAIL): `____`

### C2. Service registration, accounts, env and TLS state (#360, #362)

Steps: harness `services` and `acl-data`; `sc.exe qc GroceryPOS-API` (and the
others; plain `sc` is `Set-Content` in PowerShell); check `node --env-file` started the API with Windows paths
(`logs\api\`), Caddy's state under `tls\` (no `autosave.json`: its saved
config is off);
`Stop-Service GroceryPOS-MongoDB` and confirm a clean shutdown line in
`logs\mongod.log`; power off once during provisioning of a fresh install
and re-run `-Mode install`. Any harness parse or output mismatch is recorded
here.

Expected: `NT SERVICE\GroceryPOS-*` accounts, automatic start, dependency
order MongoDB → API → Proxy, recovery actions set; interrupted provisioning
resumes without regenerating secrets.

Evidence: outputs `____`. Result (PASS/FAIL): `____`

### C3. Listener binds (#358, #360, #396)

Steps: harness `listeners`; `Get-NetTCPConnection -State Listen -LocalPort
1443,13000,27018`; with a LAN IP set, `Get-Service GroceryPOS-ProxyLan`,
then stop that service and run the harness again, then start it.

Expected: 127.0.0.1:27018, 127.0.0.1:13000, 127.0.0.1:1443 and [::1]:1443,
plus `<LAN IP>:1443` only when a LAN IP is configured and only while
`GroceryPOS-ProxyLan` is not stopped (as diagnostics' `ports` check). Any
other address, a LAN listener on 13000/27018, or one on the LAN IP while the
service is stopped fails. Unlike diagnostics, the harness fails closed when it
cannot read the LAN service state.

Evidence: harness (running, stopped) `____`. Result (PASS/FAIL): `____`

### C4. Tasks, Windows backup tools and media checks (#362, #363)

Steps: harness `tasks` and `backup-status`; run `\GroceryPOS\Daily backup`
now (`schtasks /Run`) and check it writes a verified backup as SYSTEM,
labelled `scheduled` (only "Back up to USB drive" makes `manual` ones); time
backup and restore on the 4 GB PC; the Monday export reminder appears;
`backup.mjs export` to a USB stick, a USB hard disk, an SD card (accepted)
and a second internal disk, a folder mount and a `subst` drive onto C:
(refused); rename/lock behaviour on NTFS during a backup.

Expected: as backup README; refusals name the reason.

Evidence: outputs `____`, durations `____`. Result (PASS/FAIL): `____`

### C5. Failure exercises (#365)

Steps: one at a time, then run "Check Grocery POS" and follow its section of
RECOVERY.md: stop the API; stop MongoDB; fill the disk below the warning
level (a large dummy file on a test PC); make a backup fail (stop MongoDB
during it); let log rotation run (`schtasks /Run /TN "\GroceryPOS\Nightly
log rotation"`).

Expected: each named correctly by the check; the recovery steps work; logs
bounded.

Evidence: check outputs `____`. Result (PASS/FAIL): `____`

### C6. Owner tools: Check, help, standard user (#365)

Steps: "Check Grocery POS": accept elevation (full check), decline it
(partial check that says what it could not see); "Open help"; "Save support
file…" to a USB stick; "Grocery POS help" (Start menu), also with the services
stopped; repeat as a standard user.

Expected: as diagnostics README. "Open help" opens the recovery guide
(`help\RECOVERY.html`, #619). In the partial check **Database** is `??`
("could not be read"), not FAIL, while the database runs (#646). **Grocery
POS help** opens the contents page (`help\index.html`) in Chrome and links
between guides work; no **Grocery POS owner guide** entry remains after an
upgrade (#614). The support file holds no sales data, passwords or names; a
brief console flash is a known gap.

Evidence: screenshots, support file `____`. Result (PASS/FAIL): `____`

### C7. Upgrade modes and the 30-minute window (#364)

Steps: during B8 also run `-Mode upgrade-status` and, on a copy that needs
recovery, `-Mode upgrade-rollback -RestoreBackup <id>`; check `sc.exe qc` shows
API/Proxy `DEMAND_START` while stopped and `AUTO_START` after; time from
"all shifts closed" to "app usable" against 30 min on a realistic
(populated) database.

Expected: modes parse and run; harness `upgrade-window` pass.

Evidence: outputs, minutes `____`. Result (PASS/FAIL): `____`

### C8. Preflight refusals and stop timing (#362)

Steps: run `-Mode install` on (or simulate on test PCs) Windows Server, an
ARM PC, a PC whose processor lacks AVX, a PC with port 1443 taken, and a
nearly full disk: each refused with nothing changed. Windows 10 and 11 are
both supported; a Windows 10 below 22H2 installs with a warning. Measure how
long `Stop-Service GroceryPOS-MongoDB` takes
with an active database (mongod's 60 s stop wait cannot be set through `sc`).

Expected: exit 3 and fixed messages ("Windows Server is not supported; use
Windows 10 or Windows 11.", "An Intel/AMD x64 PC is required; found …",
"This PC's processor is too old for Grocery POS (it lacks AVX, which the
database needs).", "Port 1443 is in use by another program; free it (it is
never moved).", "Not enough free disk space for …"); stop time recorded.

Evidence: outputs `____`, stop seconds `____`. Result (PASS/FAIL): `____`

### C9. Run lock: two installers or backups at once (#679, #622)

Steps:

1. Start a second `-Mode repair` in another window while one runs.
2. Start "Back up to USB drive" twice, and press **Back up** in both.
3. End the backup's `node.exe` in Task Manager during a backup, then back up
   again.
4. Repair and upgrade normally.
5. End the installer's `node.exe` during a repair, repair again, then
   uninstall.

Expected: 1: the second is refused with "another Grocery POS installer is
running. Wait for it to finish, then try again."; the first finishes. 2: the
second is refused with "Another backup, export or restore is running."; the
first backup is verified and copied. 3: the second run takes over and
succeeds. 4: no lock error. 5: the repair succeeds, and after the uninstall
`%ProgramFiles%\Valorthon\GroceryPOS` is gone.

Evidence: outputs `____`, screenshots `____`. Result (PASS/FAIL): `____`

### C10. Renew local certificate (#607, #605)

Steps (start with **Local certificate authority** OK in "Check Grocery POS"):

1. Open a shift on a LAN terminal (without one, on the main PC) and wait for
   "Offline cash ready". Main PC: Start menu > "Renew local certificate",
   answer Yes.
2. With every shift closed and every terminal synchronized, run it again and
   answer No.
3. Run it again and answer Yes. Compare the certificate in certlm.msc (Trusted
   Root) before and after, and open "Grocery POS" on the main PC.
4. With LAN terminals, make a new terminal package and rejoin every one
   ([LAN-TERMINALS.md](../operations/LAN-TERMINALS.md) section 4).
5. Decline the administrator prompt once.

Expected: 1: the question comes first; after Yes, "The local certificate was
not renewed." with a reason naming the open shift and the terminal with the
offline lease; the certificate is unchanged and the app keeps working. 2: the
question names the expiry date and that every terminal must rejoin; No changes nothing.
3: next steps are shown, only our old root is gone, Chrome opens the app
without a warning and the check says OK. 4: each terminal opens the app without
a warning. 5: "Renewing the local certificate
needs administrator permission. Nothing was changed." The warning within 90
days of expiry can't be shown on a new installation: it is covered by the
diagnostics tests only.

Evidence: thumbprints before/after `____`, screenshots `____`. Result
(PASS/FAIL): `____`

## Part D: LAN terminals on two-PC hardware (#401)

A vendor-owned main PC installed with `-LanIp <IP>` and at least one Windows
10 or 11 terminal with Chrome on the same isolated shop LAN, both with test
data only. The
Android Chrome rows come with #400 and are added here when it lands.

### D1. LAN site service, firewall and shared root

Steps: `Get-Service GroceryPOS-Proxy, GroceryPOS-ProxyLan`; `sc.exe qc
GroceryPOS-ProxyLan` (dependency on `GroceryPOS-Proxy`); `Stop-Service
GroceryPOS-Proxy -Force` and check both stop, then start both. Pull the
main PC's cable (the LAN address goes away): only `GroceryPOS-ProxyLan`
fails and SCM keeps retrying it, `https://localhost:1443` keeps working;
plug it back in and the service recovers by itself. `netsh advfirewall
firewall show rule name=GroceryPOS-LAN-HTTPS verbose`. Compare the issuer of
the leaf served on `https://localhost:1443` and on `https://<IP>:1443`.

Expected: the rule is TCP 1443, `program=<release>\caddy\caddy.exe`,
`localip=<IP>`, `remoteip=localsubnet`, `profile=private`, no service filter,
and a terminal on the subnet reaches `https://<IP>:1443` with only that rule;
nothing reaches loopback-bound ports from the LAN. `import app.caddy`
resolves in the release's `caddy\` folder and the client is served from
`{$GPOS_CLIENT_ROOT}` (a backslash path). Both Caddy processes share
`tls\data`: one root issues both leaves. "Check Grocery POS" shows **LAN
terminals** OK while `GroceryPOS-ProxyLan` runs; while it is stopped, WARN
there and on **Services** ("3 of 4 …", #529).

Evidence: outputs `____`, screenshots `____`. Result (PASS/FAIL): `____`

### D2. Join, rejoin and leave a Windows terminal

Joining is one step (#636): `join` also rejoins and replaces an old root, and
`-Mode rejoin` is only another name for it. Follow
[../operations/LAN-TERMINALS.md](../operations/LAN-TERMINALS.md) sections 3
to 5.

Steps:

1. Main PC: Start menu > "Make terminal package", once with no LAN IP set,
   then with one: elevation prompt, folder picker, a USB drive.
2. Terminal: copy the folder to `C:\GroceryPOS-terminal` and double-click
   "Join Grocery POS.cmd". Decline the administrator prompt once, then
   accept it. Compare the thumbprint. Check certlm.msc,
   `%ProgramData%\Valorthon\GroceryPOS-Terminal\terminal.json`,
   `w32tm /query /configuration` and the shortcuts.
3. Double-click "Rejoin Grocery POS" with nothing changed; then with the
   main PC off; then with the terminal's clock two days ahead (set it back
   afterwards).
4. Turn off the main PC and the terminal's network and open "Grocery POS
   help"; follow a link to another guide.
5. Main PC: "Renew local certificate" (answer No once, then Yes). Terminal:
   "Rejoin Grocery POS" with the old package still in the folder. Then make
   a new package, copy it over the folder and rejoin again, with the help
   window open.
6. In copies of the package edit `root.crt`, an `.ico` and a file in `help\`,
   one at a time, and join with each.
7. Join with a package from another main PC (or in D7).
8. In an administrator PowerShell: `JoinTerminal.ps1 -Mode rejoin`, then
   `-Mode leave`. In a normal PowerShell: `-Mode join`.

Expected:

1. Without a LAN IP: "No terminal package was made." and "LAN terminals are
   off on this PC. Set a LAN IP first (Install.ps1 -Mode repair -LanIp
   <IP>)." With one: the message names the folder and the thumbprint. The
   package is `GroceryPOS-terminal-<IP>\` with `root.crt` (no key),
   `terminal.json`, `JoinTerminal.ps1`, `Join Grocery POS.cmd`,
   `README.txt`, three `.ico` files and `help\`.
2. The first line is "Using the terminal package in <folder>, made <time>".
   Declined: "Administrator rights are needed (the prompt was declined).
   Nothing was changed." Accepted: "Done. This terminal trusts the main PC
   and opens Grocery POS at https://<IP>:1443/". The root is in the machine
   Root store under the recorded thumbprint, which both PCs showed. w32time
   is Automatic with NtpServer `<IP>,0x8` and resyncs once the main PC serves
   time (D10). "Grocery POS", "Grocery POS help" and "Rejoin Grocery POS" are
   on the Public Desktop and in the common Start menu. "Grocery POS" opens
   the app with no warning and the service worker registers ("Offline cash
   ready" can show).
3. "Already joined to https://<IP>:1443; nothing changed." Main PC off: "The
   main PC did not answer at …". Wrong clock: "The main PC's certificate
   could not be verified. This PC's date and time: …". The last two say
   "Nothing was changed."
4. The help opens in Chrome from this PC's disk and its links work.
5. No changes nothing. After Yes, the old package is refused: "This package
   is out of date: the main PC's certificate was renewed. Copy the new
   terminal package over <folder> and run Rejoin Grocery POS again. Nothing
   was changed." The new one rejoins; only the old root is removed (by
   thumbprint), other roots stay. The help is replaced, or the script stops
   with "Close the help window, then run this again."
6. Each is refused with "… does not match this package (SHA-256 differs)."
   and nothing changes.
7. It is not refused: the terminal now trusts the other main PC, and the
   first one's root is gone.
8. `rejoin` does the same as `join`. `leave` removes our root, all three
   shortcuts and the help copy, keeps the time setting, and Chrome then
   refuses the site. The normal window: "Run this from an administrator
   PowerShell window."

Evidence: outputs `____`, screenshots `____`. Result (PASS/FAIL): `____`

### D3. Concurrent sales on two terminals

Steps: two cashiers, each with an open shift, one on the main PC
(`https://localhost:1443`) and one on the terminal (`https://<IP>:1443`).
Sell the same product on both at the same moment, including its last units;
repeat a few times; then close both shifts. Check the Audit Log's client IP
for each terminal and a wrong-password lockout on one terminal.

Expected: both sales complete or one is refused for stock, never
oversold; each shift's Z-read has only its own sales; the audit shows the
terminal's own LAN address (main PC as 127.0.0.1); a lockout on one
terminal does not lock the other (#395).

Evidence: screenshots, audit rows `____`. Result (PASS/FAIL): `____`

### D4. Cable pull mid-shift, offline cash and sync

Steps: on the terminal, wait for "Offline cash ready", then pull its cable
during an open shift. Take cash sales (and try GCash, a discount, a void:
refused offline). Plug it back in and let the outbox sync; close the shift.

Expected: #359/#37 semantics: offline cash only, receipts durable before the
basket clears, synced once with no duplicates, occurrence time kept; the
shift closes only after the queue drains.

Evidence: screenshots, sale ids `____`. Result (PASS/FAIL): `____`

### D5. Upgrade with a stale terminal tab

Steps: leave a terminal tab open (with a basket and, if possible, a queued
offline receipt) while the main PC is upgraded (B8). Use the stale tab.

Expected: if the two releases have a different `WIRE_VERSION` (as in B9), the
"Grocery POS was updated" / "Reload to continue." dialog (`CLIENT_OUTDATED`)
with only Reload; if it is the same, no dialog. Either way the basket and
outbox survive a reload and the queued receipt syncs. The docs' upgrade steps (close tabs,
sync offline cash on every terminal) match what happens.

Evidence: screenshots `____`. Result (PASS/FAIL): `____`

### D6. Restore logs every terminal out

Steps: with both PCs logged in (no open shifts or leases), restore a
verified backup on the main PC as in REPLACEMENT-PC.md (end of "Steps"):
stop `GroceryPOS-ProxyLan`, `GroceryPOS-Proxy` and `GroceryPOS-API`, run
`Install.ps1 -Mode restore -From <full path> -Confirm <id>` (add
`-AcceptNewerSales` if it asks), start the services; use each tab.

Expected: every terminal and the main PC are sent to Log in; logging in
again works; the docs' restore step (log out every terminal) matches.

Evidence: screenshots `____`. Result (PASS/FAIL): `____`

### D7. Replacement PC, then rejoin

Steps:

1. B7 onto a second PC with the same LAN IP (the backup carries the Caddy
   root pair). Open "Grocery POS" on the terminal without rejoining.
2. Then a main PC with a new root: a clean install without a restore, with
   the same LAN IP. On the terminal open "Grocery POS", then double-click
   "Rejoin Grocery POS" with the old package. Make a new package on that main
   PC, copy it over the folder and rejoin.

Expected: 1: the restore prints "local CA root restored; joined LAN terminals
keep trusting this PC" and the LAN address; the terminal connects with no
warning and no rejoin. (If it prints that the root "was not name-constrained"
and was replaced, the backup is from an older release: every terminal
rejoins.) 2: Chrome shows "Your connection is not private", or the cached app
says it can't reach the main PC. The old package is refused with "This
package is out of date …". With the new one the same shortcut replaces the
old root by itself, removed by thumbprint, and the terminal works. The docs'
replacement-PC steps match.

Evidence: outputs `____`. Result (PASS/FAIL): `____`

### D8. LAN IP change

Steps: try `-Mode repair -LanIp <new IP>` with a shift open (refused), with
an active offline lease (refused), with a new IP that is not on a local
adapter as `Preferred` (refused), and with a foreign listener on the new IP
(refused); open a shift while the proxy and API are stopping (the re-check
after the stop refuses); then repair with none of these. Also, after an
uninstall, try `-Mode install -LanIp <another IP>` over the kept data root
(refused), and run a plain repair while the kept IP is missing from the
adapter. Make a new terminal package, copy it over the old folder on the
terminal and double-click "Rejoin Grocery POS".

Expected: refusals change nothing; a missing kept IP only warns on repair
(repair still runs); repair moves `LAN_ORIGIN`, the LAN service and both
firewall rules to the new IP and prints "The LAN address changed to https://<new
IP>:1443. Rejoin every terminal: …" (#621); the terminal works at the new
origin after the rejoin. Its browser storage there starts empty, so an admin
sets its label again. The docs' LAN address change steps match.

Evidence: outputs `____`. Result (PASS/FAIL): `____`

### D9. Terminal clock ±5 min and ±3 h

Steps: on the terminal, stop w32time and set the clock 5 min fast, then
5 min slow; take offline cash (D4 flow) at each and sync. Repeat at ±3 h.
Restore the clock and w32time afterwards.

Expected: at ±5 min the register warns about the clock (above 30 s) and the
offline cash syncs with corrected `soldAt`. At +3 h the page loads with no
certificate error, the register shows the clock warning, and offline cash
syncs with `soldAt` within seconds of the main PC's time (corrected, never
the terminal's). At −3 h record the served leaf's NotBefore: if the
terminal's time is before it, Chrome's NET::ERR_CERT_DATE_INVALID is
expected, no sale is lost and a queued receipt stays queued until the clock
is fixed and the page loads; otherwise expect the same as +3 h. In both
cases starting w32time and `w32tm /resync` clears it. FAIL: a lost or duplicated receipt, an
uncorrected `soldAt`, or an app refusal that does not name the clock.

Why: Caddy's `tls internal` leaves last 12 h and renew at about two-thirds
of their life, with NotBefore backdated about 1 minute, so a slow terminal
can be before a fresh leaf's NotBefore (see D10, D11).

Evidence: screenshots, sale ids `____`, leaf NotBefore `____`. Result
(PASS/FAIL): `____`

### D10. Time server (NTP) rule and `timeServer` check

Steps: on the main PC `netsh advfirewall firewall show rule
name=GroceryPOS-LAN-NTP verbose`, `w32tm /query /configuration`; on the
terminal `w32tm /resync` and `w32tm /stripchart /computer:<IP>
/samples:3`. Stop w32time on the main PC and run "Check Grocery POS"; start
it again.

Expected: the rule is UDP 123, `localip=<IP>`, `remoteip=localsubnet`,
Private; NtpServer enabled with `/reliable:yes`; the terminal resyncs from
the main PC with no internet. `timeServer` is OK while w32time runs, WARN
while it is stopped, info without a LAN IP ("Time for LAN terminals" in the
check). The rule and the time server are still there after an upgrade (its
last steps run the installer's repair).

Evidence: outputs `____`. Result (PASS/FAIL): `____`

### D11. Caddy leaf renewal: "not yet valid" watch

Steps: throughout D3–D10 (at least a full day), keep a terminal open across
Caddy's `tls internal` leaf renewals (12 h lifetime, renewed several times a
day); note each renewal time from the Caddy log.

Expected: no Chrome "certificate not yet valid" error right after a
renewal. Any such error is a FAIL: record it here and file the Caddyfile
leaf lifetime/renewal follow-up on #401 (as #398 allowed).

Evidence: renewal times `____`, errors seen `____`. Result (PASS/FAIL):
`____`

### D12. `lanNetwork` and `lanProxy` diagnostics

Steps: `diagnose.mjs check` (and "Check Grocery POS") with a LAN IP set, on
a Private network, rule enabled, valid certificate; then each in turn:
remove or change the adapter's IP (DHCP drift); switch the profile to
Public; disable, then delete, `GroceryPOS-LAN-HTTPS`; run not elevated (the
LAN settings unreadable); stop `GroceryPOS-ProxyLan`; run a repair to put the
rule back; remove the LAN IP (`repair -LanIp none`). Save a support file.

Expected: `lanNetwork` ok in the first state; warns that this PC no longer
has the IP (with the re-join steps), that the network is Public, and for
the disabled and the deleted rule; not elevated it is `unknown` ("The LAN
terminal settings could not be read"), never ok; with the service stopped it
names the service, not the certificate (#508); without a LAN IP it is info.
`lanProxy` as D1. The support file has the LAN IP redacted from
`lanNetwork` details.

Evidence: outputs `____`, support file `____`. Result (PASS/FAIL): `____`

### D13. Terminal label before a shift

Steps: on a terminal with no saved label, open Shift In; as ADMIN save the
label in Store settings > **This terminal** on that terminal, also from another tab while Shift
In is open; open and close a shift. On the main PC open a shift without a
label.

Expected: without a label Shift In shows "Ask an admin to set this
terminal's label in Store settings." and Open Register is disabled; after
saving (either tab) it is enabled and the Z-read shows the label. The main
PC opens a shift without one: Shift In says "this terminal (not set)" and
the Z-read "Not set".

Evidence: screenshots `____`. Result (PASS/FAIL): `____`

## Known limitations to record, not to fix here

- MongoDB SSPL source-offer wording needs legal clearance before customer
  distribution (#362).
- MongoDB series moves (7.0 → 8.0) are refused, not supported (#364).
- The run lock (#679): if Windows gives a crashed run's process id to another
  program, the next run is refused until that program ends. Never run the
  tools of a release from before #679 beside newer ones: they don't know the
  new lock. Record any unexpected lock refusal in C9.
- Code signing is deferred; the out-of-band manifest hash is the trust
  anchor (R1).

## Sign-off

Operator `____`, reviewer `____`, date `____`. #357–#365 are closed; what
they left for a real PC is under #366. Parts A, B and C with all PASS, the
evidence files and an independent review may close #366, and on Windows 10
Home 22H2 also #493. B6 and Part D with all PASS on the two-PC hardware may
close #401's Windows rows; its Android rows wait for #400.
