# Payment troubleshooting

## Paynet request handling

`src/server/services/paynetService.js` calls mailorder create and transaction
check using Node's fetch. Each request has a 30-second deadline covering both
response headers and the complete body. No TLS version override is applied.

| Error code | HTTP status on initialize | Meaning |
| --- | --- | --- |
| `PAYNET_TIMEOUT` | 504 | The application deadline expired. |
| `PAYNET_NETWORK_ERROR` | 502 | Fetch or response-body reading failed. |
| `PAYNET_INVALID_RESPONSE` | 502 | The response was not valid JSON. |
| `PAYNET_HTTP_ERROR` | 502 | Transaction check answered with a non-OK HTTP status. |
| `PAYNET_CHECK_REJECTED` | 502 | Transaction check answered HTTP 200 with a provider code other than 0 (success) or 100 (earlier success); the code travels as `providerCode`. |
| `PAYNET_REJECTED` | 502 | Mailorder create answered with a non-OK HTTP status, or HTTP 200 with a provider code other than 0/100. |
| `PAYNET_NO_PAYMENT_URL` | 502 | Mailorder create returned no payment URL. |

For the last two the log line (`paynet: mailorder create rejected` /
`... returned no payment URL`) holds the HTTP status, response keys, the
provider code and at most 120 characters of the provider message.

## Session expiry

A pending session whose TTL ran out is not closed blindly: the maintenance
tick first runs a transaction check by reference, because the server callback
may have failed or never arrived.

- Paynet shows the payment: it is processed like a success callback (order
  created, or parked for review on an amount or reference mismatch).
- No transaction: HTTP 200 with code 1 (unsuccessful) or 12 (no data), HTTP
  404 with `result_code` 12 ("İşlem bulunamadı", what the live API returns for
  a reference that was never paid), or code 0 with no rows or no successful
  row: the session expires and its stock is released.
- Paynet cannot tell (timeout, network, invalid answer, any HTTP error status
  such as 5xx/429/401, or HTTP 200 with code 7 unauthorized, 8 server error,
  10 timeout, 11 bad request, a missing or an unknown code): the session stays
  pending and keeps its stock; it is checked again every minute and parked as
  `PAYNET_UNVERIFIABLE` 30 minutes after the TTL, which alerts the owner.
  Code meanings come from Paynet's public docs and were not confirmed with
  Paynet support (2026-12-08); the code errs on the side of keeping stock.

The server callback answers HTTP 500 when processing fails (for example the
database is unreachable), so Paynet can deliver it again.

The service logs `paynet: API request failed` with `referanceNo`, `xactId`,
endpoint, phase, elapsed time, HTTP status when available, `errorCode` and
`causeCode`. Phases are `request`, `read_body` and `parse_json`. The request
phase does not distinguish DNS, TCP and TLS failures.

Raw request/response bodies and payment URLs are excluded from these service
diagnostics. Do not add authorization headers, customer details or raw error
objects to the logs.

A timeout does not prove that Paynet rejected the request. Mailorder POSTs are
not automatically retried. Check the provider's records before replaying an
ambiguous operation. A transaction verification failure can send an existing
payment session to manual review; verify the payment before asking a customer
to pay again.

## Investigation

1. Record the timestamp and timezone, affected reference, HTTP status, current
   release and Node version. Correlate application and reverse-proxy logs.
   An HTTP 504 may come from the application deadline or from the proxy;
   check the service error code and proxy error log.
2. Verify that the running process and `current` point to the expected release.
   Source-file edits do not change an already built Next.js server bundle.
3. Compare unauthenticated GET requests to the provider and control hosts from
   the affected server. Keep the hostname so SNI and certificate checks remain
   valid. Do not create payments as a connectivity probe.

   ```bash
   date -u
   for url in https://api.paynet.com.tr/ https://www.cloudflare.com/ https://www.google.com/
   do
     curl -4 -sS -o /dev/null \
       --connect-timeout 10 --max-time 25 \
       -w "target=$url http=%{http_code} ip=%{remote_ip} dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} first_byte=%{time_starttransfer} total=%{time_total}\n" \
       "$url"
   done
   ```

4. Repeat a small sample. A single successful request does not establish a fix.
   Curl timings are measured from the start, not the duration of each phase.
   A GET connection check does not validate a payment POST or business logic.
5. If curl and Node both fail for the provider while controls succeed, collect
   the time window, destination, source address and failure phase for provider
   or hosting support. Do not attribute a reset to a specific device without
   supporting network evidence.

Do not disable certificate validation or change the whole process's TLS
settings to work around an unconfirmed cause.

## Deployment and rollback

Releases go out with `npm run gate` and `npm run deploy` (see
`docs/operations/deploy.md`). The app runs as a Docker container on the VPS
behind host nginx; the previous release stays available for
`npm run deploy -- --rollback`.

Before deployment, check the diff against the live commit
(`npm run deploy -- --status` shows `current-sha`); `npm run gate` runs lint,
tests and a production build. The deploy builds a new image, waits for
`/api/health`, switches nginx only when the new slot is healthy, and keeps the
previous slot for `npm run deploy -- --rollback`. After a change, check the
application, logs (`docker logs --tail 100 ceplife-<blue|green>`) and the
payment flow.

## Local checks

```bash
npx vitest run src/server/services/paynetService.test.js
npx eslint src/server/services/paynetService.js src/server/services/paynetService.test.js
```

The tests mock fetch and do not contact Paynet. Build verification in an
environment without production settings is useful for compilation, but its
output is not a production deployment package or an end-to-end payment test.
