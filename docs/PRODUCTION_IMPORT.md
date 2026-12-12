# Production import — reviewed, not activated

The legacy Realtime Database remains authoritative. This tool targets only projects/optovikn99/databases/(default) at firestore.googleapis.com. It is not part of a Worker and must never run in CI using actual data. The offline review mode requires the encrypted RTDB backup and its separate key and reports counts/exclusions, source SHA256 and write count including an inactive marker. It does not access Google or write anything.

```powershell
node scripts/production-firestore-import.mjs review "$key" "$($backup.FullName)"
```

For the previous 15-document snapshot expect 15 business documents and 1 migration marker, 16 planned writes, zero actual writes. New snapshots may differ. Historical backup root and private settings remain in the encrypted RTDB backup; unknown roots/settings, omitted shop fields, legacy Payme orders without a ledger, oversized plans or invalid links block the operation. No private configuration is imported from settings/private. This is intentionally a small atomic import (up to 500 total writes and 4 MiB serialized commit); larger datasets require a different reviewed migration strategy.

## Gates before apply (not yet approved)

- Confirm owner approval and a maintenance window; stop every RTDB writer (old app, admin, bot, Worker and privileged jobs). Verify this independently. Do not rely on the confirmation string as a lock.
- Obtain a new export of the exact production RTDB, encrypt/verify it, rehearse locally, and compare the fresh hash/counts with the final reviewed plan. Review Auth UID and current stock/orders, independent recoverable backups including Auth hash parameters where applicable, and media/Hosting restore. The encrypted file itself does not prove source project or freshness.
- Verify empty Firestore and ready indexes/rules; restrict IAM so no other privileged process can write the target. Use a separately authorized short-lived operator token, not staging or reader credentials; remove privileges afterward. Do not expose tokens in arguments, Git, chat or logs. The process reads N99_IMPORT_ACCESS_TOKEN only for authenticated operations. No token is needed in review.
- Apply explicitly with the approved source SHA256 and confirmation IMPORT_OPTOVIKN99_FROZEN_SOURCE only after those gates. No live apply command should be issued as a routine test. The commit uses exists:false on every document and never overwrites/deletes. On ambiguous outcome, DO NOT retry apply; verify the exact same snapshot/hash using verify mode instead. Verification compares every planned document including marker, not a full independent inventory of unexpected documents. The initial collection check is not a concurrency lock.
- The marker state is imported-not-active. Neither apply nor verify enables clients or payment, or sets a verified/active marker. Separate release approval, independent reconciliation, full production authentication and write-path tests, switch of all clients to one authority, rollback and fiscal checks remain mandatory. After any new writes to Firestore, rollback requires reconciliation, not blind switching back.

Official API: https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/listCollectionIds and https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/commit .
