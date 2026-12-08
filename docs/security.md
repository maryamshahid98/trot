# Security: what is in place, and what is not yet

## In place (and covered by tests in apps/api/test)

| Area | Control |
|---|---|
| Sign-in | Passwords hashed with scrypt, never stored or logged. Same error and similar timing for unknown account, wrong password, locked account. |
| Brute force | 5 wrong passwords lock the account for 15 minutes, also when they are sent together. Open sign-in routes are limited to 20 requests a minute per address, however the address is typed. A reset code takes 5 guesses; one account gets at most 10 codes and 15 guesses in 24 hours. |
| Sessions | Access token lasts 15 minutes. Refresh token lasts 14 days, is random, stored only as a hash, works once, and reuse cancels the whole sign-in. On the website the refresh token is an HttpOnly, SameSite=Strict cookie limited to `/auth` (Secure when `COOKIE_SECURE=true`), so page scripts can never read it, and the access token is kept in memory only. The website marks its calls with `X-Saddlio-Client: web`; a cookie without that header is ignored, and CORS only lets listed sites send it. The mobile apps keep using the body. |
| Token checks | Algorithm pinned to HS256, issuer and audience checked. Tokens signed with another key, with "alg: none", expired, or for another audience are refused. |
| Idle sign-out | A sign-in with no activity for 30 minutes (IDLE_TIMEOUT_MINUTES) ends: the API refuses its access and refresh tokens, and the portal signs the person out and says why. Activity is any request the person makes, counted at most once a minute; the portal also watches clicks, keys, touch and scroll across all open tabs. |
| Password reuse | A new password cannot be one of the account's last 3 (the current one and the two it replaced). It applies to changing it, to a reset by code and to a manager setting a staff password. Only hashes are kept, in password_history. |
| Ending a sign-in | An access token names the sign-in it belongs to and is checked against it on every request, so logout, a password change or reset, and refresh-token reuse end it at once. A token stolen from a still-signed-in session works until that session ends or the token expires (15 minutes). |
| Live account check | Every request re-reads the account. A locked or removed account stops working at once; role and branch changes apply on the next request. |
| Roles | Every route needs sign-in unless marked public. Routes list the roles allowed. |
| Branches | The branch comes from the account, not the caller. A request for another branch is refused. The database enforces the same rule (row-level security as a non-superuser role). |
| Input | Every body and query is checked with zod. Control characters (including a lone carriage return) are refused. Unknown fields are dropped (no mass assignment). Sizes, ranges and formats are limited. |
| Injection | Every query is parameterised. |
| Errors | One filter shapes all errors. Unexpected errors return a plain message and a request id; the detail is only in the server log. |
| Headers | nosniff, no framing, no referrer, no caching, HSTS, locked-down CSP, no X-Powered-By. CORS only for listed sites. |
| History | Ledger, receipts, adjustments and the audit log cannot be edited or deleted. Sign-ins, failures, overrides and password changes are audited. |
| Rate limits | Counters are kept in Postgres, so the limits hold across any number of API servers. Spoofing `X-Forwarded-For` or `X-Real-IP` does not give a fresh allowance. |
| Ownership | A customer reaches only their own family's records. Another family's record answers 404, the same as an id that does not exist, so it does not confirm the id is real (`security.int.test.ts`). |
| Health check | `GET /health` is public and says only `{"status":"ok"}`. No database detail and no schema version. |
| Dependencies | CI runs `npm audit` on production dependencies and fails on a high-severity finding. |

## Not yet done (decide before launch)

- **HTTPS** is handled by the host in front of the API (load balancer or reverse proxy). Do not expose port 3000 directly.
- **Secrets**: JWT_SECRET and the database passwords must come from a secrets store in production. The dev passwords in this repo are for local use only.
- **No one-time-code (OTP) sign-in for customers yet.** Needs an SMS or WhatsApp provider; this is a club decision.
- **No email or phone verification.**
- **Someone who knows a person's email can use up that day's reset guesses**, so the person cannot reset by code until the next day. A manager can still set a staff password.
- **Database backups and point-in-time recovery**, and a restore drill.
- **An independent penetration test** before the public launch.
- **Personal data**: the erase job for deleted accounts (30-day grace) is not built yet.
