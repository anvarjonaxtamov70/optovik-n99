# Local fiscal transaction rehearsal

PR68's dormant core is exercised through the actual Firestore REST transaction runner, fixed loopback and demo-n99-firestore only. CI starts a separate fresh emulator process after the existing migration/fulfillment rehearsal, with no import/export or real project. The test asserts an empty marker before seeding a synthetic production-shaped marker. Fake product and approval references are test-only; no real tax codes, credentials, or authorization.

Run:
`npx --yes firebase-tools@14 emulators:exec --config backend/firebase.firestore.local.json --only firestore --project demo-n99-firestore "node --test tests/fiscal-import.emulator.mjs"`

Eight sequential subtests: isolated seed and host boundary; stale/unreviewed/invalid actor refusal; dataset/payment marker and direct client read denial; precommit fault after two buffered writes; atomic apply/readback (including zero-stock, null/absent fiscal and an existing match); idempotent replay; rollback with independent approval, readback and replay; later inventory edit blocks rollback. The eight plus parent grouping are reported by Node as nested tests. No live runner is wired; this is not a real Production write, accountant sign-off, external permission check, or proof of ambiguous network commit recovery. A dedicated production capability, backup/restore audit coverage and explicit owner authorization remain separate release gates.
