# Dependency audit reconciliation

## Current reconciliation (2026-12-22, issue #678)

`pnpm audit` on `develop` at `e599db3` reported 8 findings (2 critical, 2 high,
3 moderate, 1 low). It now reports none, at any level, with no audit exclusion.

| Package   | Severity                 | Before       | After        | How                                                       | Advisory                                                                                                                                                                                                                     |
| --------- | ------------------------ | ------------ | ------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| mongodb   | critical, high, moderate | 6.20.0       | 7.9.1        | Mongoose 8.24.12 → 9.13.6, whose own range is `~7.9`      | [GHSA-qmhq-mh7j-xr7c](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c), [GHSA-77w5-j825-v4qm](https://github.com/advisories/GHSA-77w5-j825-v4qm), [GHSA-c5cf-gf4q-92vj](https://github.com/advisories/GHSA-c5cf-gf4q-92vj) |
| vite      | critical                 | 7.3.7        | 7.3.8        | Direct dependency                                         | [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)                                                                                                                                                     |
| parse5    | high                     | 8.0.1        | 8.1.1        | Lockfile refresh inside jsdom 28.1.0's `^8.0.0`           | [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)                                                                                                                                                     |
| semver    | moderate                 | 7.8.5, 6.3.1 | 7.8.6, 6.3.2 | Lockfile refresh inside the declared ranges               | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)                                                                                                                                                     |
| minimatch | low                      | 11.0.8       | 11.0.19      | Existing overrides raised (floor 11.0.10), Depcheck's too | [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w)                                                                                                                                                     |

Notes for the next update:

- `@nestjs/mongoose` stays on 11.0.4, which accepts Mongoose 9. Version 12 is
  ESM-only and brings nothing needed here.
- jsdom stays on 28: jsdom 30 and later need Node 22.22.2, above the
  workspace's `engines` floor.
- The MongoDB driver 7.9 needs MongoDB 4.4 or later and Node 20.19 or later.
  Docker compose and Railway (`mongo:7.0`) and the single-PC bundle (MongoDB
  7.0.48, Node 22) are covered.
- `new: true` is deprecated in Mongoose 9, so `findOneAndUpdate` and
  `findByIdAndUpdate` calls use `returnDocument: 'after'`, which is the same.
- The driver loads `os` with a dynamic `import()`, which Jest's sandbox
  refuses, so the `test:db` script passes `--experimental-vm-modules`.
  Nothing outside Jest is affected.
- No data migration. Indexes built by Mongoose 8 (`background: true`) are
  accepted unchanged. `apps/api/test/db/mongoose-semantics.db-spec.ts` pins
  this, strictness, error classification, transaction retries and the
  append-only audit guard on a real server.

## Reconciliation of 2026-12-04 (issue #93)

Integration base: `develop` at `f3d0af8` (PR #600). That PR already
patched Glob to 14.0.7, Terser to 5.51.4 and Mongoose to 8.24.12. This branch
retains those newer resolutions and fixes the two remaining Depcheck/Minimatch
advisories:

| Alert                                                                  | Dependency             | Before | After  | Advisory                                                                        |
| ---------------------------------------------------------------------- | ---------------------- | ------ | ------ | ------------------------------------------------------------------------------- |
| [#54](https://github.com/Valorthon/grocery-pos/security/dependabot/54) | minimatch via depcheck | 7.4.9  | 11.0.8 | [Globparts amplification](https://github.com/advisories/GHSA-g3hv-75wg-m249)    |
| [#62](https://github.com/Valorthon/grocery-pos/security/dependabot/62) | minimatch via depcheck | 7.4.9  | 11.0.8 | [Incorrect literal escaping](https://github.com/advisories/GHSA-c859-jr93-m5j4) |

Depcheck 1.4.7 expects Minimatch's removed default export. The version-specific
`patches/depcheck@1.4.7.patch` changes both its parser-selection and Gulp plugin
callers to the named `minimatch` export. The scoped override
`depcheck@1.4.7>minimatch: 11.0.8` fixes the older copy without changing packages
that still need the callable Minimatch 3 API. Existing Minimatch overrides now
require `^11.0.8`; the Glob override requires at least the patched `^14.0.6`.

The patch is registered with pnpm and copied into Docker stages before frozen
installs, including the API production stage. A regression fixture checks used,
unused and missing dependencies plus Gulp plugin detection in CI. Patch changes
trigger audit, Docker and single-PC bundle gates; `.gitattributes` preserves LF
endings because pnpm hashes patch bytes. Maintain this exception for archived
Depcheck until a compatible release or replacement is adopted. Patch application
continues to fail closed, and no audit exclusions were added.

PR #600 also addresses the original Terser alert #63, Glob alert #59 and the
Mongoose advisories [GHSA-25v4-hrwm-qj9f](https://github.com/advisories/GHSA-25v4-hrwm-qj9f)
(moderate, filter sanitization) and [GHSA-xfcm-rmv3-crmq](https://github.com/advisories/GHSA-xfcm-rmv3-crmq)
(high, projection sanitization). Recheck GitHub's scan before treating alert
states as closed.

### Verification evidence

The original implementation at `a2668b9` passed a clean Linux/Node 22 frozen
install with pnpm 10.33.0, formatting, dependency hygiene, licenses, lint,
typecheck, 5,938 coverage tests, 288 real-replica-set API tests, 190 single-PC
policy tests, production builds, both Docker builds and client health/header/
non-root smoke checks. Its production API image excluded Depcheck. Its local
single-PC bundle (13,354 files) passed readiness verification with manifest
SHA-256 `c19ec5dd067466105e23126952c026e105b74c83556d8d2d9941b0d5ea77311b`.
That evidence predates integration of PRs #599 and #600; the bundle used
Mongoose 8.24.10 and Terser 5.51.3, and is not the current merged artifact.

After integrating `f3d0af8`, frozen installation, the Depcheck regression,
workspace dependency hygiene, and full/production audits passed again (zero known vulnerabilities). GitHub PR CI must
verify the combined changes before merge; the earlier full-suite counts are
not claimed for this integrated revision.

Native Windows/Node 24 attempts encountered POSIX permission/OpenSSL fixture
failures and two database failures (deadline and health probes). Both database
cases passed in the complete Linux/Node 22 run. Manual Windows 10/11 acceptance
remains separate under the single-PC runbook.

PR #601 targets `develop`. After merge and GitHub's default-branch rescan,
confirm the remaining alerts are fixed before closing #93 and ticking #31.
No alerts have been dismissed.

## Historical reconciliation (2026-11-03)

The following records the earlier investigation against develop `7388123`;
its alert states and residual findings are historical, not the current inventory.

## Sources and branch scope

The [Dependabot alerts](https://github.com/Valorthon/grocery-pos/security/dependabot)
API is now accessible: 49 alerts, 48 open and one auto-dismissed. Every alert
identifies `pnpm-lock.yaml`; the API does not identify a source branch. The
default branch is `develop`. `master`, `staging` and `production` still point at
`2e10aa2` and are unchanged by this fix. An alert's presence alone does not prove
it originated on those branches.

A fresh `pnpm audit --json` on develop reports 47 findings: 2 critical, 18 high,
23 moderate, 4 low. After this fix it reports 7 findings: 6 moderate and 1 low,
with no high or critical findings. Counts are advisory/version combinations,
not unique packages. The September conclusion that develop has no known
vulnerabilities is no longer current. Some GitHub alerts are stale; others
correspond to newly published vulnerabilities.

`pnpm audit --prod` reports zero vulnerabilities after this fix.

## Dependency changes

Update body-parser, Zod, Vite, Vitest/coverage and Axios within their existing
major versions. Refresh brace-expansion, source-map-js, handlebars,
follow-redirects, Undici and qs within their declared ranges.

The inherited broad fast-uri overrides resolve fast-uri 4.2.3, outside Ajv
8.18.0/8.20.0's declared `^3.0.1` range. This fixes the current fast-uri
advisories, but is an exception to the compatible-range updates above. The
contracts build, lint, typecheck, full coverage tests, production build and
real-database tests pass with this resolution; those checks do not establish
compatibility for every Ajv URI case. Future override maintenance should prefer
a patched compatible 3.x release or an Ajv-supported newer major.

Nest's current 11.2.8 release still pins Multer 2.4.0. The scoped
`@nestjs/platform-express>multer: 2.5.0` override fixes
[GHSA-q7qp-rjg7-q26m](https://github.com/advisories/GHSA-q7qp-rjg7-q26m).
Remove it when Nest's declared dependency includes patched Multer. Existing
fast-uri overrides remain unchanged. No advisory is ignored in audit configuration.

## Residual low and moderate findings

These are retained explicitly rather than hidden or replaced with incompatible
major versions. All residual paths are development tools.

| Advisory                                                                                                  | Paths                                                                                           | Reason retained                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [minimatch GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), moderate (4 findings) | depcheck directly and through multimatch; Nest CLI through glob; Jest through test-exclude/glob | Fix is 11.0.1; consumers require majors 3, 7, 9 and 10. A blanket override breaks historical callable APIs. Patterns come from trusted repository/tool configuration; review compatible upstream upgrades separately. |
| [glob GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), moderate (2 findings)      | Nest CLI; Jest through test-exclude                                                             | Fix is 14.0.2; consumers require majors 10 and 13. It concerns AbortSignal traversal cancellation. These build/test tools consume the local repository; retain compatible majors pending upstream updates.            |
| [deepmerge GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4), low                   | Nest CLI through fork-ts-checker-webpack-plugin                                                 | No patched release published. The plugin merges local build configuration, not API request data. Revisit when an upstream fix exists.                                                                                 |

## Alert closure and ongoing checks

Allow GitHub to rescan the merged default branch and automatically close fixed
alerts. Recheck the resulting scan before closing #93. The withdrawn sprintf-js
advisory can be dismissed with that upstream evidence. Historical release branches
still require deliberate promotion; this fix does not deploy them.

Keep the weekly dependency audit and dependency-change CI gate. Optional
Dependabot version-update PRs are not added: they are not required for
reconciliation, and their schedule/grouping is a separate maintenance preference.

## Per-alert comparison

All rows refer to `pnpm-lock.yaml`. “Already patched” and “Absent” describe
develop before this change; “Patched by PR” requires this PR to merge. Alert #31's
advisory was withdrawn upstream. Alert #25 was already auto-dismissed, but its
`>=4.0.0, <5.0.10` vulnerable range still includes the pre-PR brace-expansion
5.0.9; this PR upgrades it to 5.0.12. GitHub state and installed vulnerability
are separate evidence. Do not dismiss still-vulnerable alerts as fixed.

| Alert                                                                  | Package                 | GitHub state   | Develop versions before | Versions after        | Finding            |
| ---------------------------------------------------------------------- | ----------------------- | -------------- | ----------------------- | --------------------- | ------------------ |
| [#1](https://github.com/Valorthon/grocery-pos/security/dependabot/1)   | nanoid                  | open           | 3.3.18                  | 3.3.18                | Already patched    |
| [#2](https://github.com/Valorthon/grocery-pos/security/dependabot/2)   | sanitize-html           | open           | —                       | —                     | Absent             |
| [#3](https://github.com/Valorthon/grocery-pos/security/dependabot/3)   | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Already patched    |
| [#4](https://github.com/Valorthon/grocery-pos/security/dependabot/4)   | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Already patched    |
| [#5](https://github.com/Valorthon/grocery-pos/security/dependabot/5)   | qs                      | open           | 6.16.0                  | 6.17.1                | Already patched    |
| [#6](https://github.com/Valorthon/grocery-pos/security/dependabot/6)   | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Already patched    |
| [#7](https://github.com/Valorthon/grocery-pos/security/dependabot/7)   | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Already patched    |
| [#8](https://github.com/Valorthon/grocery-pos/security/dependabot/8)   | multer                  | open           | 2.4.0                   | 2.5.0                 | Already patched    |
| [#9](https://github.com/Valorthon/grocery-pos/security/dependabot/9)   | qs                      | open           | 6.16.0                  | 6.17.1                | Already patched    |
| [#10](https://github.com/Valorthon/grocery-pos/security/dependabot/10) | multer                  | open           | 2.4.0                   | 2.5.0                 | Already patched    |
| [#11](https://github.com/Valorthon/grocery-pos/security/dependabot/11) | multer                  | open           | 2.4.0                   | 2.5.0                 | Already patched    |
| [#12](https://github.com/Valorthon/grocery-pos/security/dependabot/12) | multer                  | open           | 2.4.0                   | 2.5.0                 | Already patched    |
| [#13](https://github.com/Valorthon/grocery-pos/security/dependabot/13) | js-yaml                 | open           | 3.15.2, 4.3.2           | 3.15.2, 4.3.2         | Already patched    |
| [#14](https://github.com/Valorthon/grocery-pos/security/dependabot/14) | js-yaml                 | open           | 3.15.2, 4.3.2           | 3.15.2, 4.3.2         | Already patched    |
| [#15](https://github.com/Valorthon/grocery-pos/security/dependabot/15) | multer                  | open           | 2.4.0                   | 2.5.0                 | Already patched    |
| [#16](https://github.com/Valorthon/grocery-pos/security/dependabot/16) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#17](https://github.com/Valorthon/grocery-pos/security/dependabot/17) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#18](https://github.com/Valorthon/grocery-pos/security/dependabot/18) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#19](https://github.com/Valorthon/grocery-pos/security/dependabot/19) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#20](https://github.com/Valorthon/grocery-pos/security/dependabot/20) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#21](https://github.com/Valorthon/grocery-pos/security/dependabot/21) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#22](https://github.com/Valorthon/grocery-pos/security/dependabot/22) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#23](https://github.com/Valorthon/grocery-pos/security/dependabot/23) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#24](https://github.com/Valorthon/grocery-pos/security/dependabot/24) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#25](https://github.com/Valorthon/grocery-pos/security/dependabot/25) | brace-expansion         | auto_dismissed | 1.1.18, 2.1.4, 5.0.9    | 1.1.21, 2.1.7, 5.0.12 | Patched by PR      |
| [#26](https://github.com/Valorthon/grocery-pos/security/dependabot/26) | axios                   | open           | 1.20.0                  | 1.21.0                | Already patched    |
| [#27](https://github.com/Valorthon/grocery-pos/security/dependabot/27) | proxy-addr              | open           | 2.0.8                   | 2.0.8                 | Already patched    |
| [#28](https://github.com/Valorthon/grocery-pos/security/dependabot/28) | handlebars              | open           | 4.7.9                   | 4.7.10                | Patched by PR      |
| [#29](https://github.com/Valorthon/grocery-pos/security/dependabot/29) | handlebars              | open           | 4.7.9                   | 4.7.10                | Patched by PR      |
| [#30](https://github.com/Valorthon/grocery-pos/security/dependabot/30) | brace-expansion         | open           | 1.1.18, 2.1.4, 5.0.9    | 1.1.21, 2.1.7, 5.0.12 | Patched by PR      |
| [#31](https://github.com/Valorthon/grocery-pos/security/dependabot/31) | sprintf-js              | open           | 1.0.3                   | 1.0.3                 | Withdrawn advisory |
| [#32](https://github.com/Valorthon/grocery-pos/security/dependabot/32) | source-map-js           | open           | 1.2.1                   | 1.2.2                 | Patched by PR      |
| [#33](https://github.com/Valorthon/grocery-pos/security/dependabot/33) | handlebars              | open           | 4.7.9                   | 4.7.10                | Patched by PR      |
| [#35](https://github.com/Valorthon/grocery-pos/security/dependabot/35) | sanitize-html           | open           | —                       | —                     | Absent             |
| [#36](https://github.com/Valorthon/grocery-pos/security/dependabot/36) | sanitize-html           | open           | —                       | —                     | Absent             |
| [#37](https://github.com/Valorthon/grocery-pos/security/dependabot/37) | follow-redirects        | open           | 1.16.0                  | 1.16.2                | Patched by PR      |
| [#38](https://github.com/Valorthon/grocery-pos/security/dependabot/38) | follow-redirects        | open           | 1.16.0                  | 1.16.2                | Patched by PR      |
| [#39](https://github.com/Valorthon/grocery-pos/security/dependabot/39) | vite                    | open           | 7.3.6                   | 7.3.7                 | Patched by PR      |
| [#40](https://github.com/Valorthon/grocery-pos/security/dependabot/40) | vite                    | open           | 7.3.6                   | 7.3.7                 | Patched by PR      |
| [#41](https://github.com/Valorthon/grocery-pos/security/dependabot/41) | vite                    | open           | 7.3.6                   | 7.3.7                 | Patched by PR      |
| [#42](https://github.com/Valorthon/grocery-pos/security/dependabot/42) | vite                    | open           | 7.3.6                   | 7.3.7                 | Patched by PR      |
| [#43](https://github.com/Valorthon/grocery-pos/security/dependabot/43) | vite                    | open           | 7.3.6                   | 7.3.7                 | Patched by PR      |
| [#44](https://github.com/Valorthon/grocery-pos/security/dependabot/44) | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Patched by PR      |
| [#45](https://github.com/Valorthon/grocery-pos/security/dependabot/45) | multer                  | open           | 2.4.0                   | 2.5.0                 | Patched by PR      |
| [#46](https://github.com/Valorthon/grocery-pos/security/dependabot/46) | body-parser             | open           | 2.3.0                   | 2.4.0                 | Patched by PR      |
| [#47](https://github.com/Valorthon/grocery-pos/security/dependabot/47) | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Patched by PR      |
| [#48](https://github.com/Valorthon/grocery-pos/security/dependabot/48) | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Patched by PR      |
| [#49](https://github.com/Valorthon/grocery-pos/security/dependabot/49) | fast-uri                | open           | 3.1.7                   | 4.2.3                 | Patched by PR      |
| [#50](https://github.com/Valorthon/grocery-pos/security/dependabot/50) | postcss-selector-parser | open           | 7.1.6                   | 7.1.7                 | Already patched    |
