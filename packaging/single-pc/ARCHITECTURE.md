# Single-PC architecture (#357)

Status: engineering architecture selected; **Windows 10/11 proof pending**. This
document does not certify a release or close #357. The owner authorized full epic
implementation after its original planning-only creation. No customer installation,
deployment or data migration is authorized by that request.

## Product decisions

Recorded on [#357](https://github.com/Valorthon/grocery-pos/issues/357), with later
owner comments taking precedence:

- First release: Windows 10 (builds 10240–19045) or Windows 11 (22000+) client
  editions on Intel/AMD x64, Google Chrome (owner decision 2026-11-24; most
  stores will run Windows 10 Home). Windows 10 below 22H2 (19045) only warns.
  ARM and Windows Server are outside first-release support. The expected 4 GB DDR3
  computer is a qualification target; support depends on measurement on eligible hardware.
- Vendor installs and manually updates during the agreed maintenance period.
  Afterwards the owner has documented daily operation and guided replacement
  reinstall/restore. No guaranteed recovery time or supplied spare PC.
- Daily automatic local backups, 30-day retention; external-drive exports without
  a password and weekly reminders. The store owner holds credentials and keys.
- Updates require closed shifts and synchronized pending receipts. The agreed
  maintenance window is 30 minutes; populated-machine testing must verify it.
- Initial account is ADMIN only with a unique temporary password per store and
  mandatory first-login change. No shared default, demo seed, implicit SELLER
  role or bypass of later step-up/PIN rules. #361 implements this flow.
- No desktop wrapper, Docker Desktop, activation, automatic application updates,
  machine locking, printing or synchronization is included. LAN access was
  excluded here; the owner reversed that on 2026-11-20 for terminals on the
  shop LAN only (see [LAN terminals](#lan-terminals-402)).

## Runtime decision

Use native background services: authenticated MongoDB 7 single-node replica set,
compiled Node API/contracts, Caddy serving the compiled Vue client and proxying
API paths. Use stable WinSW NET461 for the Node service; Caddy and MongoDB use
their documented native service interfaces. The installer must preflight the
required installed .NET Framework and fail clearly if unavailable. Daily browser
operation is non-admin. No developer tooling or store-time dependency downloads.

Native services avoid a guest OS/container runtime on the 4 GB test target.
Docker Desktop's published Windows prerequisite is 8 GB RAM plus virtualization;
it cannot meet this proposed minimum. Native services still require resource
measurement and service lifecycle testing. A desktop wrapper would add another
browser distribution and profile lifecycle without a required product feature.
[Docker prerequisites](https://docs.docker.com/desktop/setup/install/windows-install/).

Exact proof/runtime pins, upstream locations and archive checksums are in
[components.json](components.json): Node 22.23.5, MongoDB 7.0.48, argon2 0.44.0,
Caddy 2.11.9 and WinSW 2.12.0 NET461. Node/Mongo hashes were read from official
release metadata on 2026-11-14. The proof verifies them before extraction and
compares its executing Node binary with the verified archive. #362 pinned the
Caddy archive (matched to upstream SHA-512) and WinSW (no upstream checksum;
hash recorded from the release asset) and bundles their notices; these
pins do not mean those executables have passed Windows execution tests.
[Node checksums](https://nodejs.org/dist/v22.23.5/SHASUMS256.txt),
[Mongo release metadata](https://downloads.mongodb.org/current.json),
[Caddy release](https://github.com/caddyserver/caddy/releases/tag/v2.11.9),
[WinSW release](https://github.com/winsw/winsw/releases/tag/v2.12.0).

## Platform and hardware qualification

Qualify Windows 10 22H2 (build 19045) and a current Windows 11 Home/Pro x64
build, recording edition, full build and Chrome version in release evidence.
The installer, upgrade and proof accept Windows 10 builds 10240–19045 and
Windows 11 22000+ client editions; Windows 10 below 22H2 only warns
(owner decision 2026-11-24). Do not equate the OS identity check with
lifecycle qualification. Windows 10 support ended October 14, 2025; there is
no automated Extended Security Updates (ESU) check, but the install checklist
advises enrolling (operations/INSTALL.md). S mode is not an installation target. LTSC editions are not a target and
are untested: LTSC 2019 (17763) and LTSC 2021 (19044) get the below-22H2
warning like any other older Windows 10.
[Windows 10 lifecycle](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-home-and-pro),
[Windows 11 lifecycle](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro).

Windows 11 requires an eligible CPU, two cores, 4 GB RAM, 64 GB storage,
UEFI/Secure Boot capability and TPM 2.0; Windows 10 runs on older PCs that
fail these. They are OS eligibility requirements, not POS performance or
free-space promises. MongoDB 7 needs a CPU with AVX: preflight refuses a CPU
known to lack it, warns when it can't tell, and diagnostics show a hint. DDR3
alone identifies neither. SSD is preferred for qualification.
[Windows requirements](https://learn.microsoft.com/en-us/windows/whats-new/windows-11-requirements),
[Intel models](https://learn.microsoft.com/en-us/windows-hardware/design/minimum/supported/windows-11-supported-intel-processors),
[AMD models](https://learn.microsoft.com/en-us/windows-hardware/design/minimum/supported/windows-11-supported-amd-processors).

MongoDB 7 lists Windows 11 x86_64, not Windows 10; running it on Windows 10
is an accepted risk (owner decision 2026-11-24), resting on the Windows 10
acceptance run in #493 (#494). WSL is excluded. Its default WiredTiger
cache is 1.5 GB on a 4 GB machine; qualify an explicit smaller cache with the
whole workload. The proof uses 0.25 GB only to bound its synthetic experiment,
not as an approved production cache or total mongod memory cap. Measure Windows,
Chrome, API, proxy, DB, password hashing, backup and migration simultaneously,
including paging, disk growth, startup and representative checkout/report times.
No minimum RAM/storage or workload performance result is claimed yet.
[Mongo platform support](https://www.mongodb.com/docs/v7.0/tutorial/install-mongodb-on-windows/),
[Mongo production and cache guidance](https://www.mongodb.com/docs/v7.0/administration/production-notes/).

## Local access interface (#358)

Stable browser origin: `https://localhost:1443`. Bind the proxy explicitly to
`127.0.0.1` and `::1`; API to `127.0.0.1:13000`; Mongo to loopback port 27018.
Refuse conflicts instead of silently changing the origin/ports and losing access
to browser-held records. Proxy `/v1/*`, serve public assets with the existing
cache/security policy and same-origin CSP reports. Disable Caddy's admin listener
and automatic public-CA/HTTP listeners. No local admin API. The only LAN
interface is Caddy on the fixed LAN IP described in
[LAN terminals](#lan-terminals-402); the API and MongoDB never listen on it.

Use Caddy's per-installation internal CA with offline certificate renewal. Installer
explicitly installs trust for the supported Windows/Chrome context and verifies
no browser warning. Persistent protected TLS state survives repair/update.
Document root expiry/recovery and replacement-machine trust separately; application
updates never require changing browser origin. Root/private-key access is limited
to the service identity and owner/admin, and is never an export of a common CA.
With LAN terminals (#396) the root key is also in backups and USB exports, so a
replacement PC keeps terminal trust; those copies need the same custody.
[Caddy local HTTPS](https://caddyserver.com/docs/automatic-https#local-https).

Add an explicit single-PC production topology configuration, not a new development
mode. Local auth cookies are Secure, host-only and SameSite=Lax with matching
deletion/marker behavior. The fixed local bundle API URL is sufficient; no runtime
URL configurator is needed. API proxy trust, strict Origin/Host validation and
loopback binds must prevent spoofed proxy or unapproved browser-origin use.
Cloud/staging domains, Secure cookies and origin allowlists retain their defaults.
Business services, permissions, money, approvals and audit semantics remain shared.

Implemented (#358): API `APP_ENV=single-pc` (`HOST` loopback, default
`127.0.0.1`; trusts X-Forwarded-For only from loopback Caddy (#395), so `req.ip`
is each terminal's address and the main PC is 127.0.0.1; Host/Origin
must match `FRONTEND_URL` (or `LAN_ORIGIN`, #394), checked before any body is parsed, except GET/HEAD
`/v1/health*` on a loopback Host; Secure host-only Lax cookies), client `VITE_APP_ENV=single-pc` with the
relative `VITE_API_URL=/v1`, and [caddy/Caddyfile](caddy/Caddyfile). The
API binds IPv4 loopback (`127.0.0.1:13000`) only, and Caddy proxies to
`127.0.0.1`; Caddy itself listens on both `127.0.0.1` and `::1`. Root trust installation,
TLS state location and service wiring remain #360/#362.

## LAN terminals (#402)

Owner decisions 2026-11-20 (#393). Other terminals on an isolated shop LAN use
the main PC's installation over HTTPS. This section is the reference for
#394–#401.

- Topology: Caddy listens on loopback (`127.0.0.1`/`::1`:1443) and on one fixed
  LAN IP of the main PC (static or router DHCP reservation), e.g.
  `https://192.168.1.10:1443`. The API stays on `127.0.0.1:13000` and MongoDB on
  loopback port 27018. From the LAN only Caddy's HTTPS port and the main PC's
  NTP time service (UDP 123, #398) are reachable; Windows Firewall rules admit
  them on the private profile only (#396, #398).
- Origins: exactly two are allowed, `https://localhost:1443` (the main PC) and
  `https://<fixed LAN IP>:1443` (every terminal). No hostname or mDNS origin, so
  a terminal always has one origin and one offline outbox/lease. Changing the IP
  is an operator reconfiguration that re-joins terminals.
- Access check: Host and Origin must name one of the two origins (#394). Health
  endpoints are refused on the LAN site (#394 in the API, #396 in Caddy). The
  API trusts `X-Forwarded-For` only from loopback Caddy, so rate limits and
  audit see each terminal's address (#395). Accepted trade-off (#395): a local
  process on the main PC can forge `X-Forwarded-For` to the loopback API; it
  already runs on the trusted machine.
- TLS: terminals trust the installation's Caddy root; the LAN site's
  certificate, issued by that root, covers the LAN IP. The root is backed up so
  a replacement PC keeps terminal trust (#396); a terminal joins with the
  package from #397.
- Clients: Windows + Chrome terminals first (#397, #401); Android Chrome later
  in this epic (#400). iOS is out of scope. LAN terminals set a terminal label
  before a shift (#399).
- Time: the main PC serves time (NTP) to terminals, and the app corrects any
  remaining offset against server time so offline cash is not refused (#398).
  Terminal clocks must also stay close enough for the LAN certificate's
  validity window to check. The installer enables the main PC's NtpServer
  provider (`/reliable:yes`, w32time automatic) and a `GroceryPOS-LAN-NTP`
  rule (UDP 123, LAN IP, local subnet, Private) when a LAN IP is set; lease
  and catalogue answers carry `serverTime`, and the terminal stores its
  offset with the lease, uses corrected time for readiness, enqueue and
  `soldAt` (clamped to the lease/proof issue time) and warns above 30 s.
  Upgrade does not apply the time-server or firewall steps: after upgrading
  a LAN-enabled site from a release before #398, run repair.
- Threat model: the shop LAN is isolated (no guest Wi-Fi on it) but people on it
  are treated as untrusted insiders. They reach only Caddy's HTTPS and the NTP
  service; every action still needs a login, roles, PINs and audit as on the
  main PC. DNS rebinding is blocked by the Host/Origin allowlist, spoofed
  `X-Forwarded-For` from a non-loopback peer is ignored, and MongoDB/API ports
  are never exposed. Backups and USB exports carry the Caddy root key (#396): a
  lost or copied drive lets its holder impersonate the main PC to terminals, so
  exports stay in the owner's custody.

Implemented (#396): installer `-LanIp` (install/repair; kept by repair and
upgrade, `none` turns it off, a change refused while a shift is open or an
offline lease is active), the API's `LAN_ORIGIN`, the LAN site as its own
service `GroceryPOS-ProxyLan` running [caddy/Caddyfile.lan](caddy/Caddyfile.lan)
(owner decision 2026-11-20: a missing LAN address fails only that service,
never `https://localhost:1443`; both Caddyfiles import
[caddy/app.caddy](caddy/app.caddy) and share `tls\data`, so one root;
`bind <IP>` only, health 404, relative `Reporting-Endpoints`), the
`GroceryPOS-LAN-HTTPS` firewall rule (TCP 1443, caddy.exe of the LAN
service, LAN IP, local subnet, Private profile; removed on uninstall),
diagnostics (a LAN-IP listener only while the LAN service runs; a separate
"LAN terminals" check that warns, never an app failure) and backups of the Caddy root pair restored onto an empty data root.
Proven on Linux with a real Caddy (`pnpm test:single-pc-caddy`) and
MongoDB; Windows firewall/netsh/adapter execution is pending (#401).

Implemented (#397): the main PC's "Make terminal package" shortcut writes
the terminal package (public root, its SHA-256 and thumbprint, server URL,
`JoinTerminal.ps1`); on the terminal `JoinTerminal.ps1 -Mode
join|rejoin|leave` verifies the hash, trusts the root in the machine Root
store, takes Windows time from the main PC, creates the Chrome shortcut and
checks TLS with a plain GET of `/`; join replaces another recorded root
(rejoin is an alias since #636, which also refuses a stale package) and
leave deletes our root by recorded thumbprint only ([installer/README.md](installer/README.md)).
Windows execution is pending (#401).

## Persistent installation and lifecycle interfaces (#360–#365)

- Replaceable binaries: `%ProgramFiles%\Valorthon\GroceryPOS\releases\<version>`.
- Persistent state: `%ProgramData%\Valorthon\GroceryPOS` with separate `config`,
  `secrets`, `database`, `tls`, `logs`, `backups` and `state` directories.
- Separate least-privilege service identities; explicit ACLs. DB owns data/logs,
  API reads protected application/DB credentials, proxy reads public assets and
  owns TLS state. Generate unique secrets and DB/keyfile material on installation;
  no credentials in source, package, command arguments, shell history or logs.
- DB provisioning is bounded/resumable and refuses foreign/incompatible state.
  Wait for authenticated writable primary and required indexes before accepting
  application traffic. Distinct bootstrap command creates only the first ADMIN.
- Services start in dependency order before interactive login, gracefully stop,
  and use bounded restart policies. Diagnostic readiness is distinct from a
  listening process. Installer preflights disk/ports/OS and preserves data,
  configuration, secrets, TLS and browser profile on repair/reinstall/uninstall.
- Backups use a supported consistent DB procedure and a versioned manifest,
  include recoverable signing/configuration evidence, verify completed output,
  retain only verified backups and expose last verified success/failure.
  External archives are owner-approved plaintext: possession exposes their
  contents, including any recovery secrets. Document physical custody. Machine-
  bound protection alone cannot be the replacement-installation recovery method.
- Browser localStorage/IndexedDB are separate: never clear them during maintenance,
  never assume DB backup captures pending cash, and never blindly replay cash
  after restore. #363 defines the guided synchronization/reconciliation limits.
- Upgrade verifies a compatible bundle and backup, quiesces writers, journals
  migration/switch stages, and changes API/client together. It refuses incompatible
  app/data versions. Binary rollback is not schema recovery. Preserve a recovery
  copy; no restore over later sales without explicit operator action.
- Bound logs, redact credentials and expose actionable diagnostics without a
  diagnostics endpoint on the LAN (the listener rule is #396; other LAN checks
  are #399), automatic upload or telemetry. Customer UI details remain in the
  owning issue and owner decisions.

Implemented (#360): [runtime/](runtime/README.md) defines the data-root layout,
generated secrets and `secrets\api.env`, ports, mongod configuration, service
definitions/WinSW XML and the idempotent `provision.mjs`; in `APP_ENV=single-pc`
the API listens only after the DB is a writable primary with its indexes built.
Verified on Linux with a real mongod; Windows service/ACL execution is pending.

Implemented (#363): [backup/](backup/README.md) `backup.mjs` (create with
`mongodump --oplog` and a test restore, verify, export, prune, status) and the
separate `restore.mjs` (confirmed, loss-refusing, safety backup first, also onto
an empty replacement root). `backups\status.json` is the interface #365 reads;
#362 schedules `create` daily. Verified on Linux with real MongoDB/Database Tools.

Implemented (#364): [upgrade/](upgrade/README.md) `upgrade.mjs` (Install.ps1
`-Mode upgrade|upgrade-rollback|upgrade-status`): verified bundle, read-only
preflight refusals, API/proxy stopped, verified `pre-upgrade` backup, release
side by side, journaled idempotent migrations with a data-version marker the
single-pc API enforces at startup, switch through the installer's repair,
diagnostics readiness; automatic binary rollback before data changes, explicit
`--restore-backup` after. Stale tabs get 409 `CLIENT_OUTDATED` (wire version).
Verified on Linux with real MongoDB; Windows execution is pending.

Release manifest interface: schema/version, Git commit, platform/architecture,
exact component pins/checksums/notices, client/API/contracts compatibility,
data/migration version, backup compatibility, packaged command entry points and
installation identity. The runtime image does not currently package the top-level
ts-node migration launchers; #364 supplies production commands and prerequisites,
never automatically runs legacy backfills on a fresh/live installation.

## Distribution obligations

Retain the exact Node distribution's complete license/third-party notices and
argon2/upstream Argon2 notices. Caddy uses Apache-2.0 and WinSW MIT; collect exact
shipped notices and dependencies when acquiring them, including .NET requirements.
Mongo Community is SSPL-1.0: document a concrete binary/source/notice delivery
method meeting its terms, including physical-media obligations where applicable.
The SSPL distinguishes independent aggregates; do not infer that this independent
POS must change license. No completed legal/commercial distribution clearance is
claimed by pnpm's workspace scan or this ADR. #362 must include the corresponding
source/offer and notices for its chosen channel before distributing a bundle.
[Node license](https://github.com/nodejs/node/blob/v22.x/LICENSE),
[argon2 source](https://github.com/ranisalt/node-argon2/tree/v0.44.0),
[Caddy license](https://github.com/caddyserver/caddy/blob/v2.11.9/LICENSE),
[WinSW license](https://github.com/winsw/winsw/blob/v2.12.0/LICENSE.txt),
[Mongo SSPL](https://www.mongodb.com/legal/licensing/server-side-public-license).

## Proof and acceptance status

[proof/README.md](proof/README.md) describes the #357 compiled-runtime proof.
It refuses Linux, Windows Server, builds outside Windows 10 10240–19045 and
Windows 11 22000+, and ARM before creating state; uses
verified archives, a new private throwaway DB directory and generated credentials;
proves default native argon2, authenticated primary, transaction commit/rollback,
anonymous refusal and login/profile through the compiled API. It does **not**
run `dist/main.js`'s current all-interface listener, install services, implement
#358, or count as browser/package acceptance.

No actual Windows 10 or Windows 11 execution has been performed from this Fedora session.
The harness and mocked policy checks are preparation, not positive platform proof.
The owner authorized merging #376 (squash b673486) before target proof as a
specific exception. #357 and its epic checkbox stay open until actual Windows 10/11
x64 proof and hardware qualification are recorded, using the operator runbook
and evidence template in
[acceptance/RUNBOOK.md](acceptance/RUNBOOK.md).

Obtain a licensed clean Windows 10 22H2 or Windows 11 x64 PC/VM on the approved build, plus replacement
restore target and another LAN peer. For a VM use 4 GB, at least two vCPUs and
Windows-required security settings; the exact hardware test must also cover the
expected low-end PC. No Windows license/image/VM access is currently available
to this session. Hosted x64 Windows CI uses Server images, so it can supplement
native smoke checks but cannot substitute for Windows 10/11 proof; its Windows 11
hosted ARM option is not this target. No external provisioning was performed.
[GitHub runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

Record real artifact/OS/Chrome versions, hardware, full workload and limitations.
#366 still requires clean offline install, non-admin use, boot before login, crash,
no-internet/full-local-API operations, API outage/recovery/lost answers, authenticated
transactions, LAN refusal of every port except Caddy's LAN listener and NTP
UDP 123 (#398) (MongoDB, API, health on the LAN site), LAN terminal use (#401),
replacement restore, populated/interrupted upgrade, stale assets, pending receipts and repair/uninstall/reinstall preservation.
