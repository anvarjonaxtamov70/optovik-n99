# Fiscal template planning — phase 1

The existing Firestore product admin mutation accepts a fiscal object and uses an optimistic product revision check. The new offline planner prepares the same edit payload shape without applying it. It has no database, network, UI, or Payme side effects.

A version-1 manifest contains templates (id, label, approvalRef, fiscal) and explicit assignments (cat, id, expectedName, expectedRevision, templateId). Each template may be reused for multiple products. Fiscal fields are mxik, packageCode, vatPercent, and optional units, as already validated by the backend. Codes must be obtained from the official catalog and applicable tax/accounting decisions confirmed by the merchant. approvalRef is a reference to that external review, not proof that review occurred. No actual tax codes or default rates are supplied here.

Only missing fiscal data is planned; matching fiscal data is left unchanged. A conflicting, malformed, stale, missing or archived product blocks all patches in the preview. No automatic name-based or category-wide assignment occurs. Before any future apply operation, obtain a current authoritative catalog and revalidate the product identity, revision, approval and scope server-side. Individual existing admin edits use revision checks but are not an atomic bulk apply. Do not run a loop of edits and call it atomic.

Run node --test tests/fiscal-template-planner.test.mjs for six synthetic tests.

Next phases: authenticated template storage with approval lifecycle; admin interface for search, explicit selection and preview; bounded server-side batch application with revision checks; integration with product creation for verified narrow classifications; real catalog audit and fiscal receipt tests. No production changes, no migration, no provider activation.
