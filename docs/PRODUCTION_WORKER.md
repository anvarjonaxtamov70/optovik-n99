# Production cash-only Worker (not deployed)

This separate entrypoint composes the production identity verifier, dedicated writer credential, atomic dataset/cutover guard, and existing business API. It does not change the staging Worker or legacy RTDB. The new wrangler.production.jsonc disables workers.dev and preview URLs, defines no public routes, and defaults all activation flags off. Do not deploy or enable it as part of routine testing.

Allowed business routes are explicitly enumerated. Payme checkout/status/callback, SMS, Telegram and Studio are not dispatched. The root response reports configuration only, not verified readiness. Every business request authenticates the production Firebase identity; the transaction rechecks the active dataset marker before business logic. Existing role/ownership checks remain in the domain handlers. Staging API response metadata remains unchanged.

The separate n99-production-writer service identity is required; a staging key or reader key cannot be substituted. The credential is server-only, not in a client, repo, command line or logs. Prefer short-lived credentials where available. Review least-privilege IAM, account key policy and rotation before setting a secret. The application-level write allowlist does not replace IAM. The current implementation fetches a fresh OAuth access token per request; test latency, quota consumption and caching strategy before activation.

Before enabling: reconcile fresh frozen source and Firestore, verify all legacy writers are stopped, finish independently recoverable backups, confirm rules/indexes/IAM, test real identity compatibility, verify all business routes with an emulator and actual Worker runtime, agree on a cutover and rollback with the owner. Keep production writes and all routes disabled until these gates pass. The marker must never be manually activated merely to make tests pass. Payme needs its own guarded production transaction path, fiscalization, reconciliation, expiry and provider tests; this PR does not implement them.

Local synthetic tests: node --test tests/production-worker.test.mjs. No production network, keys, writes or deployment are needed for these tests.
