# N99 logical backup review — NOT READY FOR LIVE DEPLOYMENT
Based on PR87 commit 060d902790da03b5deff7ef61d265f449731ccca. Additive draft branch only. No production configuration, traffic, IAM, secrets, fiscal or Payme change.

Cloudflare's native SQLite export returned 401/10023 with active read tokens. The alternative captures all known application KV data for the exact held, zero-in-flight journal and matching consumed anchor. It is **not** a SQLite database/WAL export, globally atomic multi-DO snapshot, historical custody proof or authorization to release. It does not fill missing original evidence or sign anything.

The review hosts are separate entrypoints, intentionally absent from all Wrangler configurations. The backup path requires the existing private control and internal-admin capabilities plus a distinct backup-only secret, disabled bootstrap, an explicit enable flag and the exact epoch/window/batch/reviewed commit. The anchor public entrypoint remains 404. The normal business Worker receives no backup secret or binding. Both snapshots are read twice and rejected if changes are detected; this is a stability check, not a claim of cross-object atomicity. Unknown keys, unsafe values, nonzero inflight, alarms, size overflow or unavailable anchor cause failure. The code only reads DO application KV, never writes to the DO and contains no live restore implementation.

## Acceptance
- Run only new synthetic tests: node --test tests/production-drain-backup-review.test.mjs.
- Test actual isolated SQLite-backed DOs with the existing pinned Miniflare package: N99_MINIFLARE_ENTRY must point to the package entry, then node --test tests/production-drain-backup-review.workerd.mjs.
- Require new review and exact owner approval before any live Worker revision, binding, feature flag, credential or namespace change. Do not deploy these review hosts now. Confirm old-version and alternate caller fencing and independent namespace identity/custody before interpreting a live capture.
- For a later approved live capture, write privately with restrictive file permissions and preserve exact request, namespace IDs, deployed versions, response bytes and digest. Never put live payloads or secrets in GitHub or CI logs. Rehearse actual isolated restoration separately; synthetic reconstruction is not a real backup restore.
- Keep original PR87 recovery contract and original signed evidence unchanged. GCP historical coverage remains unverified. No force-release, fake evidence, traffic change, live restore or Payme activation based on a logical archive alone.
