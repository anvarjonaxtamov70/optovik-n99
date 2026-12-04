# Production Payme credential-only probe (disabled)

Not a live integration, provider certification, or readiness check. Coordinate a short non-payment request with Payme technical support; confirm the assigned Merchant Login privately (do not assume Paycom). Do not replace any active merchant endpoint or route real customer payments here. Keep existing allowlist and private Production Worker.

All production business flags must remain explicitly disabled. No preflight token may be set. The probe is available only via the existing internal Merchant API service binding, with N99_PRODUCTION_PAYME_AUTH_PROBE=enabled and N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL set to a future 13-digit epoch milliseconds timestamp no more than 15 minutes ahead. Both default to disabled/empty. Never enable any payment flag. Review deployed configuration and credentials privately before separately authorizing a deployment or enabling forwarding for a supervised probe.

Payme can send a valid JSON RPC non-payment GetStatement request with a numeric id and synthetic time range. Correct Basic credentials intentionally yield HTTP 200 JSON error -32400 (service unavailable); incorrect credentials yield -32504. Invalid JSON or edge rejects can produce other errors. These are diagnostic responses, not a successful merchant test. All methods, including receipt callbacks, are refused; no Firestore calls or token acquisition, no credential or body logging by this feature. Do not conduct real payments or send customer traffic to test the response.

After test or unexpected result, disable gateway forwarding first, then disable the probe and clear its deadline. Verify disabled settings and HTTP 404 from an unlisted source. A deadline expires the probe automatically but does not reset the dashboard variables. Real payment activation and data migration remain separate approvals.

Run node --test tests/production-payme-auth-probe.test.mjs (synthetic keys and mocked network only).

Provider references: https://developer.help.paycom.uz/protokol-merchant-api/skhema-vzaimodeystviya/ and https://developer.help.paycom.uz/protokol-merchant-api/obschie-oshibki/
