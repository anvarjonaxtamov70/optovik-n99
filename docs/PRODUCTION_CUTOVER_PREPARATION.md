# Cutover preparation — offline and emulator only

This package does not freeze the live source, import, deploy or activate anything. The legacy RTDB remains authoritative.

## Compare the actual two encrypted snapshots

Node 24: `node scripts/review-cutover-snapshots.mjs <old.key> <old.n99backup> <new.key> <new.n99backup> <draft.json>`. Use the original reviewed backup and the newly captured backup, with their own keys. The local draft is the exact N99 five-headlight draft generated from the first backup (DRAFT_NOT_APPROVED). The tool validates its source hash and exact five article identities, checks byte equality separately from deep JSON equality, reports aggregate changed products/orders/root counts, and simulates fiscal assignments only when the product set and contents still match. No source output, network or writes. Exit 0 = draft remains usable for simulation, 2 = product drift/review required, 1 = invalid input or refused plan. Neither equality nor a successful simulation grants fiscal approval, source freshness, or authority to migrate. If any products changed, review again rather than refreshing expected revisions blindly.

## Maintenance freeze artifact

database.freeze.rules.json is derived from database.rules.json with every .write set false; all reads, indexes and validation expressions are preserved. firebase.freeze.json is separate and not used in any existing deployment workflow. An emulator test checks customer and admin denials plus read access. Do not apply it before the owner approves the maintenance window and the live rules are independently exported and compared. This **only freezes rules-governed clients**; service accounts, Admin SDK, REST admin credentials and other privileged writers can bypass it. Stop/disable those separately, including queued jobs and old Workers/bots. Export final snapshot only after actual freeze is independently verified. Keep the exact live pre-freeze rules for rollback, not merely a repository file. No live freeze command is included.

## Ordered release gates

1. Complete private snapshot comparison; review catalog differences, Auth UID/media backups, actual live rules, indexes, IAM and writers. Secure media upload remains a feature gap in the cash client. Confirm pending legacy orders and inform owner about local cart reset. Obtain owner-approved maintenance window.
2. Freeze all writers, verify source quiescence independently, export and encrypt the final snapshot, review exclusions and compare against earlier evidence. Confirm empty exclusive Firestore destination and production credential scope.
3. Owner approval for exact final source hash and atomic create-only import (existing PRODUCTION_IMPORT.md). Independently compare full destination inventory and expected fields; ambiguous outcome => verify only, no retry. Keep imported marker inactive.
4. Obtain separate cash cutover approval, reviewed marker/flag procedure, owned gateway host and real mobile/browser tests. Do not enable payments or publish automatically. Before any Firestore writes, rollback may restore the exact pre-freeze rules after owner review; after writes, reconciliation is mandatory before rollback.
5. Fiscal/Payme approval and actual callback/receipt validation remain separate. A local simulation is not a real receipt. No unapproved fiscal overlay is included in the import.

CI adds an explicit cash-only production-mode bundle build for web/iOS/Android, without credentials, uploads or deploy commands. Build success is not device/runtime validation.
