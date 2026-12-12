# Production Payme credential-only probe (disabled)

Not a live integration, provider certification, or readiness check. Coordinate a short non-payment request with Payme technical support; confirm the assigned Merchant Login privately (do not assume Paycom). Do not replace any active merchant endpoint or route real customer payments here. Keep existing allowlist and private Production Worker.

All production business flags must remain explicitly disabled. No preflight token may be set. The probe is available only via the existing internal Merchant API service binding, with N99_PRODUCTION_PAYME_AUTH_PROBE=enabled and N99_PRODUCTION_PAYME_AUTH_PROBE_UNTIL set to a future 13-digit epoch milliseconds timestamp no more than 15 minutes ahead. Both default to disabled/empty. Never enable any payment flag. Review deployed configuration and credentials privately before separately authorizing a deployment or enabling forwarding for a supervised probe.

Payme can send a valid JSON RPC non-payment GetStatement request with a numeric id and synthetic time range. Correct Basic credentials intentionally yield HTTP 200 JSON error -32400 (service unavailable); incorrect credentials yield -32504. Invalid JSON or edge rejects can produce other errors. These are diagnostic responses, not a successful merchant test. All methods, including receipt callbacks, are refused; no Firestore calls or token acquisition, no credential or body logging by this feature. Do not conduct real payments or send customer traffic to test the response.

After test or unexpected result, disable gateway forwarding first, then disable the probe and clear its deadline. Verify disabled settings and HTTP 404 from an unlisted source. A deadline expires the probe automatically but does not reset the dashboard variables. Real payment activation and data migration remain separate approvals.

Run node --test tests/production-payme-auth-probe.test.mjs (synthetic keys and mocked network only).

Provider references: https://developer.help.paycom.uz/protokol-merchant-api/skhema-vzaimodeystviya/ and https://developer.help.paycom.uz/protokol-merchant-api/obschie-oshibki/

## Diagnosing a 404

While the short-lived probe is enabled, the Merchant route emits a fixed label with prefix `n99-payme-auth-probe`: dataset, business-flags, preflight-token, deadline-format, deadline-window, login-format, key-format, sandbox-key-conflict, request-shape, request-origin, or ready. No secret, length, URL, header or body is included by this diagnostic. The first failing guard is reported; callers still receive the same 404. When the probe is disabled no diagnostic is emitted.

Use a private Service Binding and intentionally synthetic credentials only while viewing Cloudflare real-time logs (e.g. Wrangler tail). Never send real credentials while tailing; platform event metadata is separate from these application messages. Stop the tail before any real credential test. Share only the fixed label, not full event payloads. If there is no diagnostic, check active version, mode and log connection. Keep public gateway forwarding disabled. Do not relax the origin or credential checks without verified evidence and review. Disable the probe and clear the deadline after diagnosis.

## Private status without tail

With all business flags disabled, use an existing trusted private Service Binding to GET https://internal.test/internal/payme-auth-status with no Authorization header or query. The response contains a fixed diagnostic revision label and boolean configuration checks only. It works with the probe disabled; there is no token acquisition, database access, payment action or secret value returned. The existing gateway does not route this path. Do not expose the production Worker or this diagnostic to the public internet. A valid format does not prove that the secret matches Payme. A disabled probe and blank deadline normally return false for probeEnabled, deadlineFormat and deadlineValid. Keep forwarding disabled. 
