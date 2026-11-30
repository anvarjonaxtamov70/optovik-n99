# Payme Merchant API — staging integration, phase 1

Status: protocol and domain service only; NO live endpoint, payment activation, database writes, deployment or production migration. The six method names are implemented at the service level against an injected atomic store contract; the fixture is test-only and MUST NOT be deployed. No secret is required for CI.

## Merchant agreement

- Account: `{"order_id":"-N99abcdefghijklmnop"}` (example only).
- Field: order_id, string, case-sensitive, existing 20-character internal order ID (not the six-digit display number).
- Planned endpoint path: `/v1/payme/merchant` (HTTPS URL to be provided only after staging deployment and smoke check).
- HTTP POST, Basic Authentication, JSON-RPC named parameters and integer request ID. Return HTTP 200 with result or error.
- GET redirect uses a server-calculated integer amount in tiyin; never treat a return link as payment confirmation.
- ChangePassword excluded per technician; fiscal details and SetFiscalData require separate agreement.
- Official docs: https://developer.help.paycom.uz/protokol-merchant-api/ and https://developer.help.paycom.uz/metody-merchant-api/

## Why no live route in phase 1

Existing createOrder accepts only naqd and existing inventory reserve is coupled to admin approval. Do not turn cash orders into Payme invoices. The Firestore candidate is isolated from production and the current RTDB store remains authoritative. A direct webhook writing order status would risk double reservations, stale status, and untracked refunds.

## Mandatory next implementation gates

1. Introduce server-owned Payme order creation, separate fulfillment and payment status, immutable amount and fiscal snapshot. Keep cash path unchanged.
2. Implement atomic Firestore adapter using the same order, inventory and ledger transaction. Reserve once in CreateTransaction, keep reservation on PerformTransaction, release on permitted cancellation. Enforce unique active payment, prohibit cash/admin bypass, prevent shipment before paid. Review existing runner read/write limits for 50-item carts and revise or bound safely.
3. Persist ledger in a default-deny collection, with provider time index and complete inclusive GetStatement query (no silent truncation); update backup/restore schema and privacy projection. Check retry after uncertain commit, fail-closed errors, clock skew, exact timeout/cancellation transitions and cleanup for expired abandoned reservations. Confirm provider cancellation reason codes and retry behavior in sandbox.
4. Add separately gated staging-only route and dedicated secrets; keep production disabled. Never deploy fixture. Review rate limits, request deadline, access log redaction and provider IP requirements with Payme. Verify public HTTPS endpoint without accepting real money, then give actual URL to technician.
5. Set test keys through Cloudflare secrets, not GitHub/chat; confirm credentials and account field with technician. Test all six methods in Payme sandbox, parallel requests, last stock, cancellation/refund before and after fulfillment, lost response, duplicates, reconciliation, exact amounts, delivery and fiscal data.
6. Add authenticated mobile redirect and server-verified payment status, admin visibility, two-language UI, deep-link return and real-device checks. No card details stored. Only after independent production readiness, merchant certification, owner authorization and migration plan, activate real payments.

Test fixture serializes mutations and checks rollback; it does not prove actual Firestore atomicity or Payme compatibility. CI green is necessary, not sufficient. No production URLs or secrets are committed.


## Phase 2 — atomic Firestore adapter (pending CI)

- Added guarded Payme order creation using existing server-authoritative quote validation. No public HTTP caller enables it yet. The legacy RTDB Worker still accepts cash only.
- Pending -> reserved -> paid or canceled/refunded. Reservation leaves fulfillment status yangi; successful payment moves it to tasdiqlandi without a second stock debit. Ordinary admin/customer transitions cannot approve unpaid orders or cancel paid orders outside Merchant API. Automated cancellation after tayyor/yolda/yetkazildi is conservatively refused pending merchant agreement.
- Ledger, order and up to 50 stock documents are committed in the same transaction, within the existing 52-write limit. Transaction ID is stored outside customer order projection. Amount is integer tiyin. Provider timestamp is indexed for reconciliation.
- Added actual local Firestore emulator scenario covering competing buyers, checkout default off, admin/customer bypass, duplicate Create/Perform/Cancel and inclusive statement. No live test run by this change.
- GetStatement uses current runner's bounded read budget; 55 or more matching records return system error rather than silently truncating. Full scalable reconciliation must be implemented before production, and staging must stay below that cap for sandbox tests.
- Still no route/deploy/secret or live payment. Backup validator/export/restore must support the new ledger, complete schema and indexes before public endpoint activation. Add endpoint guard, independent expiry cleanup, review account ID type and Payme error mapping, fiscal snapshot, sandbox configuration, and real-device checkout.


## Phase 3 — sandbox route, statement and backup (pending CI)

The staging candidate Worker now dispatches POST /v1/payme/merchant separately from Firebase client routes. All of the following must hold: exact staging project, enabled candidate, synthetic-only dataset marker, N99_PAYME_MODE=sandbox, technician-confirmed N99_PAYME_LOGIN and N99_PAYME_TEST_KEY. Checked-in config has N99_PAYME_MODE=disabled. Auth/validation occurs before the service-account token or database access. No real payment checkout URL or production key is accepted by this design. Actual endpoint deployment is NOT done by this PR.

- Official protocol: https://developer.help.paycom.uz/protokol-merchant-api/ and https://developer.help.paycom.uz/protokol-merchant-api/skhema-vzaimodeystviya/ . Obtain the login explicitly; do not assume a fixed value. Confirm sandbox source IPs and enforce suitable Cloudflare edge allowlist before live activation.
- GetStatement now uses a dedicated read-only Firestore transaction with a 1002-read budget (dataset marker + sentinel query). It returns all matching records up to 1000, or a system error if the sentinel is reached. Normal write/read routes retain the 56-read limit. This is a deliberate staging cap, NOT unlimited production reconciliation; agree the reconciliation window/volume and implement appropriate paging or streaming before live launch.
- Encrypted Firestore exporter now includes n99PaymeTransactions. Backup verifier checks state, amount, transaction ID and bidirectional order links; rejects orphan records and mismatched reservations. The format remains backward-compatible with snapshots without Payme. Use the new verifier and restore tool code for snapshots containing the new collection. Real encrypted export and disposable restore rehearsal are still required.
- Tests added: disabled/production/missing-secret route denial, authentication before DB, statement sentinel, backup ledger export and tamper checks, HTTP route backed by actual local Firestore emulator.
- Before enabling sandbox: review green CI on final commit, take encrypted staging backup, confirm login, test key and account field, deploy reviewed code to candidate only (not RTDB/production), validate actual HTTPS URL, seed synthetic orders using authenticated checkout; never send keys in chat. Disable sandbox if any test fails.
- Remaining release blockers: scheduled expiry recovery and monitoring, production reconciliation capacity, real encrypted backup and restore with Payme records, fiscal details, mobile redirect/status, admin payment UI, actual Payme sandbox acceptance, and production migration/authorization. Paid cancellation remains blocked once fulfillment starts pending agreement with Payme.


## Phase 4 — expiry recovery and operator handoff (pending CI)

- Payme specifies 43,200,000 ms from provider transaction creation, state -1 and reason 4. CheckTransaction now performs the same atomic expiry transition as Create/Perform. Internal maintenance rereads the ledger in a write transaction before releasing stock; paid/canceled rows are unchanged.
- New sparse pendingExpiry field is derived only for state=1 and removed on terminal transition. Sweep selects up to 8 expired reservations per invocation; each uses a separate transaction and failures are counted without logging identifiers. Cron handler requires all sandbox gates plus N99_PAYME_EXPIRY=enabled. No cron trigger is configured and the flag defaults to disabled. Do not turn on without CI, quota review and a backup.
- On a NEW sandbox with no prior Payme transactions the index is populated automatically. If any prior experimental ledger exists, stop and review/backfill pendingExpiry and export metadata under an approved migration; do not silently enable the sweep with missing indexed rows. Alert on failed sweeps and sustained backlog (a persistently corrupt oldest batch may need manual investigation); never fix inventory by blind edits.
- Added unit checks for timeout and paid-state recheck plus real emulator coverage of exact expiry boundary, one-time release and repeat sweep.

### Operator handoff: endpoint registration before credentials

1. Confirm latest PR head passes all CI, preserve current candidate settings/secrets, and obtain encrypted staging backup in private storage. Verify synthetic-only database and default-deny rules. Never replace RTDB Worker.
2. In authorized local checkout, use the reviewed PR branch and from repository root run a **dry run only**: `npx wrangler deploy --config backend/wrangler.candidate.jsonc --dry-run`. Verify the target is optovik-n99-firestore-candidate. Do not use --force or a production config. Dry run does not register an endpoint.
3. Operator reviews actual candidate variables and deploys the reviewed bundle to the existing candidate Worker with existing candidate settings preserved, Payme mode and expiry disabled. Do not overwrite existing secrets or reset unrelated candidate variables. Capture the actual HTTPS workers.dev URL from Cloudflare dashboard/deploy output and verify root identity; POST /v1/payme/merchant returns 404 while disabled. This is the intended fail-closed state, not a passing Payme integration test.
4. Give technician the verified host + /v1/payme/merchant and account field order_id (string, 20-character internal ID). Ask specifically for sandbox login and test key. If technician requires an already authenticated endpoint before opening a sandbox, agree the provisioning sequence with them; do not use a public dummy key.
5. In Cloudflare candidate secret settings insert N99_PAYME_TEST_KEY privately; configure confirmed N99_PAYME_LOGIN and N99_PAYME_MODE=sandbox only after review. Verify authenticated sandbox methods and synthetic orders. Never paste the key into a PR, support chat, logs or command arguments. No production key. Enable an explicitly configured 15-minute cron only after sandbox acceptance, quota review and expiry tests. No live cron or deploy executed by this change.
6. Production remains blocked on complete fiscal metadata, mobile/admin UI, sandbox acceptance, capacity/reconciliation, actual backup restore and owner approval.

Source: https://developer.help.paycom.uz/metody-merchant-api/createtransaction/


## Phase 5 — customer checkout and financial restore (pending CI)

- Authenticated POST /v1/payme/checkout and POST /v1/payme/status accept only an internal order ID. Ownership is verified in the same read-only snapshot as the order and, when present, payment ledger. Missing and foreign orders return the same response. Neither route accepts a client amount, merchant key, return URL or payment status.
- Customer checkout creates a GET redirect on the fixed official sandbox origin https://test.paycom.uz with Base64-encoded merchant ID, ac.order_id, amount in tiyin and order language. Only pending Payme orders can receive a checkout link. Require a valid sandbox N99_PAYME_MERCHANT_ID in addition to all existing sandbox gates before creating Payme orders. No production checkout origin is implemented.
- Status reads remain available to the owner when the checkout gate is disabled (provided the candidate itself is enabled). Inconsistent order/ledger state fails closed. Status response contains no provider transaction ID or personal data.
- Official references: https://developer.help.paycom.uz/initsializatsiya-platezhey/otpravka-cheka-po-metodu-get/ and https://developer.help.paycom.uz/pesochnitsa/ . Callback and verified iOS/Android deep links remain pending technician agreement and actual device tests. A browser return cannot change payment status.
- Added unit checks, actual emulator API exercises, encrypted reserve recovery replay, and create-only encrypted financial snapshot restore in a separate local emulator namespace. Synthetic restore verifies selected documents and does not prove a complete live backup.
- Operator remains responsible for actual Cloudflare deployment and test credential provisioning. Production remains disabled. Remaining: confirm sandbox merchant account type, login, merchant ID and test secret, run actual Payme sandbox certification; integrate app checkout and admin UI, fiscal metadata and verified callback; review production capacity, actual backup and cutover.


## Phase 6 — mobile and admin payment state (pending CI)

- Native iOS/Android checkout can select Payme test only with the explicit `EXPO_PUBLIC_N99_PAYME_TEST=enabled` build flag, the existing Firestore candidate staging environment, and the server sandbox gates. Cash remains the default. Legacy RTDB, production and web checkout do not enable Payme. No secret is used in an Expo public variable.
- Order creation continues the existing idempotent pending-order recovery path; the payment choice participates in the checkout intent. A recovered order uses the confirmed server method, not the latest UI selection. Payme orders go to the order detail page rather than the cash success animation; the cart is cleared only after confirmed order creation, not as proof of payment.
- The order detail displays independent payment state in Uzbek/Russian. Test checkout is opened on explicit customer action and strictly validates origin, encoded order ID and amount. Status check re-reads the authenticated server ledger and refreshes the view. No browser-return or deep-link parameter is trusted. Users can return to the order from history; a canceled order must be re-created to retry. Existing reserved payments remain pending until provider confirmation or expiry.
- Admin detail shows payment status, hides ordinary cancellation for Payme and blocks fulfillment until paid. Fixed a critical regression: generic order transition previously replaced the entire Firestore document and dropped paymeTransaction; it now preserves ledger binding. Added real emulator regression for paid fulfillment and blocked reversal.
- Native browser return and device behavior (including opening the test payment page and foreground refresh) are unverified. Confirm merchant test credentials and endpoint deployment first, then test native flow. Still required: verified callback links, merchant fiscal data, actual Payme sandbox certification, review pending-order cancellation/expiry UX, admin reconciliation UI, production capacity and owner-approved production release.


## Phase 7 — fiscal detail (pending CI)

- Optional staging-only N99_PAYME_FISCAL=enabled requires every selected product to have independently verified fiscal metadata: fiscal.mxik (17 digits), fiscal.packageCode (string), fiscal.vatPercent (integer), optional fiscal.units (positive integer). The admin product API validates the fields; a dedicated admin editing UI and actual product classification remain outstanding. No global default, no assumed VAT rate, no real fiscal codes seeded.
- On new Payme orders, snapshot the actual server-confirmed charged unit prices, quantities, product labels, fiscal metadata and optional shipping in the order document, outside the ordinary customer projection. Validate the sum in tiyin, never double count a discount already reflected in the charged price. CheckPerformTransaction returns detail; CreateTransaction rejects missing or invalid snapshots when required. Existing reserved transactions can still be finalized or canceled; do not change fiscal mode in an active sandbox with pending orders without review.
- Backup validation covers fiscal metadata and exact order totals. Unit/in-memory adapter tests cover missing fields, price tampering, catalog edits after order creation and backup integrity. Real fiscal sandbox receipt issuance is not yet tested.
- Payme documents CheckPerformTransaction detail and optional SetFiscalData (https://developer.help.paycom.uz/metody-merchant-api/checktransaction/ and https://developer.help.paycom.uz/metody-merchant-api/setfiscaldata/). SetFiscalData is intentionally not activated: confirm receipt-ID mapping, callback registration, receipt URL policy and fiscalization terms with the technician. PERFORM and CANCEL must remain separate receipts. No claim of tax compliance.
- Config defaults to disabled. Before sending an endpoint to Payme, deploy the reviewed staging-only bundle with sandbox disabled and verify the exact host and route in the operator's Cloudflare account. No production deployment or secret provisioning by this PR.


## Phase 8 — optional fiscal receipt callback and customer summary (pending CI)

- SetFiscalData is implemented behind a separate disabled-by-default N99_PAYME_RECEIPTS flag and the existing staging authentication and dataset gates. The six required methods remain unchanged. The callback accepts the documented id/type/fiscal_data fields and the documented envelope without RPC request id. Payment and refund receipts use separate ledger fields. Exact retries are idempotent; a failed receipt can transition to success, but successful data cannot be overwritten. Receipt registration never changes payment or inventory.
- Callback params.id is provisionally mapped to the stored Payme transaction ID. The documentation calls this a receipt ID; the technician must confirm that identity mapping, authentication, receipt field formats, retry/error policy and provider QR URL domains before enabling this optional method. Strict validation is intentionally conservative until sandbox acceptance. Receipt URL is retained privately but never returned or opened in the app; only registration status is exposed to the authenticated owner after checking payment status. Admin receipt view and full customer receipt link remain outstanding.
- Backup validator checks fiscal receipt states and canonical stored data. Added unit tests for auth, retry, separate refund data, failed-to-success registration and client parsing. No actual Payme callback or real tax receipt has been tested.
- Source: https://developer.help.paycom.uz/metody-merchant-api/setfiscaldata/
- Next critical external dependency: verify Cloudflare candidate worker deployment from the operator account, preserve current environment variables/secrets, then provide the actual HTTPS endpoint and order_id account schema to the technician. No production changes; flags remain disabled. Do not send a guessed endpoint or publish secrets. Confirm fiscal codes per product and actual VAT treatment before real payment.
