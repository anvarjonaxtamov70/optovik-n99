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
