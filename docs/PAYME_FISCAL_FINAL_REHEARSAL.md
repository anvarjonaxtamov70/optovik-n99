# Payme + fiscal release rehearsal — 2026-12-04

Baseline: integration/studio-payme-staging merge 83d99449834aab4668db6916cad5f5c4a09426ca (PR #52). CI evidence on its reviewed head: 431 unit, 14 Firestore emulator, 17 RTDB rules, 1 restore check; zero critical/high dependency findings; 4 moderate and 1 low remain. This is source/CI review, not a live deployment audit.

## Release boundary

NO-GO for production payments/fiscalization. The committed production config has business writes, Payme, auth probe, fiscal, receipts and expiry disabled; gateway forwarding disabled; candidate flags disabled by default. These are repository settings, not verified current remote configuration. The actual production Worker was last rehearsed separately with an auth-only probe; do not interpret local authentication or prior sandbox acceptance as provider production certification. Legacy RTDB remains the intended authority until approved cutover. Never change endpoint, credentials, markers, IAM, real data, or activate payments as part of this checklist.

### Source audit findings

- Merchant RPC authentication, order ownership, integer tiyin, immutable detail, atomic inventory and ledger, retry, expiry and cancellation are covered by existing tests. Refund after fulfillment begins is intentionally refused pending merchant policy.
- Fiscal template/role API is synthetic-staging only, explicitly opt-in; the production Worker has no such routes. Production fiscal data workflow and provenance, including direct product edits, are unresolved. Do not copy synthetic documents or roles into production. Agree reviewed classification import or design a separate production-authorized path; validate all active products including zero stock.
- Fiscal receipt callback stores separate PERFORM/CANCEL metadata, not authorization. Provider documentation describes params.id as receipt ID, while our adapter looks up the Merchant transaction ID. Obtain confirmation of mapping, callback auth, actual payload, retry and receipt status semantics for this cashbox. Do not guess mapping or activate callbacks before that.
- Production import is bounded create-only (500 writes including marker, 4 MiB), not an unlimited importer or a writer freeze. Obtain fresh encrypted backup and verified counts, independently freeze all writers and confirm identity/media/rules/indexes/IAM. Legacy paid orders without a trustworthy ledger are a blocker. Production restore is not implemented by the staging backup tool.
- GetStatement has 1000-record cap; compare independent complete provider and merchant statements and agree window/capacity. Separate fiscal and settlement reconciliation needed. Expiry and drain must be tested operationally; do not hard-disable a live endpoint with outstanding transactions.
- Dependency findings require triage; real phone/browser behavior, permissions and deployed config are unverified. No credentials, actual tax codes, real requests or actual money in this PR.

## A. Local CI (no cloud credentials)

Run npm ci using the lockfile, then the existing mobile/rules and dependency workflows. Run the existing Firestore rehearsal workflow on a disposable local emulator. New integrated test links manager role grants, independently approved template, atomic assignment and retry, order and checkout, HTTP Merchant RPC reserve/perform/refund and receipt callbacks, owner status, stock restoration and encrypted create-only restore. The auth stub and fake Merchant key are confined to tests; this does not demonstrate external Firebase ID token or Payme provider acceptance.

PASS only if all jobs green on exact reviewed commit; no failed/skipped new test. Do not substitute a production project for emulator.

## B. Controlled staging rehearsal (separate owner-approved action)

1. Record candidate version, exact staging project/marker, current gateway/production disabled state, known sandbox credentials stored privately, and verified staging encrypted backup. Check the existing sandbox endpoint/cashbox; do not edit production endpoint or use production key. Agree isolated synthetic fixtures and cleanup. If not proven synthetic-only, STOP.
2. Deploy reviewed candidate version only if authorized; enable only the necessary candidate/test flags temporarily for the scoped rehearsal. Configure test-build UI independently. Do not deploy production. Confirm actual project, role permissions, marker, and no actual money.
3. Provision a test manager with separately authorized trusted operation and two distinct test admin identities. Verify ordinary admin cannot grant, manager cannot self-grant, editor cannot self-approve. Create synthetic template, approve, preview, apply 2 products (repeat exact batch and verify no duplicate changes); introduce stale version and require zero writes. Validate UI UZ/RU on phone and desktop. Never use sample fiscal codes for real tax registration.
4. In Payme Sandbox use the designated TEST_KEY and Merchant ID, not production credentials. On dedicated synthetic orders verify all six Merchant methods, amount mismatch, missing order, repeated create/perform/cancel, one-unit contention, expiry and exact before/after stock. For fiscal callbacks use provider-approved test procedure only; separately test controlled synthetic callback in isolation. Verify owner status and no unapproved order fulfillment. Confirm refund before payment (-1) and after payment (-2) with distinct receipt metadata only for the latter. If real tax receipt may be registered, STOP and obtain provider/accountant approval first.
5. Verify encrypted staging snapshot, restore into disposable local namespace, compare every selected document and reconcile complete test statement independently. Remove only approved synthetic fixtures or preserve for audit; disable temporary flags after confirming no pending test transactions. Verify production/gateway unchanged. Store evidence without secrets or personal details.

## C. Production readiness (NOT authorized by this document)

Require provider/accountant written confirmation of fiscalization authority, number of distinct MXIKs and actual mapping, package/units/VAT and shipping, callback identity, receipt issuance, refunds and provider IP list. Verify live configuration, permissions, actual backup/restore strategy, final migration scope, deployment versions, read-only statement comparison, operator drain and incident recovery. Run staging rehearsal first. Cash-only cutover and payment activation are distinct explicit approvals. Real-money test only after cutover, provider coordination, owner-approved amount and rollback/reconciliation procedure; never improvise. Keep all production flags off now.

References:
- https://developer.help.paycom.uz/metody-merchant-api/checktransaction/
- https://developer.help.paycom.uz/metody-merchant-api/setfiscaldata/
- https://developer.help.paycom.uz/pesochnitsa/
- docs/PRODUCTION_IMPORT.md, PRODUCTION_PAYME_DRAIN.md, PRODUCTION_PAYME_RECONCILIATION.md, PRODUCTION_FISCAL_READINESS.md, FISCAL_TEMPLATE_PLANNER.md.
