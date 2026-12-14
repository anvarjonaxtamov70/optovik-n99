# Drain review: deployment boundaries and live evidence checklist

**DRAFT / NO-GO.** These three configuration templates are intentionally inert. They are not a live deployment plan or authorization. Existing production and fiscal Control Worker configs, routes, secrets, IAM, credentials and data remain unchanged.

## Candidate topology

| Role | Review-only configuration | Ownership |
|---|---|---|
| Business | backend/wrangler.drain-review-business.jsonc | Calls the two explicit external DO bindings; only business admission/result operations through its gate. No admin secrets or private-control binding. |
| Private control | backend/wrangler.drain-review-control.jsonc | Owns N99DrainJournal; references the separately hosted anchor. No public HTTP route; admin access must be via an independently approved internal service-binding caller. |
| Anchor | backend/wrangler.drain-review-anchor.jsonc | Owns N99DrainAnchor; default HTTP fetch always returns 404. |

All three names are separate from existing production. All write/payment/auth and bootstrap flags remain disabled; the epoch, reviewed commit, keys and private Control origin are intentionally blank. The templates must not be deployed against production. The cross-script DO bindings use the Cloudflare Wrangler script_name contract. A separate anchor Worker limits accidental coupling, not the authority of an account-level administrator. Current implementation still assumes trusted reviewed Worker code and custody of DO namespaces; direct privileged binding calls are not a separate human authorization boundary.

## Live writer coverage matrix

The code review identifies candidate categories, not a complete live inventory. Record actual identities, version IDs, grants, routes, scheduled jobs, freeze and expiry/readback evidence in the private batch. Never fill from assumptions or merely from a green build.

| # | Source | Required evidence before global drain |
|---|---|---|
| 1 | Cash Business Gateway and all alternate public/custom routes | Current gateway target, active deployments and traffic shares; ingress closure; bypass routes absent or blocked. |
| 2 | Production Worker API and admin routes | Exact deployed version, old versions retired, candidate gate coverage and zero active operations. |
| 3 | Media upload/quota path | In-flight quota transaction and external upload lifecycle; no new business writes. |
| 4 | Payme merchant callback and expiry sweep | Actual disabled flags, callback routes and scheduled triggers; outstanding writes drained. Do not activate. |
| 5 | Legacy RTDB, mobile/web releases and Firebase rules | Actual rules and legacy release lock; old clients/queued jobs cannot mutate relevant data. |
| 6 | Google production writer service account | Effective IAM, all key/token issuers, active credentials, latest expiry, propagation and readback. |
| 7 | Fiscal Writer, WIF and execute workflows | Execution disabled, no outstanding claim/mint or credential; exact intent approval later. |
| 8 | Firebase/GCP console and Owner/admin/service-agent paths | Effective grants including inherited policy; retained Owner residual risk explicitly accepted, controlled session/operational freeze. |
| 9 | Managed jobs, Cloud Functions, Cloud Run, Tasks, Scheduler, TTL and imports | Actual configured jobs and in-flight operations; absence or verified pause, not assumed from repository. |
| 10 | Deployment pipelines and other integrations | Pending/queued workflows, old refs, secret access, worker versions and alternate API credentials. |
| 11 | Journal and Anchor custody | Both exact namespace IDs, versions, epoch, bootstrap disabled, verified storage retention and no old namespace replacement. |
| 12 | Firestore receipt collection and read-only observer | Actual Writer/Reader access, receipt integrity under retained privileges, extra write and storage costs, full backup/restore includes receipts and signed evidence retention. |

## Acceptance order (no production actions performed)

1. Review the exact candidate SHA and new CI. Complete local multi-Worker binding rehearsal, including failure of either namespace, stale versions and private ingress.
2. Approve a private service-binding operator route and verify it cannot be reached through the business gateway, workers.dev, preview URLs, custom domains or untrusted Workers. Pin exact namespaces, epoch, commit and real Reader/Owner identities; verify custody, quota/latency and rollback plan.
3. Verify the safe pre-import abort workflow. The existing fiscal seal only proves never-staged in its observed journal. There is deliberately no automatic abort-release route. Before authorizing any separate operational recovery, verify actual execution/WIF disabled, no claim/mint/credentials, old-version fencing and Owner-approved recovery. Do not release on a missing receipt or missing journal.
4. Only after separate change approval, obtain current live inventory and fence all old versions/alternate write paths. Confirm existing cash rollback procedure is compatible with the drain gate; never rollback to an untracked writer during an active hold.
5. Verify effective IAM, real drain zero including external paths, and fresh full backup plus scoped snapshot after freeze. A new empty journal does not count as global zero. Preserve the Auth restore limitation and actual ten private source artifacts.
6. Proceed through the existing final fiscal import operator solely with the exact signed intent and separate production permission. After readback and credential expiry, independently confirm release. Payment remains disabled until its own later approval.

Uncertain positive receipt reconciliation is available only under its pinned signatures and exact held journal. A pending/committing operation after abrupt process loss, missing/conflicting receipt, unknown mint or lost durable storage is a blocked incident; no generic clear, force-release or automatic retry. This deliberately favors correctness over availability.

## Remaining cost and scope

One receipt write per successful business commit and one or more additional Durable Object requests per operation. Actual billing/latency must be measured in an approved isolated environment; no assumed throughput. The fiscal snapshot covers products and audit, not full disaster recovery; receipt collection and external DO evidence require separate retention/restore verification. No live evidence has been collected or certified by this document.
