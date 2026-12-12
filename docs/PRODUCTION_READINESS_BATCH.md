# Combined production readiness review (steps 180–204, offline portion)

Use Node 24 and the existing encrypted RTDB backup/key, stored separately and privately:
`node scripts/review-production-readiness.mjs <backup.key> <snapshot.n99backup> [reviewed-manifest.json]`

This one command checks encrypted backup integrity, order links, active fiscal catalog (including zero stock), explicit classification plan coverage, legacy Payme orders, exclusions, existing create-only import capacity and payload size. It uses the existing fiscal planner and importer in offline build mode only. The optional manifest uses the version 1 format documented in FISCAL_TEMPLATE_PLANNER.md. A missing manifest is a blocker, not implied approval. Even a complete plan does not modify missing catalog metadata; review/apply remains separate and authorized. A valid approvalRef is not proof of tax approval. Do not put synthetic staging classifications in real catalog or assume one MXIK applies to all products.

Exit 0 = offline checks passed; 2 = review blockers; 1 = invalid input/backup. Output is aggregate and source SHA256 only, no names, UID, order data, keys, codes or raw exports. No network, no writes. The source hash is not proof of source project or freshness. The existing importer is bounded to 500 total writes and 4 MiB; this tool does not loosen either. If too large, design a separate reviewed migration procedure. No live migration command is issued.

Production is always NO-GO in this report. Independent source freshness, actual merchant/accountant approvals, provider fiscal mapping and rehearsal, writer freeze, IAM/rules/indexes/empty destination, Auth/media recovery and cutover/payment approval remain separate gates. Use the existing production import and backup runbooks; never activate based on this report alone.

PR #56 completed offline fiscal reconciliation tooling. Callback provider confirmation and live fiscal rehearsal remain blocked (176–179). Work on independent catalog and migration preparation may proceed in parallel, without marking those gates complete. Preserve the completed staging cleanup.

Six synthetic tests cover joint review, zero stock, missing/stale classification, import capacity/exclusions, encryption integrity and CLI output/exit codes.