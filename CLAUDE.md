# CLAUDE.md

Guidance for Claude Code sessions (local or cloud) working in this repo. Read
`README.md` for setup and issue **#31** for the phase plan before starting work.

## Repo

pnpm 10 workspace, Node 22:

- `apps/api`: NestJS 11 + Mongoose 9 (MongoDB, transactions need a replica set)
- `apps/client`: Vue 3 + Vite + Tailwind 4
- `packages/contracts`: the single source of truth for roles, limits, enums,
  error codes and shared money math. Change shared things here, not in one app.

**Build contracts first**, or the API and client can't resolve `@grocery-pos/contracts`:

```bash
pnpm --filter @grocery-pos/contracts build
```

## Gates (all must pass from the repo root before a PR is merged)

```bash
pnpm --filter @grocery-pos/contracts build
pnpm format:check
pnpm -r lint
pnpm -r typecheck
pnpm -r test
VITE_APP_ENV=prod VITE_API_URL=https://api.ci-test.com VITE_DOMAIN=ci-test.com VITE_API_TIMEOUT=5000 pnpm -r build
```

CI runs the same steps (plus audit, depcheck and `pnpm licenses:check`) and
passes on a clean checkout since #28, so a red run is a real failure. Lint is `--max-warnings 0`, and
`test` enforces coverage thresholds (jest `coverageThreshold` in
`apps/api/jest.config.ts`, vitest `thresholds` in the client and contracts
`vitest.config.ts`). Raise a threshold when coverage rises; never lower it.

## Workflow for issues under #31

Phases in #31 run in order. Within a phase, each issue gets its own cycle:

1. **Implement.** A fresh subagent creates `fix/<N>-<slug>` from `origin/develop`
   and reads `gh issue view <N> --comments`. Where an issue's **"Update"** block
   conflicts with the original report, the update wins, and so do later comments
   that route follow-ups into it. The subagent stays in scope, adds regression
   tests next to the existing specs, passes the gates, and opens a PR against
   `develop` with `Closes #N` and a Verification section.
2. **Review.** A separate, read-only reviewer subagent works in its own detached
   worktree and ranks findings as blocker, should-fix or nit, each with
   file:line and a concrete failure scenario.
3. **Fix.** Confirmed findings go back to the implementer, and the gates run again.
4. **Merge.** `gh pr merge <PR> --squash --delete-branch`. Confirm the issue closed,
   then tick it in #31's body (`- [ ] #N —` → `- [x] #N —`).
5. **Record leftovers.** Anything deferred goes as a comment on the issue it
   belongs to. Nothing may live only in a conversation.

Rules:

- Issues may run **in pairs** only when they don't touch the same files. The
  second one runs with `isolation: worktree`. A new pair starts only after both
  PRs of the current pair are merged. The PR that merges second rebases onto
  `develop` and re-runs the gates.
- Merges need no confirmation. The product owner verifies at the end of a phase.
- Stop at the end of the requested phase. Don't start the next one unasked.
- Product decisions (who may do what, what the UI shows) go to the user. Don't guess.
- Commits use conventional format (`fix(sales): …`). **No attribution or
  Co-Authored-By lines** in commits or PR bodies.
- Never commit directly to `main`, `master` or `develop`.

## Testing conventions

- API: jest `*.spec.ts` next to the code, with mocked Mongoose models. E2E-style
  access tests run a real Nest app (real global guards, filter and
  `ValidationPipe`) over HTTP with `fetch`. See
  `apps/api/src/common/testing/access-harness.ts` and
  `apps/api/src/auth/auth.e2e.spec.ts`. Test-only helpers live under
  `**/testing/**`, which the build excludes.
- The only global pipe is `createValidationPipe()`
  (`apps/api/src/common/pipes/validation.pipe.ts`); e2e harnesses use it too.
  Request text is stored as typed (no HTML sanitising, #15); DTOs trim text
  fields with `@Transform`, and password fields have no transform.
- Client: vitest. Components are mounted with plain `createApp` in jsdom; there
  is no `@vue/test-utils`.
- Behaviour that needs a real replica set (unique partial indexes, transactions
  under concurrency, rollback, TTL indexes) can't be proven with mocks. It goes
  in the DB suite, `apps/api/test/db/*.db-spec.ts` (#30): the real `AppModule`
  over HTTP (`test/db/db-app.ts`), one throwaway `gpos_dbtest_*` database per
  file. Run it with `pnpm --filter grocery-pos-api test:db`, with
  `MONGO_URI_TEST` pointing at the docker compose MongoDB (README). It is
  not part of `pnpm -r test`; CI's `db` job runs it on every PR and push. Its
  script passes `--experimental-vm-modules`, which MongoDB driver 7 needs
  under Jest (`jest.db.config.ts`). A
  cloud session may be able to start `dockerd` and run
  `mirror.gcr.io/library/mongo:7` (Docker Hub rate-limits) with the repo's
  `mongo-init.sh`; if it can't, say so in the PR and rely on the `db` job.

## Decisions already made (don't re-litigate)

**Money and stock**

- Money is **integer centavos** everywhere: DB, DTOs, contracts limits and client
  state. Pesos exist only at the input and display boundary, through
  `apps/client/src/utils/currency.ts` (`pesosToCentavos`, `formatCurrency`).
  `NUMERIC_LIMITS.AMOUNT_MAX` is ₱10,000,000.
- Stock writes use a `$gte` guard in the filter plus a `matchedCount` check. Lines
  are netted per product, and stock is read before the write
  (`inventory.service.ts`).
- Day boundaries use `STORE_TIMEZONE` (default `Asia/Manila`) via
  `apps/api/src/common/utils/timezone.ts`. Date filters are `dateFrom`/`dateTo`
  in `YYYY-MM-DD` format.

**Measured quantities** (#36)

- Units: PIECE (default), KG, G, L. Quantities/stock on wire and in the database
  are safe integer minor units: pieces, grams for KG/G, millilitres for L.
  Display input allows 3 decimals for KG/L, whole quantities for PIECE/G.
- Price/cost remain centavos per selected display unit. Use shared quantity
  parsing/formatting and BigInt `quantityAmount` (half up per line), never
  float accumulation. 450 grams at 18,000 centavos/kg totals 8,100 centavos.
- Missing unit means legacy PIECE; existing quantities need no migration.
  Unit is immutable after product creation; sale/restock details snapshot it.
- Register (#547): every KG/G/L scan or pick adds a new line (one per
  piece, cart `line` key via `lineKey`; PIECE still merges by product)
  with quantity 0 and an empty, focused weight field ("Enter weight" on
  the line). Enter while it is empty (#639), a scan (box or burst) or a
  match pick, Park and Tender & Charge/F9 are refused with "Enter the
  weight for <PRODUCT> first", focusing that field (a refused scan box
  scan keeps its text; a scanned code is selected, #694). Letters, `*` and
  Escape leave it waiting. A waiting line survives a reload but is never
  parked. A sale (online and offline, #547 lifted the offline duplicate
  check) may repeat a product; stock is netted. "At most" names display
  units.
  Approval context binds unit; parked tickets reject incompatible measures.
- Stock filters and dashboard low-stock thresholds compare displayed units.
  Optional PACK and embedded scale-label parsing are deferred; no generated
  barcode-prefix reinterpretation.

**Sales**

- The discount is computed on the server by `discountAmount` in
  `packages/contracts/src/discount.ts` and needs a reason. `Sales.discount`
  records `approvedBy`. Every nonzero discount requires ADMIN approval via the
  manager username + six-digit PIN dialog (#34, product decision 2026-11-03).
  A configurable cashier allowance is deferred until the owner revisits it.
- Void and refund cover the whole sale only and require an ADMIN or SUPERVISOR
  manager approval. ADMIN may reverse any sale (#34); a SELLER may reverse any
  cashier's sale from the last `SELLER_REVERSAL_WINDOW_DAYS` (30) store days
  by occurrence (`soldAt`, else `createdAt`; older is 403 FORBIDDEN), from any
  terminal, with an open shift of their own on this terminal, which pays the
  cash (GCash-only included: still needs that shift; #526, owner decision
  2026-11-27, amending #34). They put stock back, pay cash out of a shift's
  drawer (see Shifts), and record the manager in `reversal.approvedBy`.
  Revenue excludes reversed sales.
- SPLIT tender stores `tenders`, `amountTendered` and `changeGiven`. A GCash
  `referenceNumber` is 13 digits, unique, and required for non-cash tenders.
- `POST /sales` is idempotent through `idempotencyKey` plus a `requestHash`. A
  replay returns the original receipt. The receipt and drawer figures always come
  from the server response.

**Purchase orders** (#123, owner decisions 2026-11-06)

- RESTOCKER and ADMIN create, edit, send, cancel and receive POs
  (`/purchase-orders`), no PIN. Lifecycle DRAFT → SENT → PARTIALLY_RECEIVED →
  RECEIVED / CANCELLED. SENT is a status only (no email/print) and locks lines;
  only DRAFT is editable (PATCH replaces supplier/note/lines). Drafts are
  cancelled, never deleted. Cancelling after a partial receipt sets
  `closedShort`; received stock stays and outstanding reads 0.
- A PO line is one distinct active product with integer minor-unit
  `orderedQty`, centavo `expectedCost` per displayed unit and a unit snapshot.
  Create, edit and send need an active supplier; open (SENT/PARTIAL) POs of an
  archived supplier stay receivable and cancellable (`assertExists` instead of
  `assertActive`). A supplier referenced by a PO can't be deleted.
- No stock moves before receipt. Each receive is exactly one supplier restock
  (`Restock.purchaseOrder`) through `RestockService.restock` in the same
  transaction, so #41 lastCost, #42 batches/expiry and #45 ledger apply
  unchanged. Invoice/DR optional; description defaults to the PO suffix.
  Receipt cost is prefilled from the expected cost, editable, variance shown,
  ₱0 confirmed. Over-receipt is refused (cap = outstanding per line).
- Concurrency: every write filters on `version` + allowed statuses and
  increments it; a stale or concurrent receive is 409 and rolls back its
  restock. A receive's `idempotencyKey` is stored in `receipts[]` with a
  `requestHash` of the normalized body (actor, PO, version, invoice,
  description, lines by line id), as `POST /sales` does; neither is on the
  wire. Same key + same hash replays (also for a concurrent retry that lost
  the version race); same key + other body is 409
  `SALE_IDEMPOTENCY_MISMATCH`. The client reuses the key only for an
  unchanged body after a lost answer, makes a new one after any edit or
  HTTP refusal, and reloads the PO after a 409. The list uses `BaseTable` +
  `useListPaging`/`useListFetch`/`useAppliedFilters`.
- A DRAFT adds lines through an Add product button in the "Lines" card
  header and in the empty table ("No products yet"), opening
  `PurchaseOrder/AddLineDialog` (product, Ordered, Expected cost
  prefilled from the latest receipt without overwriting a typed cost),
  validated inline like the line rules (#284). Picking a product already
  on the order edits that line (Edit line / Update), never a second one.
- Low-stock list offers "Create purchase order" beside "Restock listed items"
  via a consume-once in-memory handoff (`purchaseOrderPrefill`) with reorder
  quantities; known latest costs fill untouched lines asynchronously.
- References are `purchaseOrderReference` (`PO-` + last 8 of the id, upper
  case), shown on the PO page and in the default receipt description.
  Receipts (Restock history before #580) shows the linked PO (a link to it when the viewer may open
  Purchase Orders) and filters by `purchaseOrder` (GetAll DTO /
  `RestockListQuery`, deep link `?purchaseOrder=` from "View receipts",
  cleared by Clear Filters). `/purchase-orders?id=` opens one order;
  `&receive=1` also opens its Receive dialog when the order is open (the
  flag is then dropped from the address). `GET /purchase-orders` takes
  `open=true` (SENT or PARTIALLY_RECEIVED, #584) beside `status`/`supplier`.
- Receive stock (`Restocks/Add`, #584, owner decision 2026-12-02): the
  supplier comes first (`SupplierSelect` at the top, required); "Add item"
  and scans are refused until it is chosen (low-stock handoff lines wait
  for it, and Save asks for it). Once chosen, that supplier's open orders
  are listed (one `?open=true&supplier=` read: reference, created, lines
  outstanding) with "Receive this order" (`?id=&receive=1`); none, no list.
  Otherwise lines are added ad hoc as before, "This is a new product"
  included. Changing the supplier keeps the lines and asks first only when
  lines exist and offered orders would disappear. The Save receipt dialog
  names the supplier, keeps invoice/DR optional and makes Description
  optional: empty sends `Delivery from <supplier>` (`restockDescription`;
  the API still requires one).
- Suppliers rows' ⋯ menu has View orders (`/purchase-orders?supplier=`)
  and View receipts (`/restocks?supplier=`, `RestockListQuery.supplier`,
  index `{supplier, createdAt, _id}`), each with a deep-link note ("Showing
  orders/receipts from <supplier>", the name from the loaded rows, else
  looked up via `GET /suppliers`); Receipts' Clear Filters clears it, and
  on Purchase orders the "All" chip does (re-picked too), in one load. Both
  follow the address (another or no `?supplier=` replaces the filter). A
  Save refused for a missing supplier focuses the supplier select.
- A draft whose supplier is archived or that has archived products
  (`productActive: false` on the line) shows a warning in the list and the
  editor (`draftSendBlockers`); sending still refuses it. ₱0 expected cost
  on a draft needs no confirmation (only at receipt).
- PO screen layout (#275): the title is "New purchase order" or the
  reference, with the status badge beside it (PageFrame `badge` slot).
  Back to list and the state's actions sit in the page header (draft: Save
  draft, Mark as sent, Cancel order; SENT/PARTIAL: Receive, Cancel order;
  RECEIVED/CANCELLED: none). A draft has a Supplier/Note band, the Add
  product row above the lines, a Line total column (`quantityAmount`), an
  in-table "No lines yet" row and Expected
  total as the table footer. An existing order shows a #260-style heading
  (supplier, total), a muted meta line (created in store time, by, Closed
  short, View receipts) and the note when set. Below `sm` (#628) the
  lines are captioned cards (`PurchaseOrder/lines-table.ts`, `data-label`,
  explicit table roles, headers `sr-only`), the empty state's own Add
  product hides (the Lines header's stays) and Expected total is one
  full-width row.
- Every PO action (create, edit draft, send, cancel, receive) writes an
  allowlisted `PURCHASE_ORDER.*` audit entry in the change's transaction
  (#123 round 3): reference, supplier, status, version, `lineCount`, `lines`
  as `product:orderedQty:expectedCost` (receive: `product:quantity:unitCost`
  plus `restock` and `invoiceNumber`), `closedShort` on cancel. Never the
  note, idempotency key or request hash. A receive replay adds no entry.

**Physical stock counts** (#43, owner decision 2026-11-05)

- ADJUSTER/ADMIN create, resume, save and submit server-side counts. ADMIN or
  SUPERVISOR approves exact submitted count/version via username + six-digit PIN;
  this does not grant supervisor-only accounts general inventory-page access.
- Opening expected quantities are immutable. Approval applies
  `countedQty - expectedQty` to current balances, preserving all intervening net
  movements. The physical count must correspond to the opening reference;
  the UI warns that already-reflected movements cannot be inferred automatically.
- Blank means uncounted; zero is explicit. Edits use optimistic versions.
  Submit freezes quantities; approval consumes its one-use grant in the same
  transaction as one adjustment containing only nonzero variances. All-zero
  counts approve without an empty adjustment; approval retries cannot double-post.
- Expiry-tracked stock is counted per existing batch, with normal nonnegative
  batch/aggregate guards and rollback. Counts never invent expiry/opening lots;
  a tracked product without a batch can only be counted as zero. Changed product
  tracking/unit requires a new count. Existing stock/expiry/cost policies remain.
- A count contains at most 200 posting lines (including batches), so split larger
  scopes. Initial scope is active products: all, category or picked barcodes.
  Cancelled/approved counts retain their immutable snapshots and identities.
- Counts screen (#585): a `PageCard` + `BaseTable` list (`useListPaging`/
  `useListFetch`, inline error + Retry) with status chips like the PO list
  and a `?status=` deep link (kept in step by the chips; "All" drops it).
  The Stock corrections "New count" (`?new=1`) opens a `BaseModal` "New
  count" with the scope form and the opening-reference text; no inline
  form. The editor is headed "Stock count <REF>" (last 8, as adjustments
  name it) with a `StatusBadge`, a muted meta line (created, by, scope) and
  "Back to counts" in the page header.

**Suppliers and latest-receipt costs** (#41)

- ADMIN and RESTOCKER manage suppliers and receipt-cost defaults. Every new
  restock requires an active supplier (chosen first on Receive stock,
  #584); invoice/DR number and description are optional in the UI. Existing
  receipts without supplier keep that unknown history. Archive referenced
  suppliers rather than deleting their receipt links.
- Product `lastCost` is the last received line's integer-centavo unit cost per
  displayed unit, written in the stock/receipt transaction. Repeated product
  lines resolve in receipt order. This is not FIFO or weighted-average costing.
- Sales snapshot the server's latest-receipt unit cost. Unknown stays absent;
  only explicit integer zero means free. Do not backfill historical COGS or
  report incomplete-cost margins as complete. Reversals keep the original basis.
- Cost snapshots are hidden from cashier receipts, non-ADMIN sales detail
  responses and catalogues. ADMIN sales detail responses may include the
  original latest-receipt `unitCost` snapshot (`SaleLine.unitCost`); absence
  means unknown. Procurement default endpoints require RESTOCKER/ADMIN; margin
  estimates in product list/editor are ADMIN-only and labeled latest receipt.
- Offline cost evidence is stored server-side with an opaque signed reference.
  JWT/IndexedDB catalogue data never contains readable costs. Sync/reconciliation
  uses that immutable catalogue basis, not a later receipt's cost. Legacy proofs
  without evidence remain unknown. Retain evidence for delayed cash uploads.
- Low-stock restock drafts receive known latest costs asynchronously without
  overwriting user edits; unknown defaults retain the normal zero-cost review.
- Purchase orders, originally deferred from #41, are implemented in #123.
  Revenue/COGS/margin reports and missing-cost coverage are implemented in #44.

**Shifts** (#2)

- Shifts live on the server (`apps/api/src/shift`); the client keeps
  nothing in localStorage. At most one OPEN shift per cashier (unique
  partial index), opened with a positive counted float. Logout leaves it
  open and the same cashier resumes it; nobody else inherits it. ADMIN
  alone can't sell or run a shift: an admin account also needs SELLER
  (#84), and then needs a shift of its own like any cashier.
- `POST /sales` needs the caller's open shift (409 `SHIFT_NOT_OPEN`),
  writes it with a `status: OPEN` filter in the sale's transaction and
  sets `sale.shift`. Close flips the status in a transaction with the same
  filter. An idempotent replay needs no open shift.
- Blind until submitted: while open, the cashier never sees expected
  cash, sales totals or variance, and cash drops are not checked. Close
  takes bill counts (`CASH_DENOMINATIONS` in contracts); the server
  computes and stores the Z-read (sales by tender, discounts,
  voids/refunds, drawer movements, expected, counted, over/short).
- Expected cash = float + cash in − drops + net cash of the shift's sales
  (cash tender − change, `saleNetCash`) − reversal payouts charged to it.
- A SELLER's void/refund pays the sale's net cash out of the requester's
  own open shift on this terminal (`cashierTerminal`, #509/#526), whoever
  rang the sale; none is 409 `SHIFT_NOT_OPEN`/`SHIFT_OTHER_TERMINAL`, and a
  seller's `payoutShiftId` is 403. An ADMIN's (unchanged) pays out of the
  sale's own shift while open, else out of the open shift passed as
  `payoutShiftId`; otherwise it is refused and nothing changes. GCash-only
  touches no drawer. The sale's still-open shift is written either way so
  its close conflicts. `reversal.payoutShift` records which shift paid.
- An ADMIN can force-close an open shift with a count; the Z-read records
  the admin. Cashiers reopen their last Z-read from the seller dashboard;
  admins see every shift on Sales › Shifts (`/admin/sales/shifts`). CSV and reports are #44.
- Shifts tab (#586): `GET /shifts` takes `status`, `cashier` and
  `dateFrom`/`dateTo` (store days of `openedAt`, `@IsNotBefore`; index
  `{cashier, openedAt}`). A compact `FilterBar`: dates (`useDatePreset`),
  Cashier in Filters, Clear Filters; status stays in the header. Deep
  links `?status=` (Home's To do) and `?id=` (opens that shift). The
  shift dialog's "View sales" opens Sales history `?shift=<id>` with the
  note "Showing sales of <cashier>'s shift opened <date>" until Clear
  Filters; ADMIN Sale details links its shift (cashier · opened).
- A non-admin reads only their own sales in their current open shift
  (none without one; others 404), except that, with an open shift, a
  `saleNumber` search on `GET /sales` and `GET /sales/details/:id` also
  reach any cashier's sale within the 30-day reversal window (#526), with
  the usual cashier projection (lines, totals, tender, cashier name; never
  costs, payouts or approvers).
- Terminal binding (#509, owner decision 2026-11-27): a shift is bound to
  the browser that opened it. The client sends a stable per-browser id
  (`utils/terminal-id.ts`, localStorage `grocery_pos_terminal_v1`, shared
  by every cashier of that browser, kept on logout; not the offline
  per-cashier `terminalId` nor the label) in `TERMINAL_ID_HEADER`
  (`x-terminal-id`) on `/shifts`, `/sales` and `/offline` requests only.
  The server stores it as `Shift.terminalId` (never on the wire) and
  writes `POST /sales`, offline lease issuance and drawer movements with
  a `$or: [{terminalId}, {terminalId: {$exists: false}}]` filter plus
  `$set`, so a shift without one (opened before #509) binds to the first
  terminal that sells, leases or moves cash on it; concurrent first uses
  write-conflict and exactly one wins. Own close checks it in its
  transaction (an unbound shift closes anywhere). Another terminal gets
  409 `SHIFT_OTHER_TERMINAL` (`details.terminal` = label, message
  `shiftOtherTerminalMessage`); a missing/malformed id on those writes is
  400 `SHIFT_TERMINAL_REQUIRED` (reload). Idempotent sale and drawer
  replays, offline uploads of already-collected cash, reads, ADMIN
  force-close, ADMIN reversals (with or without `payoutShiftId`) and
  GCash-only reversals are unaffected; a SELLER's own cash-paying
  void/refund is bound like a drawer movement (owner decision
  2026-11-27; cross-terminal refunds are #526). The view field
  `onThisTerminal` drives the seller dashboard notice (owner wording) and
  hides Go to register/End shift; the register redirects to the dashboard
  and no offline lease is prepared there. Clearing site data, a Guest/Incognito window or
  another Chrome profile gives the PC a new id, so a shift open there then
  needs an ADMIN force-close (RECOVERY.md, terminal README.txt).

**Errors** (#8)

- Error bodies are `{statusCode, error, message, timestamp, path, details,
requestId}`. A 5xx never carries details or internals.
- `runInTransaction` classifies DB errors: a duplicate key is 400
  `DB_DUPLICATE_KEY` with field names only, a validation failure is 400
  `DB_VALIDATION_ERROR`, and AppErrors pass through. An HttpException keeps its
  status, with a matching code.
- `X-Request-Id` is on every response and exposed via CORS. A 5xx is logged
  at error level with its stack; a 4xx is one warn line. The access log
  (`TimingMiddleware`) prints the path without the query string, plus the id.

**Wire contracts** (#27)

- Every response body has a type in contracts: `src/wire/` (sales,
  catalog/stock, users/auth, dashboard, shift wrappers), the shift views in
  `shift.ts`, `AppErrorResponse` (`error: ErrorCode`) and `Paginated<T>`.
  Ids and dates are strings; money is centavos; the ADMIN-only dashboard
  fields are optional.
- Each has a `*_SHAPE` (`WireShape<T>`: every key, required/optional,
  compiler-checked). Controllers declare the wire type as their return
  type via `asJson` (`common/wire.ts`); services type `.lean()`/populate
  reads with `*Doc` types.
- Drift: `test/db/wire.db-spec.ts` checks real responses, every nested
  object and every array element, against the shapes (`wireShapeDiff`,
  `__v` ignored), plus value kinds by key name (`_id` an id string,
  timestamps ISO, money integers) and populated-vs-id refs per route.
  Unit specs check the receipt, Z-read, dashboard and error body. A new or
  renamed response field goes in the contract type and its shape.
- No response carries a sale's `idempotencyKey` or `requestHash`
  (`INTERNAL_SALE_FIELDS`, projected out of `GET /sales`, the dashboard's
  `recentSales` and the void/refund answer); the server keeps them for
  replays.
- Client: `api.get<T>` with contract types, no `any`, no eslint-disable.
  `no-explicit-any` and the `no-unsafe-*`/`no-redundant-type-constituents`
  rules are errors. Shared types live in `.ts` files, never exported from
  `.vue`. `BaseTable` is generic over its rows.
- Client errors: `apiErrorCode`/`apiErrorBody` in `utils/api-error.ts`
  return the typed `ErrorCode`; branch on it when the reason matters.
  Session handling still keys on the 401 status (every `AUTH_*` is a 401).
- `GET /users` validates with the user module's `GetUsersDto` (renamed
  from its `GetAllDto` in #27, same rules: name ≤ `USERNAME`, no `EAN`);
  `user.e2e.spec.ts` pins it.
- Request bodies (#90) are contract types too, in `src/wire/requests.ts`
  (`SaleRequest`, `RestockRequest`, `LoginRequest`, …; `Tender` and
  `DiscountInput` stay where they were). Each body DTO and nested DTO
  `implements` its type, and `common/request-contracts.spec.ts` fails
  `tsc` on a key, or a required key, on one side only. The client's
  `payloads.ts` mappers return them and other bodies use `satisfies`; the
  client defines no request types of its own. Product edit requests share
  `UpdateProductsRequest` and nested types too (#38).
- Contracts' relative imports end in `.js`; the build fails otherwise, so
  plain Node can load the ESM build.

**Text** (#15)

- There's no sanitising pipe. Text is stored as typed, and Vue escapes it on
  render. Every body string field needs a trim `@Transform` (the walker in
  `validation.pipe.spec.ts` enforces it); password fields get none.
- Legacy entity-encoded data is fixed by the one-off
  `pnpm migrate:decode-entities` (README deploy notes).

**Barcodes and search** (#14)

- Barcodes are EAN-13, UPC-A or EAN-8 with a valid check digit, stored as
  scanned; the rules are in contracts `barcode.ts`. Typed codes in the
  generated 200… range are refused.
- A restock line needs exactly one of `newProduct` or `product`.
- Scanners outside the register (#214, owner decisions 2026-11-10) are
  keyboard wedges only, no camera. The Catalogue search (#581): a
  barcode-shaped term (`isBarcode`, check digit not enforced) + Enter
  opens its exact product, archived too, via
  `GET /products/:EAN?includeArchived=true` (same roles; without the flag
  an archived product is still refused) (the product panel, #582), else
  the normal search.
  Restock, adjustments, stock counts and the DRAFT PO editor capture scans
  page-wide with `useBarcodeCapture` (digits at most 200 ms apart + Enter,
  generous for slow Bluetooth wedges; not in
  text/number/select fields, IME, key repeats or while a modal is open).
  Restock/adjustment scans open the add dialog as a new line (archived is
  refused; an unknown restock code opens a new product only if
  `barcodeError` passes). The PO applies scans in order: a product not on
  the order opens its Add product dialog with it picked (#284), a repeat
  is +1 piece and a measured unit focuses its line's quantity; a scan
  while the dialog is open is ignored. Counts focus the first uncounted
  matching line. Never mounted on the register.
- Name search is "contains" and barcode search is prefix, via
  `common/utils/regex.ts` and `product/product-search.ts`.
- Product names are stored and shown in UPPERCASE (#443, owner decision
  2026-11-22, replacing `lowercase: true`): contracts `normalizeProductName`
  (trim + uppercase) in the schema (`uppercase: true`), the DTOs'
  `TrimUppercase` and the client dialogs, so uniqueness and search key on
  it and a search is case-insensitive. Existing names: cloud
  `migrate:uppercase-product-names` (dry run/`--apply`), single-PC data
  version 2 `uppercase-product-names` (preflight `check`); both refuse
  case collisions before any write. Historical snapshots aren't rewritten.
- Product name characters (#483, owner decision 2026-11-24): letters (any
  script, ñ/accents, combining marks), digits 0-9, spaces and
  `. , - & ' / ( ) %`; no emoji or other symbols. Contracts
  `PRODUCT_NAME_PATTERN` backs `@IsProductName` (create, restock
  `newProduct`, edit) and the client's `productNameError`; message
  `PRODUCT_NAME_CHARACTERS_MESSAGE`. Search DTOs are unchanged. Existing
  names are never rewritten and still display. `normalizeProductName`
  also turns curly ‘ ’ into `'` and U+00A0 into a space (schema setter,
  DTOs, client), and stored names are judged in that normalized form, so a
  legacy `Mama’s` isn't reported (any edit stores `MAMA'S`): Edit Product sends the name
  only when changed, so a legacy one saves, and a rename must pass. Cloud
  `check:product-name-characters` lists offenders as `EAN – NAME
(archived)` with fix steps (read-only, exit 1 only for active ones);
  single-PC upgrades run the always-run `DATA_CHECKS` preflight (no
  data-version bump): active offenders refuse, archived ones only warn
  (owner decision 2026-11-24).
- `Inventory.updatedBy` means the last writer.

**Reporting** (#16)

- Every paginated query caps `limit` at `PAGINATION.LIMIT_MAX` (100). Every
  body list has an `@ArrayMaxSize` from `BATCH_LIMITS` (200 lines per sale,
  restock, adjustment or product batch; 50 users). `limits.spec.ts` walks the
  controllers and enforces both.
- User-facing totals use `countDocuments`, never `estimatedDocumentCount`.
- Low stock is any active product at or below its own reorder level, including
  zero and negative stock (#40, owner decision 2026-11-05). The matching dashboard
  tile and reorder list share this predicate; out-of-stock (`stock ≤ 0`) may overlap.
  Both ignore archived products and orphan inventory rows. Every dashboard role
  sees stock counts; only inventory roles can follow the list link.
- Home's To do (#583) comes first: `GET /dashboard` adds
  `countsAwaitingApproval` (SUBMITTED counts, ADMIN), `countsInProgress`
  (OPEN, ADJUSTER/ADMIN), `purchaseOrdersAwaitingDelivery` (SENT +
  PARTIALLY_RECEIVED) and `purchaseOrderDrafts` (RESTOCKER/ADMIN) and
  `openShifts` (ADMIN), each `countDocuments` on a status index, absent
  for other roles (`todoAccess`). One row per count above zero, linked
  (`canOpenRoute`) to Counts/Purchase orders/Shifts `?status=` (PO
  awaiting delivery links Sent); none: "Nothing waiting for you". Purchase
  orders take `?status=` and keep it in step with the chips.
- `GET /sales` takes `cashier` and `dateFrom`/`dateTo`. For ADMIN they filter
  everything. For anyone else they only narrow the own-open-shift scope, and
  naming another cashier returns nothing, except in a `saleNumber`
  lookup within the 30-day reversal window (#526). `shift` (#586) is
  ADMIN only: from anyone else it returns nothing (owner decision
  2026-12-02). Sales are indexed on `{createdAt}`,
  `{cashier, createdAt}` and `{shift, createdAt}`.
- `startOfDayInZone` returns the first of two repeated midnights on a
  fall-back day (Amman 2021-10-29), searching back up to 3h.

**Sales reports** (#44, owner decision 2026-11-05)

- ADMIN-only JSON/CSV reports use event-date accounting: original sale occurrence
  (`soldAt`, else `createdAt`) for gross/discount/COGS, `reversal.at` for later
  void/refund net and original COGS. Do not restate prior sale dates. Existing
  dashboard original-sale-day exclusion remains visibly distinguished.
- Store-calendar inclusive ranges cap at 366 days. Presets use server-provided
  timezone/today; weeks start Monday. A preset applies at once; manual date
  and Group by/Cashier/Payment/Category changes wait for Run report. Clear
  Filters (after Run report, at the end of the compact row, #254) resets to
  Today with day grouping (#215). Cashier/Payment/Category sit in the
  Filters dialog. Group by day/product/category/cashier/payment
  type; SPLIT is a group, not allocated tenders. Mixed quantities stay per unit.
- Allocate sale-level discounts by exact largest-remainder cents, stable detail
  order, before product/category filtering. Group transaction counts can overlap;
  report totals count each event once. Category assignment is current, archived
  category names remain readable, and uncategorized has a stable bucket.
- COGS uses original private latest-receipt snapshots and quantityAmount. Zero is
  known, absence/null unknown; corrupt costs fail. Missing costs never become zero
  or a complete gross-margin claim. Show known/unknown event-line coverage and
  known-cost portion alongside nullable complete margin.
- Original Z-reads remain immutable; reports identify original charges, reversal
  events, prior-period reversals and late offline occurrences for reconciliation
  with original shifts, drawer payouts and closing addenda. Do not falsely claim
  calendar event totals equal unadjusted immutable closing snapshots.
- Match indexed occurrence/reversal dates before lookups and use a cursor with
  bounded group memory. Reject >10,000 groups instead of truncating. CSV has BOM,
  ISO day keys, plain exact peso decimals and formula-safe user text; numeric
  negative money stays numeric. ADMIN permissions apply to all report endpoints.
- Sales history adds payment/category/full-or-eight-suffix sale-number filters,
  preserving seller own-open-shift scoping. Suffix collisions return all matches;
  details show full IDs. Requests page/retry on applied, not unsearched, filters.

**Access**

- An expired or invalid JWT gets 401, and every `AUTH_*` code maps to 401. Routes
  are `@Public()` (login, refresh, logout, health) or declare `@Roles(...)`.
  `route-roles.spec.ts` forbids an empty `@Roles()`.
- USER_MANAGER may manage users whose roles are all SELLER, ADJUSTER or RESTOCKER
  (`MANAGEABLE_ROLES`). Only ADMIN may touch ADMIN or USER_MANAGER accounts or
  reset other users' passwords. Nobody may change their own roles. The last
  active ADMIN can't be removed.
- A USER_MANAGER may rename themselves but not deactivate themselves (403
  `USER_SELF_DEACTIVATE`); the Users editor disables their own Active box.
  An ADMIN may deactivate themselves unless they are the last active ADMIN
  (`USER_LAST_ADMIN`) (#61).
- The Users editor renames whoever it opens for (#106): an ADMIN anyone, a
  USER_MANAGER themselves and the users they manage, as the API allows. The
  name is trimmed and lowercased as the API stores it, length-checked on
  that (`USERNAME`), sent only when it changed, and confirmed first
  ("They/You will log in as …"). A taken name (`DB_DUPLICATE_KEY` naming
  `name`) is inline. A rename revokes no session. A self-rename shows the
  new name at once, then `authStore.renameSelf` refreshes the session
  through axios's single-flight `refreshSession` (the token carries the
  new name) and re-reads the profile; a failed refresh keeps the new name.
  Another user's token keeps the old name until it refreshes.
- `RoleGuard` fails closed: a non-`@Public()` route whose `@Roles` is
  missing or empty is 403 for everyone. `route-roles.spec.ts` finds the
  controllers by walking `AppModule`'s module metadata
  (`common/testing/app-routes.ts`, inherited handlers included) and fails
  on such a route (#61).
- ADMIN passes every `@Roles(...)` check except on `@RequireOwnRole(...)`
  routes, where only the listed roles themselves count (#84): `POST /sales`
  and the cashier's own shift routes (open, current, drawer, close,
  last-closed) need SELLER itself, matching the client's `sellerOnly`.
  Force-close, the admin sales/shift views and dashboard money stay ADMIN-only.
  Void/refund also allow SELLER for their own current-shift sales, with approval
  enforced inside the monetary transaction (#34). Contracts `PERMISSIONS` marks those rows `ownRoleOnly`,
  and `role-permissions.spec.ts` checks it against the metadata.
- Dashboard money and today's sales count are ADMIN-only and stripped on the
  server (#213). Total Products counts active products. A cashier sees only
  their own sales. Price changes are ADMIN-only.
- Only RESTOCKER (and ADMIN) add or edit products (`POST /products/bulk`,
  `GET /products/ensureValid`, `PATCH /products`); ADJUSTER keeps stock
  adjustments and product lookup (#83).
- Step-up re-auth (#310, owner decision 2026-11-12): creating any user,
  resetting another user's password, an actual role change (compared with
  the stored roles), an actual deactivation or reactivation (#521, owner decision
  2026-11-27) and setting/resetting/removing a manager PIN need the actor's own password re-entered via
  `POST /auth/reauth` (any signed-in role, the password-change rate
  limits, 204). It records a `StepUp` `{user, sid, expiresAt}` (TTL index)
  valid `STEP_UP_TTL_S` (5 min) from the re-auth, never extended. Guarded
  writes call `StepUpService.assertLive` inside their transaction, which
  also requires the session's refresh-token family to exist; otherwise
  403 `USER_REAUTH_REQUIRED` (never a 401). Renames, unchanged roles and
  an unchanged `isActive` are unguarded; a bulk PATCH is guarded
  if any entry is. A token without `sid` can't step up (403 FORBIDDEN, log
  in again). Logout and every `revokeAllForUser(s)` delete the step-ups. A
  wrong password is 403 `USER_WRONG_PASSWORD`. Client: `useReauth()`
  (`withReauth(run)`) + `ReauthDialog` ("Confirm it's you", "Your
  password") retry the save once after success; Cancel saves nothing and
  keeps the edit dialog. Used by Add/Edit User and `SetManagerPinDialog`.
- Deactivating a user, changing their roles, or resetting or changing a password
  revokes that user's sessions. Revocation is immediate (#480): the JWT
  strategy's `SessionLivenessService` refuses (401 `AUTH_INVALID_TOKEN`) an
  unknown or inactive user, or a `sid` without a live refresh token, on every
  request; `POST /sales` also refuses a deactivated requester inside its
  transaction (`assertActiveRequester` writes the active user row, so a
  concurrent deactivation conflicts). An open shift stays for an ADMIN to
  force-close. The DB suite's `bootDbApp` skips the check for callers without
  a user row or with the default `sid` unless `{ realSessions: true }`. Login is rate-limited, and all login failures
  return one generic 401. Passwords are at least 8 characters.
- Login issues its session in one transaction (#373): `lockVerifiedUser`
  writes the user row (`overrideApprovalLock`) only while it is active and
  still has the verified `passwordHash`, then the refresh token and the
  `AUTH_LOGIN` entry are stored. A password change or deactivation committed
  first makes the login the generic 401 (a role change gives it the new
  roles); one committed after revokes the new session. A transaction
  retry never repeats argon2 work: everything hashes outside it, and a
  create or reset only after passing its authorization once.
- Account changes are ordered against the end of their author's access
  (#374). `POST`/`PATCH /users` lock the actor's row first
  (`UserService.lockActor`, `overrideApprovalLock`), then check stored
  state, session and step-up in that transaction; with passwords they
  authorize, hash with nothing locked, then authorize again. Deactivation,
  role and password changes, logout and re-auth write the same row. So a
  completed logout or revocation also cancels account changes still in
  flight (users, own password, manager PINs): 403 `FORBIDDEN` when the
  actor may no longer manage users, else 401 `AUTH_INVALID_TOKEN` (403 for
  a PIN). Other ADMIN writes keep only the per-request check.
- The sessions and step-ups an account change revokes are deleted in its own
  transaction (`revokeAllForUser(s)` take its `session`), so it never
  commits without them. Refresh rotation is one transaction too: deleting
  the old token conflicts with a revocation or logout, so no new token
  survives either. A logout sent with the refresh cookie rotated last ends
  the session too (#708); one with an older cookie finds no session and
  ends nothing. Re-auth locks the verified credential like login.
- An ADMIN's reset of another user's password is temporary (#361, owner
  decision 2026-11-14): it sets `mustChangePassword`, so that user gets
  the same restriction and required change dialog at next login as the
  bootstrap ADMIN. Their own change clears it.

**Manager approvals** (#34)

- Manager credentials are a username plus exactly six decimal PIN digits,
  with leading zeroes preserved. Only an ADMIN can set/reset/remove a PIN,
  from the Users list. PIN hashes and versions are never returned to clients.
- Every discount requires an ADMIN PIN. ADMIN or SUPERVISOR may approve a
  reversal. SUPERVISOR adds approval authority only, no selling, dashboard or
  user-management access; combine it with another role for app access.
- The cashier stays logged in. The modal issues a signed 60-second approval,
  bound to the requesting session, action and exact monetary context. Tokens
  live in memory only. MongoDB consumes the grant in the same transaction as
  the sale/reversal, so rollback restores it and concurrent uses cannot both
  succeed. An idempotent checkout replay needs no new approval.
- A SELLER's reversal approval covers any cashier's sale within the 30-day
  window (#526) and needs the requester's open shift (409 `SHIFT_NOT_OPEN`
  before the PIN); the context still binds the exact sale and amounts.
- Current requester/approver roles and activation are checked inside the
  transaction. PIN reset/removal, role/activation edits and password changes
  invalidate pending approvals. Every approved action records the manager's
  `approvedBy`; ADMIN can inspect these actions in the Audit Log (#46).
- Unsold basket edits remain normal register actions. Partial/per-line refunds
  remain deferred. The original configurable discount threshold proposal is
  superseded by the owner's all-discounts-admin decision for now.

**Sensitive-action audit log** (#46, owner decision 2026-11-05)

- ADMIN alone reads `/audit` and the Audit Log screen. USER_MANAGER has no audit
  access. Pagination and actor/action/store-day filters are validated; the UI
  pages and retries applied filters and ignores stale responses after access changes.
- No automatic deletion or TTL is configured initially. Future retention or archive
  work requires an owner decision; this feature adds no archive/export/delete action.
- Explicit service calls record user creation/name/roles/activation/password/PIN
  changes, product price changes, discounts, voids/refunds, shift open/close/force-close,
  cash in/drop, purchase-order create/edit/send/cancel/receive (#123),
  handled successful/failed credential logins, and step-up re-auths
  (`AUTH_REAUTH`/`AUTH_REAUTH_FAILED`, actor and target the user, `name`
  only, never the password, #310), and single-PC database restores
  (`SYSTEM.DATABASE_RESTORED`, actor null, written by `restore.mjs` after the
  restore so it survives; backup id/time, safety backup, overrides, #363).
  Replays do not
  duplicate completed-sale events. Existing history is not backfilled or invented.
- Where state is transactional, the audit entry shares that transaction; opening
  shifts, drawer movements and own-password writes also use a transaction so an
  audit failure cannot leave those state changes unaudited. Index initialization is
  awaited at startup. Failed/throttled requests that never reach credential checking
  are not successful business changes; credential failures retain generic responses.
- Before/after fields are positively allowlisted per action. Password/PIN changes
  record only boolean facts, never values, hashes, session IDs, tokens, cookies,
  raw documents or request bodies. Actor names are signed-request snapshots;
  unknown login actors remain null, with only bounded attempted username text.
- Request metadata contains only bounded user-agent and Express-resolved client IP,
  honoring existing deployed trust-proxy configuration. It never retains headers
  or credential bodies. Manager approval identity is separate from the acting user.
- Append-only guards reject model/document update, delete, replace, save-existing
  and bulk-write operations. This is application/model-level immutability, not
  protection against a privileged direct MongoDB administrator.

**First administrator** (#361, owner decisions 2026-11-14)

- A fresh installation's first account comes only from the compiled
  operator command `dist/bootstrap/initial-admin.cli.js` (`src/bootstrap/`),
  never an HTTP route or `seed.ts`. It creates one active ADMIN-only user
  (no SELLER, no PIN), the `systembootstrap` marker and an allowlisted
  `SYSTEM.INITIAL_ADMIN_CREATED` audit entry (actor null, `source`) in one
  transaction; any existing marker or user refuses it unchanged.
- The password is a unique temporary one per store, read from a new
  generated file, an owner-only file or stdin; never an argument, printed
  or shared. `mustChangePassword` (user, JWT claim, optional profile field)
  limits the account to `@AllowPasswordChangePending()` routes (profile,
  own password change) with 403 `USER_PASSWORD_CHANGE_REQUIRED`; the change
  must differ (400 `USER_PASSWORD_UNCHANGED`) and clears the flag. The
  client keeps the account on Login with the required change dialog
  (wording owner-approved). An ADMIN password reset sets the same flag.
- `--password-stdin` refuses a terminal (it would echo). On Windows the
  file mode does nothing: the command warns, and keeping the file in an
  installer-restricted directory is a #362 packaging requirement. Errors
  redact `DATABASE_URL` and any `mongodb(+srv)://` credentials.

**Sessions** (#21)

- A session lasts `REFRESH_EXPIRY_S` (7 days in `.env.example`) from login,
  fixed; refresh-token rotation keeps that expiry. The refresh and marker cookies expire with the session, and
  the access token is capped at the session end.
- Cross-site requests (#375): `useRequestOrigin`
  (`common/request-origin.ts`, first in `useBodyParsers`, before parsers,
  guards and rate limits; every APP_ENV but single-pc, where
  `useLocalAccess` does it) guards every method but GET/HEAD/OPTIONS, so a
  GET must never change business or session state (`GET /offline/catalog`
  only appends cost evidence). An `Origin` must equal FRONTEND_URL's
  exactly (sibling subdomains and `null` are refused); without one, a
  `Sec-Fetch-Site` other than `same-origin` is refused; with neither it is
  a non-browser client and allowed. Refusal: 403 `FORBIDDEN`, no cookies,
  no audit entry, no login attempt spent. Only `POST /v1/csp-report` is
  exempt. The API parses JSON only (no urlencoded parser). main.ts and the
  DB suite share `configureHttpApp` (`common/http-app.ts`). Browser
  regression, not a gate: `scripts/cross-site-login.mjs`. CORS
  (`common/cors.ts`) must list every method a route uses, or the browser
  never sends it (DELETE, #685); `cors.spec.ts` walks the routes.
- The axios refresh accepts any 2xx, has a timeout, and marks queued
  requests `_retry`. Only a 401 from refresh logs out; a timeout or 5xx
  doesn't.
- Tabs of one browser refresh one at a time (#696, `utils/session-renewal.ts`):
  a Web Lock around the refresh, and a random id in localStorage
  (`grocery_pos_session_renewal_v1`) that changes with each success. A
  request refused under an older id than the current one is only sent
  again, once; a second 401 refreshes. A self-rename always refreshes. A lock
  held longer than the API timeout plus 1 s, or no Locks API, refreshes
  without it.
- Lost refresh answers (#708): rotation deletes the old token and stores its
  id on the successor (`previous`, `previousUntil`). For
  `REFRESH_REPEAT_GRACE_S` (30 s from the rotation, never past the session
  end) a refresh with the old cookie is answered with that same successor:
  read-only, no new token, same `sid` and end. It is 401 once the successor
  is rotated, revoked or logged out; an own password change (which keeps
  the session) ends a grace already running. Two parallel refreshes thus
  share one new token; so could a stolen copy that keeps refreshing within
  30 s of each rotation, until logout, revocation or the session end.
- Login errors are chosen by status only (`login-error.ts`): 400/401 the
  generic message, 429 "try again in…", network/5xx "can't reach the
  server". The login page has no Remember me, Privacy or Terms; a forgotten
  password is "ask an admin to reset it". Its logo is the app header's
  storefront (lucide `Store`, #728).
- Change password (#88) is in the profile menu of both layouts
  (`UserProfileMenu`, `ChangePasswordDialog`). A wrong current password
  (`USER_WRONG_PASSWORD`, a 403) is inline; a success logs out through
  `requestLogout(notice)`, so a draft page may ask, and Login shows a
  success toast, never "Please log in to continue".
- The UI says "Log in" and "Log out", never "Sign in/out"
  (`layout-drift.spec.ts`). The login fields have visible "Username" and
  "Password" labels tied by `for`/`id`; the placeholders stay as hints
  (#85).

**Client payloads and errors** (#33, #18)

- The `utils/payloads.ts` mappers send exactly the DTO fields.
- `utils/api-error.ts` (`apiErrorMessages`/`apiErrorText`) is the one way to
  read an API error.
- Server failures of user actions are toasts; field validation is inline;
  list and dashboard load failures are an inline error with Retry via
  `useListFetch` (BaseTable `error`/`@retry`), and only the latest load
  writes.
- While any modal is open (`anyModalOpen`) the toast stack sits at the top,
  centred (top-right stays top-right from `sm`), clear of dialog footers; the toast × is 44px;
  the router's "no access" notice is an info toast (#423).
- Error toasts stay until dismissed (`role=alert`); success/info close by
  themselves. The stack is capped at 5 and cleared when the session changes.
- The one exception: `queueMessage(color, text, { sticky: true })` keeps a
  success/info toast until dismissed, only for a notice that asks for a
  later action (the change-password "Stay" notice, #88).
- Save dialogs (including the Users dialogs) stay open until the save
  resolves.

**Forms** (#17)

- Field rules in `utils/rules.ts` mirror the API DTOs exactly, neither
  stricter nor looser. Forms validate on submit and show errors inline.
- Money is typed as text and parsed by `parsePesos`.
- A restock unit cost may be ₱0 (`NUMERIC_LIMITS.UNIT_COST_MIN`, DTO and
  schemas alike), never negative; saving asks "Record at ₱0 cost?" naming
  the ₱0 lines, and "Go back" keeps the drafts (#85). On Receive stock it
  is asked after the supplier check and before the Save receipt dialog
  (#584).
- `BaseInput` has `inheritAttrs: false`: attrs go on the `<input>`, class and
  style on the wrapper.
- Dialog footers (#282): `BaseModal`'s footer is right-aligned
  (`justify-end`), Cancel then the primary action, with no `flex-1`
  buttons, in every dialog using it (Restock Add and the PO receive dialog included); only Receipt and Z-read keep
  full-width `flex-1` buttons and DateRangeFilter its `ml-auto` Done.
  A submit or server error goes in `BaseModal`'s `error` prop (with
  `errorTestid`), a full-width `role=alert` danger row pinned in the
  footer above the buttons, height-capped so the body still scrolls
  (#321): Shift In/Out, Checkout, force-close, PO Receive and Pending
  offline cash sales use it. Field errors stay inline; toasts stay toasts.
- Product panel (#582): a Catalogue row click or a barcode + Enter opens
  one large `ProductPanel` modal (name as title; barcode, unit badge,
  status) with tabs Details, Stock history and, only for expiry-tracked
  products, Batches (`ProductBatches`: `GET /inventories/batches?product=`,
  the Expiring list's roles, no costs, 25 per page, Write off for
  adjusters). It opens on Details for RESTOCKER/ADMIN, on Stock history
  for anyone else (Details then read-only, no Save); the ⋯ menu has Stock
  history (that tab) and Archive/Restore. Details stays mounted, so tab
  switches keep its edits; closing with unsaved edits asks "Discard
  changes?" (Keep editing returns to Details); a successful save closes
  it. `EditProductDialog`/`StockHistory` take `embedded` for the panel.
- Edit Product (#282, the panel's Details tab) groups Details, Pricing
  (ADMIN only, the latest-receipt summary beside the price) and Stock
  planning; the panel header shows barcode, unit badge (unit can't
  change) and status (display only; Archive/Restore stays in the row
  menu). Client checks are inline
  per field, and a taken name (`isDuplicateName` in `utils/api-error.ts`,
  shared with the Users editor) shows "A product with this name already
  exists" under the name; other failures are toasts. The expiry box is
  disabled ("Only at zero stock") while the integrity check reports
  nonzero stock; batch history isn't visible to the client, so the
  server stays the final check. An ⓘ sits 4px after its label
  (`-ml-3.5` after `gap-1`, `-ml-3` in table headers).
- The product combobox binds a snapshot taken at pick time; toggling "new
  product" clears it. Product search goes through `useProductMatches`
  (debounced, out-of-order answers dropped).

**Draft screens** (#19)

- Draft rows are keyed by a page-local `draftId` (a counter, never sent),
  via `useDraftList`.
- `ConfirmDialog` + `useConfirm()` confirm Clear and leaving with drafts
  (`useUnsavedDraftsGuard`). `beforeunload` is registered only while drafts
  exist. Every `ConfirmDialog` (Void Ticket and parked "Discard this
  ticket?" included) focuses the safe choice first; ←/→ and ↑/↓ move the
  focus between its buttons, no wrap (#644).
- Log out (`authStore.requestLogout`) navigates to Login first, so a draft
  page asks "Log out and discard?"; "Stay" keeps the drafts and the
  session. A forced logout (the session already ended) never asks.
- While a save is in flight, navigation is held with an info toast, no
  prompt. Products Save All submits once; empty restock/adjustment lists
  are refused.
- In `BaseModal`, only the topmost modal answers Escape, and the scroll
  lock is ref-counted.

**Admin sections** (#580, tracking #587, owner decisions 2026-12-02)

- The admin sidebar has six entries and no group headings: Home
  (Dashboard), Sales, Products, Purchasing, Stock corrections, Admin
  (`router/sections.ts`, `ADMIN_SECTIONS`). An entry shows when the viewer
  can open one of its tabs (`canOpenRoute`). The low-stock count badge
  and its Retry line sit on Products; there is no Low Stock entry.
- Each section is a parent route (`/admin/sales`, `/admin/products`,
  `/admin/purchasing`, `/admin/stock-corrections`, `/admin/manage`)
  rendering `views/User/SectionPage.vue`: the section h1, its header
  actions, a `<nav aria-label="<Section> pages">` of real 44px tab links
  (`aria-current="page"`, scrolling below `sm`, never a tablist; hidden
  with one visible tab) and the tab. The bare path goes to the first tab
  the viewer can open, query kept. Tabs keep their route names, titles
  (browser tab) and summaries; a PageFrame inside a section (`IN_SECTION`)
  shows no h1, only the summary, a title it passes (as an h2) and actions.
- Tabs: Sales (Sales, Shifts, Reports); Products (Catalogue, Expiring,
  Categories, #581); Purchasing (Purchase orders, Receipts, Suppliers); Stock
  corrections (Counts, Adjustments); Admin (Users, Store settings, Audit
  log). Add pages (`Products/Add`, `Restocks/Add`, `Adjustments/Add`) have
  `meta.tab`: the parent tab shows as current, with a "Back to <tab>" link.
- Header actions, per role: Add products; Receive stock, New purchase
  order (`PurchaseOrders?new=1`); New count (`StockCounts?new=1`, focuses
  the start form), Adjust stock. Tab pages don't repeat them. Labels:
  "Receipts", "Receive stock", "Adjustments", "Products", "Add products".
- Phones (#729, owner decision 2026-12-23): below `sm` the title has its own
  line and the header's buttons sit under it, two equal ones to a row and a
  lone or odd last one full width; a label wider than its half wraps the
  pair to full-width rows. One rule, `HEADER_ROW`/`HEADER_ACTIONS`
  (`page-primitives.ts`), for sections and tab pages; never per page.
- Old addresses (`/admin/inventories`, `/admin/restocks`, `/admin/users`,
  …, the old sales list `/admin/sales` → `/admin/sales/history`) redirect
  with their query strings (`router.spec.ts`).
- PR screenshots come from `scripts/screenshots.mjs` (root dev dependency
  `playwright`, headless Chromium from `~/.cache/ms-playwright`, never
  downloaded in CI; not a gate): `GPOS_USER`/`GPOS_PASSWORD` in the
  environment, paths as arguments, 1440/768/375px by default.

**List views** (#20)

- Paged lists use `useListPaging`: a page change loads once, a page-size
  change goes back to page 1, and `search()` (filter change, Enter, Search
  button, Clear Filters) goes to page 1 with a single load.
- Every paged API list sorts on a total order: a unique last key, usually
  `_id` in the direction of the date (#695), else paging repeats and skips
  rows with equal keys. Receipt and adjustment indexes end in it too.
- Text searches run on Enter, a Search button or clearing the box (×).
  No search-as-you-type: the Catalogue dims its rows with "Tap Search or
  press Enter to update the list." while the typed text differs from the
  applied search (#635), and its empty state (shared `EmptyState`, as on
  Expiring) offers Clear filters.
  Select and date filters apply on change. `BaseSelect`'s opt-in
  `allLabel` adds an "All" option that maps to `null`.
- Filter bars (#215): `FilterBar` is one inline, wrapping row: the search
  box with its Search button, the filters, then Clear Filters at the end
  (no Filters toggle, panel or chips). Clear is enabled only while a filter
  is entered, applied, a date preset or a deep link (Restock `?source=`,
  `?purchaseOrder=`, `?supplier=` and `?details=`, Adjustments `?source=`
  and `?details=` (#583: that one record, its details opened once it
  loads), Catalogue `?lowStock=` and
  `?outOfStock=`), and clears those too. A deep link shows
  a muted line above the table (`data-testid="deep-link-note"`), e.g.
  "Showing receipts for PO-…" (owner-default assumption, reversible).
  Purchase orders and Users have no Clear button. In the labelled row each
  slotted input or select stops at `max-w-64` (16rem) and the search box is
  uncapped; a `SegmentedFilter` (`data-segmented`) is exempt and wraps from `sm`; below `sm` its chips stay on one sideways-scrolling row (#631)
  (#261). Purchase orders filter status with `SegmentedFilter` chips (All ·
  Draft · Sent · Partially received · Received · Cancelled, labels from
  `STATUS_LABELS`, "All" is `''` and sends no status) inside the card,
  with no FilterBar; a tap applies on page 1 with one load. Stock counts
  do the same (All · Open · Submitted · Approved · Cancelled, labels from
  `STOCK_COUNT_STATUS`), plus `?status=` (#585). Draft pages' add-line
  buttons: Add products "Add product", Adjust stock "Add line" (#585).
- Compact filter rows (#254, owner decision 2026-11-11; supersedes #215's
  "no Filters toggle, panel or chips" on these screens): Sales, Adjustments,
  Restocks, Audit and Reports use `FilterBar compact`: one aligned row of
  44px controls (`COMPACT_HEIGHT` in `filter-bar.ts`) with no labels above
  them (aria-labels, placeholders and "All …" options name them): search +
  Search, one `DateRangeFilter`, the main filter (Sales Payment,
  Adjustments Adjusted By, Restocks Restocked By, Audit Action, Reports
  Group by), a "Filters · N" button (`more` slot, a BaseModal on the modal
  stack; N = the page's applied filters in it; omitted when the slot is
  empty: Sales Cashier/Category for ADMIN, Reports Cashier/Payment/Category),
  the `actions` slot (Reports' Run report), then Clear. Below `sm` the
  search has its own line. Other FilterBar screens keep the labelled row.
- Phones (#632, below `sm`, `SM_QUERY`): every FilterBar's Search is an
  icon button (sr-only "Search") beside the box, and Clear Filters shows
  only while `active`. The labelled row's filters (Catalogue) move into a
  "Filters · N" dialog (`filtersCount`, applied non-default filters); the
  compact row keeps its controls inline. From `sm` nothing changes.
- `DateRangeFilter` is a button naming the preset or range ("Today",
  "Nov 1 – Nov 11") that opens the presets and From/To in a dialog; it
  stays open after a pick (Done/Escape close it). Specs open it with
  `openDates()` / `openMoreFilters()` from `testing/form-dom.ts`.
- Dated lists (Sales, Restock, Adjustments, Audit) have a "Dates" preset
  select before From/To (`useDatePreset`, `Reports/presets.ts`): Today,
  Yesterday, This week, Last week, This month, Last month, Last 30 days,
  Custom; "All dates" (none) is the default. A pick reads the store date
  from `GET /settings/today` (every role, `StoreToday`), fills both dates
  and applies once on page 1; a manual edit switches to Custom; Clear
  resets it. Weeks start Monday.
- Requests read the last applied filters (`useAppliedFilters`, or the
  `applied` snapshot on restock/adjustment history), so paging, a page-size
  change and Retry never send typed-but-unsearched text.
- A reversed date range (`dateFrom` after `dateTo`) is a 400 from the
  restock, adjustment and sales GetAll DTOs (`@IsNotBefore('dateFrom')`).
  The client shows `dateRangeError` on the To field and keeps the last
  valid range; a user-select change still applies with it.
- BaseTable hides its pager while `error` is set.
- Restock and Adjustment Details (#260) open with a heading line. Restock
  shows the supplier and the grand total; Adjustment shows the description
  (a count approval as "Stock count 1A2B3C4D", linked for ADJUSTER/ADMIN)
  and the line count of an unsearched load. A muted meta line joined by
  "·" follows (invoice · PO link · restocker · date; adjuster · date).
  Empty values are left out (rows carry `undefined`; the history tables
  keep their placeholders); a legacy receipt shows muted "Unknown
  supplier"; the default `Purchase order PO-…` description is hidden. One
  compact "Search name or barcode" box (`productSearchParams`: up to 13
  digits is an `EAN` prefix, else `name`).
- Sale details clear before loading, and only the latest click's answer is
  shown. The user editor edits a copy of the row's roles, so Cancel changes
  nothing. Create validates name (trimmed), password and roles like
  `CreateFields`; a field's error clears when it is edited.
- Dashboard recent activity is sorted on raw timestamps, then cut to 7.
  A row links where the viewer may open the target (#583): a sale to
  `SalesHistory?saleNumber=&details=1`, a restock to `Restocks?details=`,
  an adjustment to `Adjustments?details=`. A count approval reads "Stock
  count 1A2B3C4D" here and in the Adjustments list too (`stockCountLabel`,
  display only, #710).
- Row actions (#311, owner decision 2026-11-12): a row with a destination
  opens by BaseTable `row-click` / `@click:row` (PO/Stock counts → the
  order/count, Suppliers/Categories/Users → Edit, Catalogue → the product
  panel (#582), Audit → the event); no
  open-only column or button (`RowOpenButton` is gone). A row the viewer
  can't open isn't clickable (`rowClickable`), and its ⋯ menu shows the
  item disabled with a `reason`. Everything else is one ⋯ `RowActions`
  menu (even for one item) in a right-aligned last column titled
  "Actions" (key `actions`), with only the viewer's items; a row with
  none shows no ⋯, and the column is dropped when no row has any (e.g. a
  RESTOCKER on Batches). Danger items keep their confirmations. Draft
  tables use `DraftRowActions` (pencil + trash) under a right-aligned
  "Actions" (PO draft lines: trash only, "Remove <product>"). The register
  ticket is separate. `layout-drift.spec.ts` refuses "Open"/"Details"/
  "History"/"Action" headers (Audit's `action` data column excepted) and a
  non-right-aligned `actions` column.
- Column help (#263): a `TableHeader` may carry `help` (text or
  `{term, meaning}[]`); BaseTable renders an ⓘ `InfoTooltip` (#258,
  popover top layer, "About {title}", 44px with `-my-3`) after the title
  in every column, right-aligned too (#272). An ⓘ always follows its
  label/title, never precedes it. Only non-obvious columns get help;
  a status, type or role column lists every value. Texts live in `.ts`
  modules beside the badge maps (`purchase-order.ts`, `sale-status.ts`,
  `inventory-help.ts`, `stock-count-help.ts`, `Reports/column-help.ts`,
  `views/User/list-help.ts`), built with `statusHelp`/`enumHelp` so a new
  value without a meaning fails to compile; `column-help.spec.ts` checks
  the lists. Help hides with its column; the Catalogue's Stock also
  explains the status badge shown under it. Specs read header titles with
  `headerText` (`testing/form-dom.ts`).
- Field help (#273): `BaseInput` takes `help` (and an optional
  `helpLabel`, default "About {label}"); the ⓘ sits after the label,
  outside it (so a click never focuses the input), with `-my-3`. Edit
  Product's Low stock at and Restock amount use the shared
  `INVENTORY_HELP.reorderLevel`/`reorderQuantity` texts.
- Page summaries (#262): every admin page shows a one-line summary under
  its title from the route's `meta.description` (a `queryTitle` may carry
  its own, e.g. Low stock), via `routeDescription` in PageFrame; at most
  110 characters, true for every role that opens the page. A
  `description` prop wins (the dashboards' greeting). Login, Page not
  found, the register and the dashboards' routes have none.

**Register (Phase 6)** (#22–#26)

- Keys (`useRegisterShortcuts`): F2 scan box, F4 the top line's
  quantity, F8 discount, F9 Tender & Charge. Sections (owner decisions
  2026-12-01): the scan box, the ticket and the tender panel; arrows stay
  inside the focused one, which shows a ring (`focus-within`). In a
  quantity ↑/↓ commit the typed value as Enter does (a refused or
  still-unweighed one keeps the focus), then go to the line above/below
  (selected, value selected, no wrap); the Ticket header shows an F4
  hint. In a PIECE quantity + / − (held keys repeat) commit the typed
  value, then add or take one piece; − stops at 1 (Delete removes);
  KG/G/L lines ignore both. The tender panel has no key of its own (F8 reaches it, owner
  decision); ↑/↓ there move between its enabled controls, no wrap; the discount
  choices are a 3-column grid with no "Discount:" label, and ←/→ step
  through them, ↑/↓ by row (off the top/bottom row to the control
  before/after; no wrap, Enter/Space apply). Escape in the discount
  (toggle, choices, amount, reason) drops it as None and focuses the
  scan box (closing the sheet below `lg`). An empty ₱ amount shows "Enter
  the discount amount, or pick None", so a disabled Tender & Charge has a
  reason on screen. The
  header buttons are no section (each has its Alt key). A "Keyboard shortcuts" dialog (#557)
  lists every register key in groups (Register, Ticket line / quantity,
  Matches, Payment, Transaction complete, Other), built from `REGISTER_KEYS`/`METHOD_KEYS` in
  `Sales/shortcuts-list.ts` (`shortcuts-list.spec.ts` fails on a missing
  key); the seller profile menu and Alt+K (every seller page) open it.
  F5 is never bound. Keys are off while a modal is open (except the
  register's own tender sheet and matches dialog #572, which an
  applicable key, the layout's Alt+M/Alt+K too via
  `uiStore.registerOverlay`, closes first). Occasional actions are Alt +
  letter (#556, owner decisions 2026-11-30; `REGISTER_KEYS` +
  `REGISTER_KEY_LABELS`, read by the shortcuts list #557): Alt+P park,
  Alt+R parked, Alt+V void (asks), Alt+U undo (while the bar shows),
  Alt+I Cash In, Alt+O Cash Drop, Alt+S End shift, Alt+M seller menu
  (every seller page: drawer below `lg`, else focus the current sidebar
  link), Alt+K shortcuts list. Matched on `event.code`; never Alt+D/E/F.
  They work from text fields, first press only, default prevented, and do
  nothing (not prevented) where the button wouldn't work. Each button has
  a `KeyHint` (hidden below `sm`) and `aria-keyshortcuts`. Over the
  tender sheet an applicable Alt key closes it first, as F2/F4 do.
  The seller dashboard (#642, owner decision 2026-12-08) focuses Go to
  register / Start shift the first time the shift is known (unless
  focus moved); Alt+G is that button, Alt+Z Last Z-read (`REGISTER_KEYS`,
  listed in the shortcuts list's "Seller dashboard" group); Alt+K works
  there via the layout.
  In Complete Payment (#324) the
  methods are a `radiogroup` (roving tabindex, ←/→ move and select, no
  wrap) and F1 Cash, F3 GCash, F6 Split work anywhere in the dialog
  (default prevented, `KeyHint` from `sm`, `aria-keyshortcuts`), focusing
  that method's field; ↓/↑ in the Cash or Split cash field step through
  its quick amounts from the field's value (no wrap, value selected) and
  the matching quick button is `aria-pressed`, so exact cash is ↓ Enter.
- Product matches (#322, #572, #576, owner decisions 2026-12-01): the
  matches are a `BaseModal` (`RegisterMatches`), never a grid under the
  scan box. The live search starts after an 80 ms pause
  (`MATCHES_PREFETCH_MS`); the dialog opens at `MATCHES_DELAY_MS` (250 ms,
  asserted > `SCAN_KEY_INTERVAL_MS`) once a match is back while the box
  has the focus, or on a typed (not scanned) Enter that leaves matches to
  pick from (replacing "N items match…"); never for a scanner burst
  (online or offline), while the ticket is locked, or under another
  modal/the tender sheet. No match opens nothing and shows an info note
  under the scan box (`No products match "<term>"`, not for bursts,
  cleared on the next key). Emptying its search field closes it and
  focuses the empty scan box. Its own search field
  shares the box's text (focused, caret at the end) and searches live
  through the same fetcher (offline too, stale answers dropped); Enter
  there adds the only match, else focuses the first; a burst typed there
  (`qty-burst.ts`) closes it and is a normal scan. ↓ from the field moves
  the real focus to the first match; the arrows move by visual direction
  over the rendered column count (`gridTemplateColumns`: 2 from `sm`, 1
  below, where ←/→ do nothing), never wrapping; ↑ from the top row goes
  back to the field. Enter/Space add the focused match. Listbox with
  roving `tabindex` and `aria-selected` following focus; the field is the
  combobox (the scan box no longer is). A pick closes it and focuses the
  new line's quantity (#549). Closing without a pick (Escape, ×, F2, or
  F4/F8/F9/Alt keys, which close it first and then act) empties the scan
  box and focuses it. Delete never removes a line from a match.
- Parked tickets and Pending offline cash sales (#562): each list is one
  Tab stop (`useRovingList`, roving `tabindex`), the first item focused
  on open; ↑/↓ move (no wrap), Enter resumes / reconciles (with no
  reason typed it focuses the reason field), Delete on a parked ticket
  asks to discard. Keys count on the item only, not its buttons/fields.
  Parked tickets (#643) have no Resume button: a click/tap on the ticket
  resumes it, a 44px trash icon (`tabindex="-1"`, "Discard <label>")
  asks to discard, and the dialog shows "Tap a ticket to resume it." (only while resuming
  is possible; a blocked ticket is dimmed) then "Enter: resume · Delete: discard
  · ↑/↓: choose"; the Alt+K list has a "Parked tickets" group.
- Escape in the scan box with text in it (not mid-IME) clears it as the
  × does, matches or not, the focus staying there (#645); an empty box
  leaves Escape alone. Listed in Alt+K ("Clear the scan box").
- Delete (#85) removes the focused ticket line, or, from the scan box
  while it is empty, the highlighted line (the one just scanned or
  selected; else the last line). With text in the box (or mid-IME
  composition) Delete edits the text. Both have the 5s Undo. Only the
  first press counts (a held key's repeats are ignored). Never while the
  tender sheet or a modal is on top, or from the discount. In a
  quantity field Delete removes that line (#549), first press only,
  with the 5s Undo.
- `BaseModal` is a labelled `role=dialog`; `modal-stack.ts` owns Escape
  (topmost only), the focus trap, `inert` background, scroll lock and focus
  return. The scan box takes the focus back after clicks and modals.
- A scanned miss (#545): a scanner burst (at least 8 digits, our choice as
  the shortest code is EAN-8, each `SCAN_KEY_INTERVAL_MS` apart, then Enter
  with its submit right after, `RegisterScanBox`) that finds nothing ("not
  found", "No item matching", or "Could not look up that code") selects the
  whole scan box text, so the next scan replaces it. Bursts from a quantity
  field (`qty-burst.ts`) and from the sale summary count as scans; the focus
  then moves to the scan box. A burst that is a valid barcode (check
  digit, `isScannedCode`) after typed text in the box drops that text and
  scans just the code (#576); an invalid one stays a scanned miss. A
  scan typed into an earlier scan's text or a whole valid barcode still in
  the box unedited (refused, missed or being looked up) replaces it even
  when a click dropped the selection, wherever the caret was (#694,
  `beforeinput`); once that text is edited by hand, the next scan may miss.
  A letter typed in a quantity field replaces it too. A
  typed miss keeps its text unselected; a
  scanned fragment with matches says "N items match…" and opens no
  matches dialog (#572).
- While a receipt shows, a scan starts the next sale with that item, and
  Enter is Next Sale (#640, owner decision 2026-12-08) except within
  300 ms of opening (a double or scanner-trailing Enter does nothing) or
  on a focused control (button, link, field) or under another modal;
  ↑/↓, Page Up/Down, Home/End scroll the summary.
  The shortcuts list has a "Transaction complete" group.
- Void Ticket asks first, with lines and units ("Void this ticket (2
  lines, 5 items)?", singular for 1). A removed line has a 5s Undo. Quantities are
  editable. There is no quantity multiplier (#550, owner decision
  2026-11-30, removing #323's `12*` prefix) and no Qty select: a `*` in
  the scan box is ordinary search text, and every add is 1.
- Every successful add (scan or match pick, Enter/Space in the matches
  too, offline as well) selects the new or incremented line and focuses
  its quantity with the value selected (#549, owner decision 2026-11-30,
  supersedes #421's scan-box rule); a slow lookup leaves text typed in the
  box, or a field moved to meanwhile, alone. In a quantity field digits
  replace it; Enter commits and returns to the scan box (Enter alone just
  returns); Escape drops the typed text and returns; Delete removes the
  line (5s Undo; Backspace edits); any other printable key (letters, `*`,
  space; not `.` on KG/L, not + / −) leaves the quantity unchanged and goes to the
  scan box with that key typed. F4 focuses the top line's quantity;
  a failed add moves no focus (except a scanned miss, #545). Digits show in the field at once
  (#548, owner decision 2026-11-30; `qty-burst.ts`). A run of a valid
  EAN-13/UPC-A/EAN-8 (check digit) at most 200 ms apart, then Enter, is
  a scan: the field goes back to its value from before the code's first
  digit (digits typed before it are kept and committed; a refused one
  keeps its error), and the code goes through the scan box's normal
  flow. The code may show for a moment; while a fast run of two or more
  digits is in progress, the field's inline error (and its block on
  Tender) waits until the run ends, and the next item's quantity takes the focus. Same code
  again is +1.
- Stock warning (#422, owner-unavailable assumption 2026-11-22,
  reversible): the register's scan/pick lookup sends `?withStock=true`, so
  `GET /products/:EAN` adds `stock` (sellable minor units: unexpired lots
  capped by the aggregate when tracked; absent without an inventory row);
  sellers thus see per-product stock there. A line added or raised above
  it shows a non-blocking amber warning under the scan box; the line is
  still added. Offline adds show none. The insufficient-stock 400 lists
  `InsufficientStockLine`s (netted per product, every short product) in
  `details`; the checkout error names them in display units.
- Low-stock hint (#482, owner decision 2026-11-24): register matches
  (`GET /products/matches?withStock=true` adds the sellable `stock`, one
  `$in` read via `sellableStocks`, and stored `reorderLevel`) and ticket
  lines show contracts `lowStockHint`: "Out of stock" at stock ≤ 0, else
  "Low stock (N left)" at or below `reorderLevelOf`, N in display units.
  It uses sellable stock (unexpired lots for tracked products), so it can
  differ from the dashboard's aggregate low-stock count. No stock (no
  inventory row) or offline shows none; Undo keeps a line's hint; lines
  reloaded from storage or resumed from a parked ticket show none until
  scanned again. #422's over-quantity warning is unchanged.
- Basket, discount and checkout attempt (`idempotencyKey`) are kept per
  cashier in localStorage `grocery_pos_cart_v1:<userId>`, so a reload
  retries the same key and can't double-charge. Cleared on sale, void and
  logout; synced across tabs.
- Quick cash is Exact plus up to 4 next round amounts (₱20/50/100/500/1000
  steps). SPLIT: GCash pays what the cash doesn't; cash covering the total
  is sent as CASH (`splitTender`).
- Sale summary (#328): the app issues no official receipts; BIR receipts
  are the store's responsibility (#48). The on-screen view (post-sale modal,
  Sale Details) is a "sale summary" whose paper always says "This is not an
  official receipt." (not configurable; `official-receipt-wording.spec.ts`
  refuses other "official receipt" text). It shows the sale's server time
  in the store timezone, sale number (last 8 of the id) plus the full id, a
  Change line for any cash tender (₱0 too), one "Discount" label. No print
  buttons or fake store details (store settings are #47; the settings field
  is "Sale summary footer"). Code/wire names (`Receipt`, `receiptFooter`)
  and restock/PO receipts are unchanged.
  Sale Details has "View sale summary" (#417): `ReceiptModal review` from
  the server sale and lines (`saleSummaryReceipt`), offline number, Close.
- The role guide is built from contracts `PERMISSIONS`; `role-permissions`
  (API) and `role-pages` (client) specs keep it in step. Since #580 it is
  the "What each role can do" dialog on Users (`Roles/RoleGuide.vue`); the
  `Roles` route name redirects to Users with `?roles=1`, which opens it.
- Denominations are unchanged. Shift In refuses a ₱0/empty float with an
  inline reason. `BillCountInput` counts on input, flags bad entries inline
  and reports them via `v-model:invalid`. Only its count fields are Tab
  stops (#558): − and + are `tabindex="-1"` (still 44px, clickable), and
  ↑/↓ in a field move to the previous/next denomination field (#647, no
  wrap, value selected); counting is typed or − / +.
- Toasts (#85): top-right in the admin layout from `sm`, bottom-centre below it (#631); bottom-center in the seller
  layout (`uiStore.toastPlacement`, set by `SellerLayout`). On the
  register (`uiStore.registerToast`, set by `Sell.vue`;
  `components/toast-placement.ts`) they sit at the bottom, centred on the
  measured ticket column (sidebar included), above the sticky Tender
  footer below `lg`, and above the Undo bar while it shows; while the
  tender sheet is open they move to the top (over the inert page behind
  the sheet). A short toast never covers the Undo bar or Tender & Charge, nor the
  scan box except behind an open sheet; it may cover the last ticket
  rows. A tall stack (several long messages), or a screen about 600px
  high or less, can also cover the scan box or the sheet.
  The stack is `w-max` under its max widths (#714), else a box centred by
  `left` gets only half the screen; a long word wraps inside the box, and
  only the toasts take presses, not the room beside or between them,
  except while a modal or the tender sheet is open: then the whole stack
  does, so a near miss of a × never closes the dialog behind it.
- Focus not obscured (#559): focusing a ticket line or quantity (F4,
  after an add, ↑/↓) scrolls it into view (`block: 'nearest'`). The
  ticket rows' wrapper (`overflow-x-auto`, the real vertical scroller;
  the card is `h-full`) ends with a spacer and has scroll padding of the
  same size, `useToastClearance` (`toast-clearance.ts`): how far the
  toast stack's top edge reaches into the scroller from below, plus 8px,
  at least 16px; a stack at the top (modal or tender sheet open) counts
  as none. It re-measures when toasts come or go, the Undo bar, a modal
  or the sheet shows or hides, the ticket gains or loses its first line,
  the stack resizes or the window does (any stack size up to the cap of
  5), and a focused row is revealed again when it grows.
- Below `sm` (#697) a ticket line is a stacked block (item and line total
  on top, quantity and trash under them; explicit table roles, headers
  `sr-only`), so nothing scrolls sideways. It can be taller than the
  scroller, so a revealed line also brings its focused control into view.
- Touch layout (#26): below `lg` (64rem, `useIsLarge`) the register has a
  sticky footer (total + Tender) that opens the tender panel as a sheet on
  the modal stack (`useTenderSheet`); the basket scrolls on its own. From
  `lg` the panel sits beside the ticket. With the sheet on top, F2/F4 close
  it and go to the ticket; F8/F9 open it first (F9 then opens the checkout).
- Below `sm` (#702, owner decision 2026-12-22) Park Ticket, Parked, Cash
  In, Cash Drop and End Shift are one 44px "Actions" menu
  (`RegisterActions`, a floating `BaseDropdown`) in the title row, with
  "Parked (N)" beside the shift badge; from `sm` they are the buttons. The
  `actions` list in `Sell.vue` is the one source of label, disabled rule
  and handler for buttons, items and Alt keys. A key typed with the menu
  open (a scan) goes to the scan box, never to an item. The strip, header,
  scan box, ticket, Undo bar and footer have tighter spacing there, so a
  whole line normally shows at 360x640 and 375x667, Undo bar included (not
  with e.g. a two-line name plus the stock warning), and the footer's
  Amount Due fits ₱9,999,999.99 at 320px.
- Page heights use `dvh`, never `h-screen`/`100vh` (#720; layouts, toasts,
  tender sheet; `layout-drift.spec.ts` checks all client source): on a phone
  100vh is the height without the address bar, so the bottom was hidden.
- On-screen keyboard (#721): it covers a phone's page without resizing it.
  While open, every `BaseModal` and the tender sheet follow
  `window.visualViewport` (`useVisibleArea`: height and `offsetTop`): the
  panel sits in the visible part, body scrolling, header and footer in view,
  the focused field scrolled back in; under 240px the whole panel scrolls.
  A pinch-zoom changes nothing. The register page does not react, so never
  `interactive-widget=resizes-content` (it hides the ticket's item name).
  The manager PIN is `autocomplete="one-time-code"`: no saved login for it.
- Crossing `lg` with the focus in the tender panel keeps it on the same
  control: shrinking opens the sheet, growing closes it without returning
  the focus to its opener.
- Seller sidebar (#161): the one seller navigation, on every seller page
  including the dashboard (no separate dashboard header), dark leaf like
  the admin sidebar (`focus-ring-inverse`, `UserProfileMenu tone="dark"`).
  From `lg` it starts expanded; collapsed/expanded is kept
  in localStorage `grocery_pos_sidebar_v1:<userId>` (the only preference
  there; storage errors fall back to expanded). The rail's expand icon
  also shows on `group-focus-visible`, and collapsed rail links (here and
  in the admin `UserSidebar`) show their label on keyboard focus as a
  top-layer `RailLabel` popover (`aria-hidden`; the link's `aria-label`
  names it; a pointer press shows none) (#560). Below `lg` it is a modal
  drawer on the modal stack (menu button, backdrop, X, Escape, navigation
  close it); the register behind it is inert and its keys pause.
- The admin `UserSidebar` is the same drawer below `lg`. Both are
  `role=dialog` + `aria-modal` only while they are drawers, and use
  `useModalDrawer`: the page behind is inert, the focus goes back to the
  menu button, growing past the breakpoint closes the drawer, and an
  unmount while open (e.g. Back swapping the layout) leaves nothing on the
  stack and puts the focus on the new `<main>`, never `<body>`.
- Every register button and field is at least 44px (`min-h-11 min-w-11` or
  `w-11 h-11`), including the scan box's Clear, Enter / Scan
  and `BaseModal`'s header close (×) in every dialog (#89); so
  are the admin app bar's Add Product/Restock/Adjust Stock (kept in #580,
  pointing at `Products/Add`, `Restocks/Add`, `Adjustments/Add`), the
  section tabs and header actions, the `UserProfileMenu`
  bar and rail (`icon`) triggers, the seller sidebar links, and the Cash
  In/Drop quick amounts (two columns below `sm`, four from `sm`) (#107).
  Below `sm` the admin bar tightens its padding and gaps to fit at 320px. The
  scan box hides its F2 hint below `sm`, and its right padding fits its
  buttons: `pr-32 sm:pr-48` empty, `pr-43 sm:pr-52` with Clear (rechecked
  after the Qty select went, #323: the buttons are unchanged, the box now
  takes the full row). No text
  below 12px (`text-xs`); `layout-drift.spec.ts` enforces it for classes
  and CSS `font-size`.
- No third-party runtime assets: Instrument Sans (UI) and Bricolage
  Grotesque (display, and the ₱ sign via a `U+20B1`-only `Peso Sign` face)
  come from `@fontsource-variable/*` (#153), and the login photo is
  `public/images/login-hero.jpg`, fetched by the client Docker build (best
  effort, `LOGIN_HERO_URL`) or the README curl, over a gradient, gitignored,
  never committed.

**Customer display** (#603, owner decisions on the issue)

- `/customer-display` is its own small app (`src/customer-display/`): `main.ts`
  mounts it by path, without router, pinia, axios calls, session or toasts, so
  it is no route and never shows Login. It works offline from the shell. It has
  no buttons; states are idle ("Welcome!"), basket, GCash and paid.
- Everything arrives over the BroadcastChannel in contracts
  `customer-display.ts` (versioned, parsed, anything else ignored). Messages
  are built field by field (`display-state.ts`) and specs pin the exact keys:
  never costs, stock, ids, references, discount reasons or people. Paid
  figures come from the receipt only and stay until Next Sale. A newer
  version makes the display reload, at most once a minute.
- The register (`useDisplayPublisher`) sends only while a display is open,
  after the render, and never throws into a sale. Every message is parsed
  first: one the display would refuse becomes the welcome screen plus one
  console error, never a frozen ticket. A discount the register refuses
  (over the subtotal, say) is not applied there, nor in any total on the
  register (`appliedAmounts`, #710): both show the undiscounted subtotal. The
  open checkout dialog re-checks the ticket (`checkoutBlocked`: a refusal
  re-read the prices, another tab changed it): it says why, asks for no GCash
  and disables Confirm/Retry, except Retry of an unanswered sale of that same
  ticket (`mayReplay`). Offline is unchanged. Nothing is sent after its `gone`, or the display would
  take the closed page up again.
- The QR is read again on every GCash pick, shown only once that read
  succeeds, and sent once per pick (`qr`; states name its id): up to 550 KB
  on the thread the display shares with the register. No GCash request while
  offline. From Confirm on the display shows the ticket, not the request
  (#709): never while the sale may be recorded (`mayBeRecorded`: the
  checkout attempt is in flight or unanswered, also reopened or reloaded),
  and after a known refusal only once the cashier picks a method or types
  the split's cash again, since the customer may have paid (a mistyped
  reference). An unanswered sale keeps its ticket quiet after an edit and a refusal too (in memory: a reload after a 400 forgets
  it). A reload forgets a known refusal (quiet). A ticket emptied
  line by line after an unanswered sale keeps the next one quiet until a
  sale completes or a void. The QR screen is white with 11% of the QR's side around it, the
  4-module quiet zone of a picture cropped to its edge.
- Several register tabs: the display follows the one last in use (highest
  `activeAt`, set on focus). A closed one says `gone` (idle at once); one that
  leaves 3 pings, 5 s apart, unanswered is dropped (about 20 s). Pings are
  answered from the message handler, so throttled background tabs still
  count. A display opened by the button shares its register's process and
  crashes with it (reload, close it, press again); the pings serve one opened
  by hand or by another tab.
- The screen button (from `sm`, no Alt key) sits beside the shift badge and
  takes no width or height of its own (#710), so it never costs the ticket a
  row; it is not one of the register's `actions`. It opens one named
  window, on the other screen when Window Management is allowed. That spends
  the click, so a second press lends its own (`postMessage` with
  `delegate: 'fullscreen'`) and the display goes full screen; a click on the
  display does too. Full screen takes the keyboard focus and Chrome gives no
  script a way back: the cashier clicks the register, which keeps it full
  screen. A key typed on the display brings the register forward but drops
  full screen.

**Parked tickets** (#35)

- First iteration is local to this browser and cashier; no server draft
  collection or stock reservations. Up to 50 parked tickets include label,
  timestamp, original shift, full lines and discount; never credentials,
  approval tokens or checkout attempts.
- Active and parked drafts share one atomic storage record. Parking/resuming
  requires a successful durable write; quota failures keep the source intact.
  Logout clears the active basket and in-memory drafts while preserving parked
  drafts for that cashier's next login. Another cashier never inherits them.
- Resume requires an empty active basket and open shift. Fetch every product
  and current price; any missing/reused product or invalid/over-cap total
  preserves the entire parked draft. A late answer after logout, shift close,
  unmount or another tab's change cannot overwrite the current basket.
- A checkout attempt that may already be recorded cannot be parked. Resumed
  discounts need fresh ADMIN approval at checkout (#34).
- Shift close warns about parked drafts and requires explicit discard or carry
  to the cashier's next shift. Apply that choice only after server close
  succeeds; a local persistence failure reports the closed shift accurately
  and retains the drafts for review. Discarding one parked ticket asks first.
- Cross-terminal drafts are deferred, as the optional second iteration in #35.

**Offline cash** (#37, owner decisions 2026-11-03)

- Preserve server-attested cached prices after collecting cash. A dedicated
  signed-catalog/lease path records offline CASH only, never discounts, GCash,
  overrides, voids or refunds. Ordinary `POST /sales` remains server-priced
  and cannot oversell. Capabilities bind cashier/session/shift/product/unit/
  price and expire no later than the login session.
- Public shell assets are precached by the service worker; no API/auth response
  or user data is cached there. IndexedDB holds per-cashier catalogue, lease
  and atomic outbox. Cash receipts become durable before the basket clears.
  Logout never deletes queued cash, and another cashier never inherits it.
- Wait for “Offline cash ready” before disconnecting. An unresolved online
  checkout cannot be silently converted into an offline receipt. Outbox retries
  reuse one key, and delete only after an exact confirmed server receipt.
- Completed offline cash may drive stock negative and flags stock reconciliation;
  the private inventory marker distinguishes this from corrupt stored stock.
  Original `soldAt` is separate from server `createdAt`; receipt/history and
  daily reporting use occurrence time. A synced sale stores public
  `offlineNumber` (`offlineSaleNumber`: last 8 of the receipt id, upper case;
  the key stays private), shown as "Offline #…" and matched by `saleNumber` (#416).
- Each terminal registers a server lease. Normal close requires all terminal
  queues drained and leases released, including cross-tab enqueue suspension.
  ADMIN may force-close; revoked cashiers/sessions or closed shifts require
  explicit ADMIN reconciliation on the terminal with a reason. Saved Z-read
  figures never change; late uploads appear in a separate report addendum.
- Terminal clocks (#398): lease and catalogue answers carry `serverTime`
  (epoch ms). The client keeps `clockOffset` (RTT/2 midpoint, contracts
  `offline-clock.ts`) in the IndexedDB state with the lease and uses
  corrected time for readiness, enqueue and `soldAt`, clamped to at least
  the lease `issuedAt` and every line proof's `iat`; server rules are
  unchanged. Above `OFFLINE_CLOCK_WARN_MS` (30 s) the register warns. The
  single-PC main PC serves NTP to LAN terminals (`timeServerSteps`).
- Native IndexedDB/service worker APIs add no runtime dependency. Fake IndexedDB
  is test-only. Signed 200-line upload bodies have a scoped 256kb limit; other
  API routes retain their existing 100kb JSON limit.

**CI** (#28)

- `ci.yml` runs on PRs and pushes to `develop`, `staging`, `production`,
  `master`, with `contents: read` and a per-ref `concurrency` that cancels
  superseded PR runs (branch pushes never cancel). Contracts are built as an
  explicit step; contracts has no `prepare` script (the Dockerfiles install
  before copying its source).
- `pnpm audit --audit-level high` runs on every CI run but fails it only
  when the lockfile, workspace settings, package manifests or dependency patches
  changed (`dorny/paths-filter`).
  `audit.yml` runs weekly and on dispatch, failing on any high advisory.
- `single-pc-windows.yml` (#719, PRs touching `packaging/single-pc/**`,
  contracts `release.ts`, the root `package.json`, the lockfile or itself,
  and dispatch) runs the single-PC suites
  on Windows Server with the pinned Windows binaries, one runner per suite,
  and parses every `.ps1` in PowerShell 5.1. `proof/windows-ci.mjs` fails a
  suite that ran nothing or skipped anything without a reason starting
  `not on Windows: `. It proves no installation: the installer refuses
  Server (#366). Windows file rules: use `renameBusy`/`rmBusy`/`retryBusy`
  (`runtime/retry.mjs`) in product code; in tests stop mongod with
  `stopMongod`, since `kill` is a crash there.
- Coverage is a ratchet at the level measured in #28; contracts has vitest
  tests of its pure functions.
- Both Docker images are built (not pushed) only when a Dockerfile,
  `.dockerignore`, `nginx.conf.template`, `docker-entrypoint.sh`, a
  `package.json`, `pnpm-workspace.yaml` or
  `pnpm-lock.yaml` changes.
- Depcheck 1.4.7 is patched to use Minimatch 11's named export in both its
  parser selection and Gulp plugin detector. Its scoped override selects 11.0.19;
  `node --test scripts/depcheck.test.mjs` checks both paths before CI runs
  dependency hygiene. Keep `patches/` available to frozen Docker installs and
  preserve patch LF endings (`.gitattributes`) so pnpm's patch hash is portable.
  Remove the patch only with a compatible replacement or upstream release.
  The docker job also smoke-tests the client image (non-root, headers,
  `/health`).
- `.husky/pre-push` runs the contracts build, lint and typecheck.
- The client lints type-aware; the `no-unsafe-*` family and
  `no-redundant-type-constituents` are on since #27 (see Wire contracts).
- `pnpm-lock.yaml` is prettier-ignored. `pnpm licenses:check` scans the
  whole workspace and denies any GPL/AGPL (not LGPL), failing closed on an
  unparseable expression (`scripts/license-policy.mjs`, with a `node --test`
  spec).

**Deploy** (#29, `docs/DEPLOY.md`)

- Prod and stage need a custom domain with a shared parent (client
  `pos.example.com` + API `api.example.com`, `DOMAIN=example.com`, the same as `VITE_DOMAIN`).
  `*.up.railway.app` is a public suffix, so cookies can't be shared there. No
  cookie redesign.
- `APP_ENV` (dev|test|stage|prod) is the API's stage; prod and stage are
  "deployed" (`isDeployedEnv` in `typed-config/app-env.ts`): strict secrets,
  `DOMAIN` required, trust proxy, and `Secure` cookies on stage too. The API
  image sets `NODE_ENV=production`; no app rule keys off `NODE_ENV`, and
  it is never read as the stage: an unset or invalid `APP_ENV` fails
  startup. The client's stage is `VITE_APP_ENV` (#86); the old
  `VITE_NODE_ENV` is not read (the one-release fallbacks were removed).
- nginx sends a strict CSP (`script-src 'self'`, `style-src 'self'` with no
  `'unsafe-inline'`, `img-src 'self' data:`, `connect-src 'self'` + the API
  origin, `frame-ancestors 'none'`, …), nosniff, `X-Frame-Options`,
  `Referrer-Policy`, HSTS one year without `includeSubDomains`. The API
  origin defaults to the built `VITE_API_URL`'s (runtime `API_ORIGIN`
  overrides). All `add_header` lines stay at server level; per-path values go
  through a `map`. No static `style="…"` in templates (`layout-drift.spec.ts`)
  and zod runs `jitless`, so the app raises no CSP violation.
- CSP violations are reported to the API's public `POST /v1/csp-report`
  (#94), which logs one warn line per report (request id, directive,
  blocked and document URI without query strings; never the body or
  cookies) and answers 204. nginx sends `report-to csp-endpoint` +
  `report-uri`, with `Reporting-Endpoints`, both on `API_ORIGIN`, and
  `Permissions-Policy` denying camera, microphone, geolocation, payment and
  usb. The route parses only `application/csp-report` and
  `application/reports+json`, 16KB max, on that route alone (global parsing
  is unchanged), and is rate-limited per IP (`RATE_LIMITS.cspReport`) by
  `CspReportLimiter`, which `useBodyParsers` installs ahead of every parser
  so refused bodies count too (#108). A violation (its three logged
  fields) is logged once per 60s window, its repeats summarised in one line
  at the window's end (`CspReportLog`, at most 1000 tracked per window).
  The limiter's 429 is answered as usual but not logged per request
  (`loggedByRaiser` in `global.filter.ts`, opt-in per error): it is counted
  per client IP and logged as one line per IP per window, naming the IP (at
  most 1000 IPs, then one overflow line).
  A parser 5xx keeps the original error as a non-enumerable `cause` for the
  log; the response stays fixed.
  Chromium's `report-to` upload is a CORS preflighted request without
  cookies, allowed by the API's `FRONTEND_URL` CORS; no third party.
  Body-parser failures answer and log a fixed message per error `type`
  (`BODY_ERROR_MESSAGES` in `global.filter.ts`), never the parser's own
  message; the global parsers are installed by `useBodyParsers`
  (`common/body-parsers.ts`, `bodyParser: false`) so Nest can't turn a
  JSON SyntaxError into a message-quoting BadRequestException.
- Hashed `/assets/` are cached immutable for a year, everything else
  `no-cache`; `/health` is 503 without `index.html`.
- Both images run non-root (API as `node`, nginx as `nginx` with pid/temp in
  `/tmp`, listening on `$PORT`) and have a `HEALTHCHECK` for local use;
  Railway uses the healthcheck in `.railway/railway.ts`. `VITE_*` are build args,
  inlined; a missing `VITE_API_URL`/`VITE_DOMAIN` fails the build clearly.
- `.dockerignore` patterns are `**/`-prefixed. docker compose is dev-only
  MongoDB without auth.
- Railway service settings live in `.railway/railway.ts` (#92), not the
  deprecated `railway.json`: per environment (`staging` from `staging` on
  `app.staging.pos.valorthon.store` + `api.staging.pos…` (cookie domain
  `staging.pos.valorthon.store`), `production` from `production` on
  `app.pos.valorthon.store` + `api.app.pos…`, sibling cookie parents so neither environment's
  cookies reach the other) the `api`, `client` and `mongo` services, Dockerfiles,
  watch patterns, healthchecks, domains and volume. Variables stay unmanaged in
  Railway. Apply with `railway config plan|apply --environment <env>`.
  MongoDB is a keyfile-auth single-node replica set on a volume, private
  network only. Deployed `HEALTH_HEAP/RSS_THRESHOLD` are 300/400 MB.

**Single-PC local access** (#358, `packaging/single-pc/ARCHITECTURE.md`)

- `APP_ENV=single-pc` is the single-PC production topology, not a dev mode:
  strict secrets like prod (`requiresStrictSecrets`), `DOMAIN` blank,
  `FRONTEND_URL` exactly `https://localhost[:port]`, `HOST` loopback
  (default `127.0.0.1`, else `::1`), `trust proxy = 'loopback'` only
  (#395; never a hop count or `true`): Caddy replaces any client-sent
  X-Forwarded-For (no `trusted_proxies`), so `req.ip` is each LAN
  terminal's address (`common/http-topology.ts`, `applyTrustProxy`).
  Accepted trade-off: a local process can forge it to the loopback API.
  `canonicalClientIp` maps `::1` to `127.0.0.1` for rate limits
  (`clientIp`, `RateLimitGuard.getTracker`) and audit, so the main PC is
  one client. `isDeployedEnv` stays prod/stage only.
- Cookies are Secure, host-only and `SameSite=Lax`, cleared with the same
  attributes; Lax is no CSRF defence between localhost ports, the Origin
  check is. `useLocalAccess` (`common/local-access`, first in
  `useBodyParsers`, before any body is read) refuses any request whose Host
  isn't an allowed host or whose Origin (when sent) isn't that host's
  origin: 403 `FORBIDDEN` with the normal error body (the filter reports
  `originalUrl`). GET/HEAD `/v1/health*` skip it only when Host's
  hostname is localhost, 127.0.0.1 or [::1] (any port), else 403. Not installed in any other APP_ENV.
- LAN terminals (#394, epic #402): optional `LAN_ORIGIN`, single-pc only,
  exactly `https://<RFC 1918 IPv4>:<FRONTEND_URL's port>` (no hostname).
  The allowed origins are exactly FRONTEND_URL and LAN_ORIGIN; Host and
  Origin must name the same one. CORS (`corsFor`) answers only the origin
  of the request's Host. Cookies stay host-only per origin. Health probes
  from the LAN are refused in the API (and in Caddy, #396).
- Client `VITE_APP_ENV=single-pc` requires `VITE_API_URL=/v1` (relative,
  same-origin) and no `VITE_DOMAIN`; other stages still need an absolute URL.
- Caddy (`packaging/single-pc/caddy/Caddyfile`) binds 127.0.0.1 + ::1:1443,
  `tls internal`, no admin API, no HTTP redirect listener, proxies `/v1/*` to
  127.0.0.1:13000 and sends the nginx policy with `connect-src 'self'` and a
  same-origin CSP report (relative `Reporting-Endpoints`), no HSTS, no
  `default_bind`/wildcard. `single-pc.db-spec.ts` covers the real app.
- LAN site (#396, owner decision 2026-11-20): installer `-LanIp <private
IPv4>` (install/repair; repair and upgrade keep it, `none` turns it off)
  is stored in `state\installer.json` + `config\runtime.json` (`lanIp`) and
  written as `LAN_ORIGIN`. The LAN site is its own Windows service and Caddy
  process, `GroceryPOS-ProxyLan` (`LAN_SERVICE`, not in `SERVICES`; WinSW,
  `NT SERVICE\` account, same recovery), registered only with a LAN IP,
  removed by `none` and uninstall, depending on and stopping before
  `GroceryPOS-Proxy`. It runs the release's `caddy\Caddyfile.lan`
  (`GPOS_LAN_IP` env; `bind <IP>` only, `/v1/health*` 404) and shares
  `tls\data` (one root). Both Caddyfiles import `caddy\app.caddy` (global
  options + the `gpos_app` snippet); the localhost `Caddyfile` never names
  the LAN. A missing LAN address fails only the LAN service (SCM retries);
  the installer warns instead of waiting for it. Firewall rule
  `GroceryPOS-LAN-HTTPS`: inbound TCP 1443 to the release's caddy.exe,
  localip the IP (no `service=` filter), `remoteip=localsubnet`,
  Private profile; deleted on every run first and on uninstall; a Public
  adapter is a warning. Preflight refuses a new/changed IP not on a local
  adapter (`-AddressState Preferred`) or a foreign listener on it; the kept
  IP missing only warns (repair/upgrade/rollback must still run). Changing
  the IP is repair-only (install over an existing root refuses it;
  `Install.ps1` refuses `-LanIp` outside install/repair) and is refused
  while a shift is open or an offline lease is active, checked before and
  again after the proxy and API stop (a new origin strands the terminals'
  browser storage). Diagnostics: a listener on the configured private LAN
  IP is allowed only while `GroceryPOS-ProxyLan` runs; the separate
  `lanProxy` check (id pinned) is info without LAN terminals, warn when the
  LAN service is stopped or not listening ("LAN terminals cannot connect",
  never an app failure), fail when it is missing. Real-Caddy test:
  `GPOS_TEST_CADDY=<caddy> pnpm test:single-pc-caddy` (in CI on Windows only,
  `single-pc-windows.yml`; skipped without the variable, and with it fails on a machine without a private
  IPv4 address, #718). Ran on Windows 11 in round 9 (#615); UDP 123 is #398.
- LAN terminal join (#397): "Make terminal package" (common Start menu,
  elevated, `installer/terminal.mjs package`; refused without a LAN IP)
  writes the public Caddy root, `terminal.json` (URL, root SHA-256 + SHA-1
  thumbprint), `JoinTerminal.ps1` and `README.txt`. On a terminal (no
  services/Node) `JoinTerminal.ps1 -Mode join|rejoin|leave` follows
  `joinPlan`: hash check, then the cert's own thumbprint and CA flag
  must match `terminal.json` (thumbprint shown on both PCs to compare), machine Root store, thumbprint recorded in
  `%ProgramData%\Valorthon\GroceryPOS-Terminal`, Windows time from the
  main PC (`w32tm` manual peer, resync failure only warns), Chrome shortcut,
  plain `GET /` TLS check (never health). Rejoin/leave delete our root by
  recorded thumbprint only; leave keeps the time setting. Windows execution
  is #401. The package also carries the release's `help\` (#637, owner
  decision 2026-12-08; `HELP_FILES`, each SHA-256 in `helpSha256`, checked
  like the icons; a missing file refuses the package): join copies it to
  `GroceryPOS-Terminal\help` and makes "Grocery POS help" (Public Desktop +
  Start menu, help icon) opening `index.html` from disk in Chrome, never
  via the main PC; a different help copy makes a joined terminal
  incomplete, so rejoin with a newer package replaces it; leave removes it.

**Scope**

- The app issues no official receipts: the on-screen sale summary is marked
  "This is not an official receipt.", with no printing, and BIR receipts are
  the store's responsibility (#48; VAT and SC/PWD stay there too).
- Non-VAT wording (#418, owner decision 2026-11-21): no tax math; Store
  settings, the sale summary paper and Sales reports show `NON_VAT_NOTICE`
  (`utils/tax-notice.ts`), pinned by their specs.
- Product editing and archival are implemented in #38; unit remains immutable.
- Open decisions and follow-ups are listed in #31.

## Status

Phases 1–7 of #31 are complete. Phase 7 (#28, #30, #27, #29) laid
foundations: CI that gates, coverage and a real-DB suite, wire contracts, and
deploy hardening. The feature roadmap in #31 (#34–#47, plus purchase orders
#123) is merged. Open: #48 (BIR compliance, deferred), #92 (first-deploy
Railway checks, owner) and #389 (Nest CLI 12, deferred until further
notice). Dependency alerts are reconciled (#93, `docs/DEPENDENCY_AUDIT.md`); #677 tracks the
remaining testing.

**Product editing and archival** (#38)

- RESTOCKER/ADMIN may edit names/categories and archive/restore products. Selling
  price changes remain ADMIN-only, including API enforcement. Immutable units
  remain #36's rule; reorder levels stay #40.
- Active is the default; a missing legacy isActive field means active. Archived
  products remain in historical records and stock; no hard delete exists. New
  online checkout and scan reject discontinued products, while register matches
  hide them. Management lists expose active/archived/all filters.
- Product edits are transactional. Actual price changes append private old/new
  centavos, actor and timestamp history in the same transaction. Internal history
  and checkout conflict versions are excluded from every response, including raw
  inventory/restock/adjustment aggregation joins. ADMIN can inspect price changes
  in the Audit Log (#46).
- Transactional product writes serialize checkout pricing with archival/edits.
  Offline catalog pages retain archived cursor entries as tombstones with empty
  proof; clients remove cached availability. Already-collected signed offline
  receipts still sync/reconcile under #37's policy.

**Categories** (#39)

- ADMIN manages category names, sort order and archive/restore. Product roles
  can read bounded category lists for forms/filters; prices stay ADMIN-only.
- Product category is an optional ObjectId. New assignment locks an active
  category in the product transaction, serializing archive/delete with assignment.
  Unchanged archived assignments and explicit clearing remain valid. Category
  archival does not archive products or stop their sale. Referenced categories
  cannot be deleted, including references from archived products.
- Name keys are unique case-insensitively and private. Category wire responses
  omit internal assignment counters. Product lists filter by category id.
- Before deploy, stop the API, back up, dry-run/apply `migrate:categories`, then
  deploy the matching API/client. Legacy enum strings map atomically to reusable
  category documents; unknown strings fail before writes and reruns are safe.
  See README. Sales reports use current category assignments (#44).

**Reorder planning** (#40)

- UI wording (#274, owner decision 2026-11-11): `reorderLevel` is shown as
  "Low stock at" (Catalogue column, Stock history tile, Edit Product, ⓘ
  "About low stock at"), `reorderQuantity` as "Restock amount"; prose says
  "low stock level" (Settings: "Default low stock level for new products").
  API, wire and code names are unchanged. `low-stock-wording.spec.ts`
  refuses "reorder" (not part of an identifier) and "Restock quantity" in client source text.

- `reorderLevel` and `reorderQuantity` use safe integer minor units, like stock.
  Legacy missing settings default to ten displayed units (10,000 grams for KG,
  10,000 mL for L, ten pieces/grams otherwise). Level may be zero; restock
  quantity must be positive. RESTOCKER/ADMIN may edit these without gaining
  ADMIN-only selling-price permissions. No migration or stock write is needed.
- Low-stock list includes zero/negative levels and sorts by displayed-unit
  shortfall descending, then product name and row id. Paging preserves that order.
  Dashboard counts, sidebar badge and list use the same per-product thresholds.
- Catalogue (#581, replacing Product list + Inventory): the Products
  section's first tab (route `Products`, `/admin/products/list`), one
  `GET /inventories` request per load (every product gets an inventory row
  at creation). Columns Product (+ EAN, Archived badge), Category, Stock
  (status badge under it), Low stock at, Price, Latest cost / margin
  estimate (ADMIN only, `ProductCostSummary`), Actions. One FilterBar:
  search (name or barcode), Stock status (All · Low · Out), Product status
  (#445: `status` active default/archived/all; Archived disables Low/Out
  with a visible reason and resets them to All in one load; an archived
  scan switches to All, #444) and Category (`GET /inventories` `category`,
  matched on the joined product). The old `Inventories` route name
  redirects to `Products` with its query (`?expiring=true` to the Expiring
  tab, `ProductsExpiring`, `/admin/products/expiring`, which holds
  `InventoryBatches` unchanged); the dashboard tiles link there.
- Restock listed items transfers the current page into an unsaved draft with the
  configured quantities. It never reserves/writes stock and cannot replace an
  existing draft silently. Handoff is in memory, consumed once and cleared on
  account change. Review actual unit costs before saving; zero-cost lines retain
  the existing explicit confirmation. Supplier pricing belongs to #41.

**Expiry and batches** (#42, owner decisions)

- Expiry tracking is optional and legacy products remain untracked. Enable or
  disable it only at zero aggregate stock before any batch history exists. Once
  lots exist, keep tracking enabled so an expired return cannot become sellable;
  retain all historical lots. New tracked receipts require a real calendar expiry
  date; batch number is optional. Quantities remain integer minor units.
- Online sale consumes unexpired lots FEFO (date, received time, id), recording
  private allocations in the sale transaction. A printed expiry day remains usable
  through the end of that day in STORE_TIMEZONE. Expired and undated reconciliation
  lots are never online sellable. Aggregate stock still has its guarded decrement.
- Returns restore original lot allocations, including expired lots which stay
  blocked. A legacy unallocated return is quarantined without inventing expiry.
  Batch adjustments require an explicit lot, including write-offs; the prefilled
  adjustment is reviewed and saved through the ordinary draft flow.
- Expiry-tracked products are online-only for new cash sales. Catalogue cursor
  entries remove their offline availability. Previously collected signed offline
  cash remains recoverable through ADMIN reconciliation, creating an explicit
  undated negative reconciliation batch; its retries remain idempotent.
- Every tracked stock transaction verifies sum(batch.remainingQty) equals the
  aggregate Inventory.stock, including deficit/reconciliation balances. Batches
  and aggregate changes roll back together. Costing remains latest receipt (#41),
  not lot/FIFO valuation. Expiring view includes already-expired lots; dashboard
  alerts count remaining lots expired or expiring within the store's
  `expiryAlertDays` (Store settings, ADMIN, 1–90, default 7; a legacy row
  reads 7). The tile and the Expiring list share one query and both skip
  archived products (#213).

**Stock movement ledger** (#45, owner decision 2026-11-05)

- Every stock writer appends its signed minor-unit movement in the stock transaction;
  count approval posts COUNT once, and reversals post VOID/REFUND against the sale.
  Product sequence is posting order. Offline occurrence time is separate from posting
  time; date filters use posting days. No update/delete API exists.
- Before deploying to existing data, stop all API writers and run the stock-ledger
  dry run, then apply. Reconstruct known receipt/adjustment/count/sale/reversal facts,
  with an explicit unattributed OPENING gap equal to current stock minus known net
  movements. Historical balances are derived, not audited historical certainty;
  missing actors remain unknown. Never invent attribution or silently repair drift.
- Live first use can establish an explicit unattributed opening for a new/unmigrated
  product, but migration refuses existing live ledger rows. Complete the historical
  migration before deploying writers when historical reconstruction is required.
- Inventory roles see quantities and permitted source links, never procurement costs
  or unrestricted sales finances. Integrity compares ledger sum to inventory in one
  snapshot and reports discrepancies without changing either side.
- Stock history header (#258, the product panel's Stock history tab,
  #582): tiles for Current stock (the integrity
  check's server `stock`, never the row's), Low stock at and EAN (the Catalogue
  passes the same `ean`/`reorderLevel` props), then a Ledger badge:
  "Reconciled", "Mismatch" (both figures and "Investigate before posting
  more stock", `role=alert`) or "Unavailable" with "Retry check" (stock
  tile "—"). Integrity loads once on open, apart from the movements page, so
  either can fail alone. The balances note is an ⓘ `InfoTooltip`
  (`components/ui`, hover/focus/tap, `aria-describedby`): a manual
  `popover` in the top layer placed by `:style`, so overflow containers
  never clip it; `items` (`{term, meaning}[]`) renders a `<dl>`; while it
  shows, Escape from anywhere closes only the tooltip (a prevented capture
  listener the modal stack ignores). Dates are `DateRangeFilter` + `useDatePreset` in a compact
  `FilterBar` (apply at once on page 1, Clear Filters resets); the API keeps
  `from`/`to`. The Low stock at tile has an ⓘ with the shared
  `INVENTORY_HELP.reorderLevel` text via `StatTile`'s `help` prop; tile ⓘ
  triggers carry `-my-3` so every label row is one text line tall (#271).

**Local root CA** (#605, owner decisions 2026-12-06)

- Caddy's own `local_certs` root is unconstrained, so the installer makes
  ours (`installer/root-ca.mjs`, `@peculiar/x509` loaded from the
  release's `api\node_modules`; an apps/api dependency ignored by
  depcheck): ECDSA P-256, CA, valid 3 years, critical nameConstraints
  permitting only dNSName `localhost` and iPAddress 127.0.0.1/32, ::1/128,
  10/8, 172.16/12, 192.168/16. Written over exactly
  `tls\data\caddy\pki\authorities\local\root.{crt,key}` (intermediate and
  `certificates\local` deleted before it, #719); `app.caddy` names them as
  the `pki` root, so Caddy never generates its own and refuses to start
  without them.
- Install/repair (`ca` installer stage, before the services), upgrade (a
  journaled `ca` stage after `place`, before `migrate`/`switch`) and
  restore (where a root exists) replace a missing, unconstrained,
  differently constrained, expired or within-90-days root; a valid one is
  kept (idempotent). The old SHA-1 thumbprint goes into
  `state\root-ca.json` (and the upgrade journal) before any write; the
  installer's trust step removes recorded roots by thumbprint only. A
  replacement prints "Rejoin every terminal": upgrade/repair the main PC,
  make a new terminal package, rejoin every terminal right away.
- `terminal.mjs package` and `JoinTerminal.ps1` refuse a root whose raw
  nameConstraints value/critical flag isn't the canonical blob
  (`NAME_CONSTRAINTS_HEX`, embedded in the script). Join/rejoin make a
  "Rejoin Grocery POS" shortcut (run as administrator, `-Mode rejoin
-Pause` from the package folder); leave removes it.
- "Renew local certificate" (#607, owner decision 2026-12-07; common
  Start menu, elevated `RenewCertificate.ps1` running
  `installer/renew-ca.mjs renew`) makes a new root every run (`ensureConstrainedRoot` `force`,
  reason `renewed`). A still-valid root (ok, key matching) first asks,
  naming its expiry (exit 4 without `--confirm`; No changes nothing);
  others renew at once. Refuses, unchanged, on an open shift or active
  lease (checked, proxies stopped, checked again), then trusts the new
  root, untrusts replaced ones by thumbprint, restarts `GroceryPOS-Proxy`
  (+ `-ProxyLan`) and prints next steps. Uninstall removes it; diagnostics
  and RECOVERY.md name it (repair stays the fallback).
- Diagnostics `caCertificate` (root.crt only): ok; warn within 90 days of
  expiry or when a recorded old root is still in the Root store; fail when
  missing/expired/not a CA/unconstrained/other constraints; unreadable or
  access denied is unknown. Rollbacks keep the new root (same paths).

**Single-PC backups** (#363, owner decisions 2026-11-14)

- `packaging/single-pc/backup/`: `backup.mjs` create/verify/export/prune/status
  and the separate protected `restore.mjs`. Backups are daily (#362 schedules)
  `mongodump --oplog` snapshots, counted only after checksums and an
  authenticated throwaway test restore pass. `backups\status.json` is the
  status interface (#365); success is never inferred from files. Overdue
  after 36 h without a verified backup; weekly export reminder.
- Retention is 30 days but never prunes the newest verified backup or a
  restore's source (the pre-restore safety backup skips pruning).
- Exports are unencrypted (no recovery password), removable drives only
  (USB/SD/MMC/1394; never the installation, a system or an internal disk) and
  never deleted. Backups carry the secrets except `cookie-secret`.
- Restore needs `--confirm <backup id>`, a verified compatible backup and the
  API stopped; it refuses open shifts, active offline leases and newer sales
  unless each `--accept-*` flag is given, takes a verified safety backup,
  revokes sessions and rotates `cookie-secret` (JWT secret kept for offline
  evidence), and writes `SYSTEM.DATABASE_RESTORED`. Kept offline leases have
  no session, so their queued cash needs ADMIN reconciliation (#37).
- `ProgramData\Valorthon` (#726, `acl.mjs`): SYSTEM/Administrators full, Users
  read (the terminal's help and icons), not inherited; created or tightened by
  install/repair/upgrade and a fresh restore/`restore-verify`. A link or an
  owner other than SYSTEM/Administrators is refused by restore (any entry in
  it) and by install (it, the data root, the handover folder); repair and
  upgrade warn. The handover folder must be admin-only before a password is
  written or reused.
- Backups also carry the Caddy root pair (`CA_ROOT_FILES`, `root.crt` and
  `root.key` under `tls\data\caddy\pki\authorities\local`, both or
  neither), never other `tls\` files (#396, owner decision 2026-11-20). A
  restore onto an empty root seeds them into a private `tls\` (plus
  `config\runtime.json`, so the LAN IP is kept and reported); an existing
  installation's `tls\` is left alone. Exports thus hold the root key:
  custody as for secrets.

**Single-PC installer** (#362, `packaging/single-pc/installer/README.md`; owner decisions 2026-11-15)

- `bundle.mjs` (vendor build machine, online) builds the offline bundle:
  pinned `components.json` archives verified by SHA-256 (cache tampering
  refused), mapped onto `releaseLayout` by `zip.mjs` (Caddy's LICENSE
  shipped), API via frozen lockfile-backed `pnpm deploy --prod` hoisted
  (injected workspace packages synced after build, stale source lockfiles
  refused; Windows x64 prebuilds only), client with `VITE_APP_ENV=single-pc`, tools, notices, a
  per-file `bundle-manifest.json` and `SHA256SUMS`. It prints the
  manifest's SHA-256, which the vendor records out of band; signing is
  deferred. The store downloads nothing.
- `Install.ps1 -ManifestSha256 <hash>` (PowerShell 5.1, elevated) refuses
  another manifest, copies node\ and tools\ into a fresh admin-only
  `%ProgramFiles%\Valorthon\GroceryPOS\installer-run-<guid>`, refuses
  unlisted files, verifies there and runs `install.mjs` with its verified
  manifest copy and hash (never the bundle's manifest; release files are
  re-verified at the destination)
  (install|repair|uninstall|handover-done) from the copy, never from the
  bundle folder. Its `finally` deletes the run folder (read-only cleared,
  retried, `rd` fallback) and every stale `installer-run-<32 hex>` (#622),
  so uninstall leaves no Program Files folder; a `Global\GroceryPOS-Installer`
  mutex refuses a second concurrent run, and reparse points are never followed. Logic is in `plan.mjs` (pure) and `install.mjs`
  (injectable context); no MSI/Inno tooling. Preflight refuses before any
  write, including a foreign listener on our port during repair.
- Services in order MongoDB → API → proxy under `NT SERVICE\<name>`
  virtual accounts with the runtime README ACLs, SCM recovery 10/30/60 s.
  Re-registration waits (bounded) until a deleted service is gone. Caddy's
  root goes in the machine Root store. First ADMIN via the #361 command
  into `%ProgramData%\Valorthon\GroceryPOS-Handover` (SYSTEM +
  Administrators only), deleted only by `handover-done`. Daily backup task
  as SYSTEM at 22:00 (`create --kind scheduled`, runs at next boot if
  missed); weekly reminder Monday 09:00 for the logged-on user, pointing to
  "Back up to USB drive". Shortcuts on the Public Desktop and common Start
  menu: "Grocery POS" runs `Launch.ps1` (waits for `/v1/health/ready`,
  then Chrome); "Back up to USB drive" runs `BackupToUsb.ps1` (UAC elevation, pick a drive the export accepts via `usb-drives.mjs` +
  `removable.mjs`, USB disks/SSDs included, `create --kind manual` then
  `export`, plain success/failure messages).
- Install/repair keep the current release and the newest other one in
  `releases\`; older, `*.damaged-*` and `*.partial` copies are deleted.
  Uninstall removes services, tasks, the LAN firewall rule, shortcuts and releases only; data root,
  secrets, TLS, backups, handover, CA trust (unless `-RemoveCaTrust`) and
  Chrome profiles stay. Ran on Windows 11 (rounds 1–9); Windows 10 and the
  rest of #366 are still owed.
- Icons (#610, owner decisions 2026-12-07): original SVG artwork in
  `packaging/single-pc/installer/icons/` (no icon sets), one family; each
  shortcut has its own `.ico` (`SHORTCUT_ICONS` in `plan.mjs`, 16–256 px,
  shipped as `tools/installer/icons/`), the terminal package carries the
  app and rejoin icons for `JoinTerminal.ps1`'s `IconLocation`. Client
  favicons, PNG 192/512, maskable and Apple touch icon come from the same
  sources. Outputs are committed; `node scripts/generate-icons.mjs`
  (Playwright, deterministic) regenerates them after an SVG edit.

**Single-PC diagnostics** (#365, `packaging/single-pc/diagnostics/`)

- `diagnose.mjs check` is a local read-only report with plain recovery steps
  (RECOVERY.md): versions, services, loopback-only listeners, unauthenticated
  MongoDB `hello`, API `/v1/health/live|ready` direct, Caddy over verified
  TLS, disk, backups only via `readStatus`/`statusSummary`, clock, redacted
  last log errors. It never reads `secrets\`, writes nothing, uploads nothing
  and grants no role. No HTTPS without the local root (TCP probe,
  `unknown`, "unverified"). JSON keys/check ids/statuses are pinned.
- Owner decisions 2026-11-15: "Check Grocery POS" shortcut (Public Desktop +
  common Start menu, `CheckHealth.ps1`, elevation, partial if declined) with
  "Open help" and "Save support file…"; `export --to <folder>` writes one
  `GroceryPOS-support-<time>.json` (check report + last 200 redacted lines per
  log; cookies, secrets, tokens, connection strings, e-mails, user names,
  quoted text and IPs removed; no DB contents, sales or secrets) where the
  owner chooses, never inside the data root, never uploaded. The installer's `\GroceryPOS\Nightly log rotation` task (SYSTEM,
  backup time + 30 min) runs `rotate-logs` (keeps 5 rotated mongod logs).
- LAN terminals (#399): `lanNetwork` checks the LAN IP is still on an
  adapter, its network is Private, the `GroceryPOS-LAN-HTTPS` rule is on and
  a verified TLS handshake to the IP passes (unread = `unknown`).
- Clock sync (#446): `clockSync` (always on, warn) warns when the service
  is disabled/absent or Set time automatically is off
  (`W32Time\Parameters\Type` NoSync); a stopped trigger-start service is
  fine. Step "Turn on Set time automatically"; unreadable is `unknown`.
  A running service on a local source (Local CMOS / Free-running clock) is
  `info` with Type NTP/AllSync (no internet, first sync pending,
  `/reliable:yes` LAN server) and a warning with any other Type (#508).
  `timeServer` (LAN only) is unchanged.
- #508: `lanNetwork` names a stopped, missing or refusing
  `GroceryPOS-ProxyLan` instead of the certificate; `services` counts the
  running ones (LAN proxy included; #529: a configured LAN proxy that is
  stopped or missing is counted, "3 of 4", and is a WARN naming it, also
  when unelevated, with start-it/Repair steps); `diagnose` reads service states once
  per run; `app.caddy` sets `servers { protocols h1 h2 }` for both sites
  (no HTTP/3 on UDP 1443; the firewall rule is TCP only).

**Single-PC local help** (#614, owner decisions 2026-12-07)

- `bundle.mjs` turns HANDOVER, RECOVERY, MAINTENANCE, LAN-TERMINALS,
  REPLACEMENT-PC and INSTALL (`help-build.mjs` `GUIDES`, that order) into
  static pages in `release\help\` plus `index.html` and `help.css`, with
  the pinned root dev dependency `marked` (imported only while building).
  No JS, fonts or outside links; links to other guides become their pages,
  other links plain text, raw HTML text; one slug rule; LF input, no
  dates/paths (byte-identical builds, `help.test.mjs`). The files are in
  `REQUIRED_RELEASE_FILES` and the manifest.
- "Grocery POS help" (Start menu) runs `OpenHelp.ps1`: `help\index.html`
  from disk in Chrome (App Paths, as `Launch.ps1`), else the default
  browser; Check's "Open help" opens `RECOVERY.html` the same way. The
  "Grocery POS owner guide" shortcut is gone; install/repair (so upgrade)
  delete it (`obsoleteShortcuts`). Shipped guides carry no issue numbers.

**Single-PC upgrades** (#364, `packaging/single-pc/upgrade/`)

- Vendor-run, manual, offline (`Install.ps1 -Mode upgrade`, also
  `upgrade-rollback`/`upgrade-status`); no automatic updates. Stages
  verify → preflight → stop → backup → place → migrate → switch → ready,
  journaled in `state\upgrade.json`, each idempotent; re-run resumes.
  Preflight refuses (nothing changed) open shifts, active offline leases,
  no/overdue/failed backup, low disk, downgrades, another MongoDB series.
- Data version: contracts `SINGLE_PC_DATA_VERSION` equals
  `upgrade/migrations.mjs` `DATA_VERSION` (pinned by a test). The
  single-pc API refuses to start unless `grocery.systemdataversion` is
  `ready` at exactly that version (absent = 1). A schema change needing a
  migration bumps both and registers an idempotent, offline migration;
  the cloud's legacy backfills never run on single-PC data.
- Binary rollback is automatic only before a data-changing migration
  starts; after, only finishing or `--restore-backup <pre-upgrade id>`
  (restore.mjs, refuses later sales unless accepted). `repair` with
  another version is refused.
- Stale tabs: the single-pc client sends `WIRE_VERSION` in
  `x-wire-version` (refresh too). Another value, a duplicate or none
  (no single-pc install predates #364) is 409 `CLIENT_OUTDATED` before the
  body is read; health probes and CSP reports are exempt. The client shows
  the owner-approved dialog ("Grocery POS was updated" / "Reload to
  continue.", only Reload; `ClientOutdatedDialog`), keeping basket and
  outbox; the outbox keeps such receipts queued (not blocked). Bump
  `WIRE_VERSION` on an incompatible wire change. Cloud sends no header.
  The procedure still closes Chrome tabs before upgrading.
- Backups record their data version; restore refuses newer, mid-migration
  or below-floor data and migrates older data forward with the registry
  (an upgrade rollback restores to the previous version, no migration).
  Releases' verified manifests live in `state\releases\<version>.json`; a
  rollback re-verifies the previous release against it and refuses,
  leaving it in place, if it changed. No backup-gate override; pre-upgrade
  backups keep the normal 30-day retention (owner decisions 2026-11-15).

**Store settings** (#47, owner decision 2026-11-05)

- Currency remains PHP only; existing centavos are never relabelled as another currency.
  Every nonzero discount continues to require ADMIN PIN approval.
- Authenticated users read settings; ADMIN alone updates an optimistic version, with
  the settings change and allowlisted audit entry committed together.
- The database singleton initializes from the deployment STORE_TIMEZONE. All runtime
  store-calendar reads use the committed database timezone without a process cache.
  Timezone changes require no open shifts and no active offline leases; context
  creation and updates serialize through the settings row.
- New receipts, offline leases and closed Z-reads snapshot store identity and timezone.
  Existing snapshots remain unchanged; legacy receipts without snapshots display
  current last-known identity. Legal/BIR printing remains separate scope.
- The default reorder level is whole displayed units for newly created products only;
  explicit existing levels and the legacy default remain unchanged.
- A bounded terminal label is device-local presentation only, with no permission
  significance. A single-pc LAN terminal (any hostname but `localhost`,
  `isLanTerminal`) can't open a shift until an ADMIN saved its label here
  (`hasSavedTerminalLabel`; ShiftInModal says "Ask an admin…"), client-only
  (#399). Store settings has a "This terminal" card (#502, owner decision
  2026-11-27): "Saved in this PC's browser only; set it on each terminal",
  in single-pc builds the device's address (localhost = the main PC), an empty field and
  "Not set" until saved (no "Lane #1" prefill; the seller sidebar shows
  this saved label or "Not set", never the shift's terminal, #542). No
  label is ever made up (lane1 fix, owner decision 2026-12-04): without
  a saved label the client sends no `terminal`, the shift stores none
  (`terminal` is optional in the shift views, Z-read and list wire
  shapes; `WIRE_VERSION` unchanged), every display shows "Not set"
  (`terminalDisplay`/`TERMINAL_NOT_SET`), the receipt/Z-read
  `storeIdentity.terminalLabel` snapshot records "Not set", and
  ShiftInModal says "this terminal (not set)". `DEFAULT_TERMINAL`
  ("Lane #1") is legacy-only: old rows keep it, unmigrated. The card has its own Save with a success toast and an inline error when
  storage refuses, and a Guest/Incognito warning (best effort: a storage
  quota under 2x the JS heap limit where Chromium reports it, else under
  120 MB; no estimate, no warning; Chrome M148+ reports usage + 10 GiB in
  every profile on purpose, so only older browsers are caught: owner
  decision 2026-11-28, #532, best effort only; the README/RECOVERY "normal
  profile, never Guest/Incognito" advice is the real safeguard). A read-only "Terminals seen" card lists labels from
  shifts and offline leases (`GET /shifts/terminals`, ADMIN,
  `TerminalsSeenResponse`, newest first, at most `TERMINALS_SEEN_LIMIT`
  50; counts recounted over both sources for the final labels; shifts
  with no or an empty terminal are grouped with legacy `Lane #1` rows
  under `DEFAULT_TERMINAL`, shown as one "(no label)" row). Every Store settings save shows a success toast.
  Offline store identity uses last-known authenticated presentation;
  API responses are never cached by the service worker.
- GCash QR (#705, owner decision 2026-12-22): one image for the whole store,
  in its own `GcashQr` row (`gcash-qr.service.ts`), never in `GET /settings`
  or a store-identity snapshot. `GET /settings/gcash-qr` (SELLER, ADMIN)
  answers `{image: {mimeType, data} | null, version}` (null and 0: none).
  `POST` there uploads or replaces and `POST …/remove` removes: ADMIN with a
  live step-up (#310), naming the `version` they replace (409 when stale). A
  removal keeps the row, so versions never repeat; the settings version is
  untouched. Audit `SETTINGS.GCASH_QR_CHANGED` holds `imageSha256` and
  `version` before/after, never the image.
- A pick only previews: a dialog shows the exact image to store (beside
  the current one when replacing), Cancel focused; nothing is sent before
  Upload/Replace. A lost answer or 5xx reloads the QR and reports what the
  server now has. `useGcashQr` ignores a lower version than it holds (a
  restored database shows after a page reload); its requests get 60 s.
- The server takes canonical base64 of a complete PNG or JPEG only, by
  content (`gcash-qr.image.ts`), within contracts `GCASH_QR_LIMITS` (400 KB,
  100–1200 px a side); only that upload gets the larger body limit. The client
  (`utils/gcash-qr-image.ts`) redraws and shrinks the file first, PNG unless
  too heavy, decoding with `createImageBitmap`: an `<img>` shows a cut-off
  file as blank without an error. A picture with practically no contrast
  (light modules on transparent) is refused. Read it with `useGcashQr()`.
