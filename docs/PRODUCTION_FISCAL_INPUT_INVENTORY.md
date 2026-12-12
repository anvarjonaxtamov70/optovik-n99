# Fiscal operator input inventory (offline, non-authorizing)

Run on Linux as the non-root operator:
```sh
node scripts/production-fiscal-input-inventory.mjs /private/evidence
node scripts/production-fiscal-input-inventory.mjs /private/evidence /private/scoped-snapshot.bin /private/scoped-snapshot.key
```
Paths are examples. Do not create placeholder files. The existing private-file reader checks regular files, ownership, link count, size, permissions, and stable reads. Protect parent directories independently. No network, token issuance, approval signing, database access, or output file writes. Report contains fixed evidence labels and statuses only, not paths or contents. Exit 2 means input incomplete; exit 1 means usage/runtime failure. Exit 0 means structurally readable inputs only, NOT readiness or authorization.

The ten names are shared with the existing packet module. READABLE means bytes exist, not that they are true, fresh, complete or independently approved. MISSING and UNREADABLE are blockers. A scoped snapshot must have the N99FISCAL1 envelope and pass authenticated decryption and existing schema validation; a raw document backup is not that envelope. Snapshot validation is offline and cannot prove freshness, external hash binding or maintenance status. Do not mint a snapshot or grant permission from this inventory; existing packet and host gates remain mandatory. Production authorization is always false. No runtime or feature flags modified.
