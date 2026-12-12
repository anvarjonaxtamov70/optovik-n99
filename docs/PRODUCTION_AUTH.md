# Production Firebase identity foundation

This is an internal module, not an active Worker route. It defaults off and accepts only the optovikn99 project, never the synthetic staging project. It validates the RS256 signature against Google's fixed Firebase signing-key JWK endpoint, checks project issuer/audience, UID, issuance/expiration/authentication time, and then checks the current account through Identity Toolkit. Disabled, revoked, deleted, mismatched or tenant accounts are rejected. No role is inferred from a client claim; admin authorization remains a separate database check. Return value is only the verified UID. Never log the token, provider response or API key.

The production web API key is configured separately as N99_PRODUCTION_FIREBASE_API_KEY. No real key is needed for the synthetic tests. Future production config requires FIREBASE_PROJECT_ID=optovikn99, N99_DATASET=production, N99_PRODUCTION_AUTH=enabled and N99_FIRESTORE_CANDIDATE=disabled. None of these flags deploy or enable a route. No Firebase Auth users are created, deleted, or modified by this code.

Production accepts an absent validSince field only for a cryptographically verified anonymous token with a successful live account lookup and matching, non-disabled, non-tenant account. This matches the missing-boundary behavior covered by Firebase Admin Node SDK auth.spec.ts (verifyIdToken with checkRevoked). Present boundaries remain strictly validated and enforced; non-anonymous missing boundaries still fail closed. Verify real anonymous revocation, disabled/deleted accounts and linked-account behavior before declaring release complete. Before activation verify these assumptions with existing production accounts (including anonymous accounts if supported by the client), check token renewal, revoked and disabled users, correct API key project, and test on the actual Worker runtime. The implementation fetches fresh signing keys and current account status on every request; benchmark latency and quotas before traffic, and consider bounded key caching respecting provider cache headers. Do not cache account revocation state. Independent security review and production authorization checks remain required.

References:
- https://firebase.google.com/docs/auth/admin/verify-id-tokens
- https://cloud.google.com/identity-platform/docs/use-rest-api
- https://firebase.google.com/docs/auth/admin/manage-sessions

No live payments, migration, role changes or deploy are authorized by this PR.
