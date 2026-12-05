# Fiscal callback transport audit

Official contract: https://developer.help.paycom.uz/metody-merchant-api/setfiscaldata/ documents SetFiscalData without an outer RPC id, success result and simple error object. PERFORM and CANCEL are independent receipts.

The transport now recognizes authenticated fiscal callbacks even when the receipt flag is disabled and rejects them consistently with method-not-found before service invocation, with or without an outer RPC id. The existing authenticated enabled callback validation and response structure remain intact. All fiscal success/error responses now carry nosniff along with no-store. Ordinary Merchant RPC errors remain multilingual. Invalid JSON, authentication failures and disabled business service retain their existing generic transport responses; actual provider retry/error expectations still require confirmation.

Six synthetic tests exercise the documented envelope, disabled flags, authorization, malformed payloads, fixed error messages and unchanged Merchant RPC error contract. No storage schema, payment state, stock, credentials, deployment or feature flags changed. No real fiscal callback was sent.

External gates remain: confirm the relationship of Payme receipt params.id to Merchant transaction id for this cashbox, callback authentication/IP sources, real test receipt and refund evidence, actual retry behavior, and independent provider export for reconciliation. Do not guess the mapping or enable production.