# Fiscal template planning — phase 1

The existing Firestore product admin mutation accepts a fiscal object and uses an optimistic product revision check. The new offline planner prepares the same edit payload shape without applying it. It has no database, network, UI, or Payme side effects.

A version-1 manifest contains templates (id, label, approvalRef, fiscal) and explicit assignments (cat, id, expectedName, expectedRevision, templateId). Each template may be reused for multiple products. Fiscal fields are mxik, packageCode, vatPercent, and optional units, as already validated by the backend. Codes must be obtained from the official catalog and applicable tax/accounting decisions confirmed by the merchant. approvalRef is a reference to that external review, not proof that review occurred. No actual tax codes or default rates are supplied here.

Only missing fiscal data is planned; matching fiscal data is left unchanged. A conflicting, malformed, stale, missing or archived product blocks all patches in the preview. No automatic name-based or category-wide assignment occurs. Before any future apply operation, obtain a current authoritative catalog and revalidate the product identity, revision, approval and scope server-side. Individual existing admin edits use revision checks but are not an atomic bulk apply. Do not run a loop of edits and call it atomic.

Run node --test tests/fiscal-template-planner.test.mjs for six synthetic tests.

Next phases: authenticated template storage with approval lifecycle; admin interface for search, explicit selection and preview; bounded server-side batch application with revision checks; integration with product creation for verified narrow classifications; real catalog audit and fiscal receipt tests. No production changes, no migration, no provider activation.

## Official reference and release boundary

Use the official national catalog https://tasnif.soliq.uz/ and the merchant's accountant-approved classifications. Payme Merchant API fiscal item fields are documented at https://developer.help.paycom.uz/metody-merchant-api/checktransaction/; receipt callbacks at https://developer.help.paycom.uz/metody-merchant-api/setfiscaldata/. Verify each product's classification, package, applicable VAT and any required marking or other attributes before approving a template. A similar product name alone is not sufficient. Do not infer the merchant's tax status or use sample codes/rates in production. This offline phase intentionally does not implement a catalog connector or write API.

Rebased in substance from PR #38 by transferring its three files onto the current integration base; earlier Payme hardening and diagnostics remain intact. No runtime flags or production data changed.

## Phase 2: versioned review lifecycle (offline)

The pure lifecycle module creates drafts with a classification source reference, allows an independent reviewer identifier to approve a specific revision with an approval reference, invalidates approval on any revision, and makes retirement terminal. Assignment previews require both the current approved template revision and existing product revision. Existing fiscal conflicts still block all patches. No inferred bulk classification.

The actor identifiers are inputs to a pure model, not authentication. A future server adapter must derive them from authenticated identities, authorize editor/reviewer roles, enforce distinct actors, persist transitions atomically with revision preconditions, and retain audit history. Reference strings do not prove official classification or actual approval. The module is not wired to runtime, storage, UI, payment processing or any write endpoint. A preview is not authorization to apply. Before applying, re-read both product and template revisions in a bounded transaction. Retiring a template does not alter historical receipts or already assigned product data. Review and correct affected products separately.

Run node --test tests/fiscal-template-lifecycle.test.mjs (six synthetic tests). No actual MXIK codes or VAT defaults are assigned.

## Phase 3: synthetic-only Firestore persistence

The server-only adapter uses the existing raw Firestore transaction runner. It reads the synthetic dataset marker and both the current admin flag and separately provisioned fiscal role inside every transaction. Editor permission creates/revises/retires; reviewer permission approves, and the lifecycle rejects self-approval. Caller actor must come from verified server authentication; never accept it in the request body. Roles are provisioned outside this adapter and it cannot change them.

Storage collections: n99FiscalTemplates (current snapshot), n99FiscalHistory (one revision snapshot per template), n99FiscalRoles (explicit editor/reviewer booleans). A write reads current revision and its matching history, checks the next history document is absent, then commits current and new history together. No deletes, product writes or payment changes. History is append-only through this adapter, not tamper-proof against privileged out-of-band edits. A missing/corrupt current history blocks reads and mutations. Production marker is rejected and production runner write allowlist is unchanged. Direct Firestore client rules remain deny-all in the local rules file.

Run node --test tests/firestoreFiscalTemplates.test.mjs and the existing local Firestore emulator CI workflow. All examples synthetic. No HTTP route, role provisioning interface, UI, live staging or production deployment is included. Before any real storage release, add authenticated server routes and role provisioning, list/history APIs, backup/restore and migration support for these new collections, validate deployed rules and IAM, then separately review production authorization. Never store actual fiscal templates in this synthetic-only dataset.

## Phase 4: protected fiscal admin HTTP API

Four JSON POST routes are available only on the synthetic staging candidate with explicit N99_FISCAL_TEMPLATES=enabled (committed default disabled), candidate enabled, exact staging project and synthetic dataset. Production API always returns 404 for these paths. Existing server authentication determines actor identity; current admin and fiscal role and synthetic marker are checked transactionally in storage. No role-management endpoint.

- /v1/admin/fiscal/list: optional limit (1–20, default 20) and cursor (last template ID); returns items and next cursor. Queries only the fixed template collection; each returned snapshot is checked against current history.
- /v1/admin/fiscal/get: id; returns current record or null.
- /v1/admin/fiscal/history: id and revision; returns the exact saved event or null for a future revision or absent template; corrupt history fails closed.
- /v1/admin/fiscal/mutate: exact lifecycle command (create, revise, approve, retire), expectedRevision and required data. No actor ID supplied by client.

Read routes use read-only transactions, mutation routes use write transactions, and errors are sanitized. Pagination uses document name order and no new composite index. It does not provide snapshot consistency across separate requests. No product assignment, role provisioning, real tax data, backup/restore extension, UI or deployment in this phase. The feature must remain disabled until those release gates are reviewed. Run node --test tests/firestoreFiscalApi.test.mjs and local Firestore emulator CI.

## Phase 5: atomic fiscal assignment (synthetic only)

POST /v1/admin/fiscal/preview takes templateId, expectedTemplateRevision, and products (1–20 explicit entries with cat, id, expectedName, expectedRevision). It returns safe, summary, and templateRevision without writes. POST /v1/admin/fiscal/apply takes the same fields plus batchId. It re-reads the authenticated editor's role, dataset marker, current approved template and its history, and all selected products in one transaction. No automatic category-wide mapping. The existing planner blocks the whole batch on missing, archived, stale, invalid or conflicting products. Matching fiscal metadata is left unchanged. No edits to prices, inventory or other product fields; changed products receive fiscal, revision and updatedAt. The transaction also creates an n99FiscalAssignments audit document recording actor, explicit request, time and result. A matching retry by the same currently authorized actor returns the historical result with replayed=true, not a new validation of current product state; reusing an ID with a different request or actor fails. Reconcile an ambiguous network failure using the same ID and exact ordered selection. No partial success.

The maximum batch of 20 leaves headroom under the existing runner's 56-read and 52-write bounds (including marker, roles, template/history and audit). Larger selections require separately reviewed batches; they are not globally atomic. Preview is not a lock, and apply revalidates rather than trusts preview. Audit collection must be included in future backup/restore and migration; storage is append-only through this adapter, not protection against privileged out-of-band writes. Existing non-fiscal admin product edits are unchanged, so any real release must review their fiscal mutation permissions and provenance too.

Both routes inherit the disabled-by-default fiscal API feature flag, exact synthetic staging gate and production POST rejection. No deployed service or real fiscal data modified. No actual tax classifications or receipt activation. Run node --test tests/firestoreFiscalAssignment.test.mjs and local emulator CI.

## Phase 6: bilingual synthetic fiscal admin workspace

New Expo Router /admin/fiscal screen uses existing N99 glass buttons, cards, gradients, spacing, and responsive web/mobile admin shell. Uzbek/Russian global language setting is supported. Navigation and screen require the staging candidate plus EXPO_PUBLIC_N99_FISCAL_TEMPLATES=enabled; server independently requires N99_FISCAL_TEMPLATES=enabled. Both remain disabled unless separately configured. New POST /v1/admin/fiscal/role returns only the current authorized fiscal editor/reviewer booleans, read-only, with existing synthetic dataset and admin guards. It cannot provision roles.

The screen supports paginated templates (local search/filter on loaded pages), create/revise/approve/retire, exact history revision lookup, fresh synthetic catalog selection (existing 100-product candidate cap), 20-product preview and explicit confirmation before apply. No default tax rates or codes. Product assignments are sent only to the existing atomic API. Pending apply request is stored locally per actor before submission and can be manually retried with identical batch ID after reopening; no automatic replay. This is not a cross-device reconciliation system; review ambiguous outcomes before further work. Template mutations use server revision checks but do not yet have a durable mutation retry ledger.

Run node --test tests/fiscalAdminUi.test.mjs and the existing typecheck/lint workflows. Device/browser layout and accessibility verification, real role provisioning, backup/restore extension, product classification review and production authorization remain outstanding. No live deployment, real fiscal data or payment changes.

## Phase 7: fiscal backup and privileged role control

The existing staging-only read-time export and AES-256-GCM encrypted candidate backup now include seven fiscal collections (templates, history, roles, assignments, role managers, role controls, role changes). Offline validation reconstructs every template revision through the lifecycle, checks the latest snapshot, verifies historic approved revisions referenced by assignments, validates batch counts and product revision increments, and checks role-change chains against current controls and roles. Old snapshots without fiscal collections remain supported. Historical assignment records do not assert that today's product still has that classification. The existing restore tool verifies every written document in a fresh disposable local emulator namespace, never in a real project. An entire restore may use multiple create-only commits; it is not one global atomic commit.

New server-only changeFiscalRole(run, actor, body, now) requires an explicit current admin and separately pre-provisioned n99FiscalRoleManagers grant, synthetic marker, exact target, expectedRole and expectedRevision. It forbids self changes and changes to other managers. Active editor/reviewer grants require the target's current admin flag; full revocation also works after admin removal. Role, version control and append-only event are written in one transaction. The initial revision is zero for previously provisioned roles; subsequent changes reject stale requests even if the role booleans return to a previous state. No manager provisioning API, HTTP route, UI, actual grant, export or deployment in this phase. Manager provisioning must be a separately controlled trusted operation. Historical roles/manager documents are sensitive access-control material: encrypt and restrict backup access, and reauthorize identities before any future real restore. Direct privileged out-of-band writes are outside these application guarantees.

Run node --test tests/firestoreFiscalBackupRoles.test.mjs and local emulator CI. No new dependencies. Production writes, real tax classifications, production restore, runtime role-manager entrypoint and final provider verification remain separate release gates.

## Phase 8: fiscal system integration audit and role manager UI

New opt-in synthetic staging POST endpoints: /v1/admin/fiscal/manager (empty body), /role-target (exact targetUid), /role-change (targetUid, expectedRevision, expectedRole, role; existing privileged mutation). The two read routes are read-only, mutation is transactional; all recheck manager and admin flags, target eligibility and dataset. No account enumeration, self changes, manager changes or manager provisioning. A target with removed admin rights can only have existing fiscal grants revoked. The bilingual /admin/fiscal-roles UI uses the existing N99 design system, exact UID lookup, current role/version, explicit confirmation, and clears stale target data on failure; it never auto-retries a role mutation. The menu link is visible in the explicitly enabled test build; the actual controls require the server manager check.

Audit findings and release gates:
- Existing generic product editing accepted a fiscal patch independently of reviewed templates. When the exact fiscal staging feature gate is enabled, the HTTP product route now refuses all direct fiscal patches including null/removal; ordinary product edits continue. This does not change legacy behavior when the gate is off. Production fiscal write authority must be separately reviewed before activation.
- Runtime uses authenticated UID and transactional role checks; local client Firestore rules deny all. Deployed rules/IAM and identity provisioning are not verified by source review.
- Batch audit history and encrypted backup have local tests. There is no actual live backup, remote restore, tamper-proof external audit or scheduled backup. Existing catalog fiscal values can predate templates; review classification and provenance before production. A syntax-valid code is not tax approval.
- Payme receipt and checkout behavior, fiscal codes, live provider callbacks, migration, device/browser UX and real payment tests remain separate gates. No configuration or live data changed.
- CI at merged PR #50: 421 unit, 13 Firestore, 17 RTDB, 1 restore; dependency gate 0 critical/high, 4 moderate and 1 low. New code requires fresh CI.

Run node --test tests/firestoreFiscalRoleApi.test.mjs. No added dependencies.
