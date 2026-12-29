# Chhota — short links with click stats and QR codes

`https://YOUR-DEPLOYMENT/<word>` redirects (302, not cached) to the long link and logs the click: day, country (from Cloudflare), device and source site. Bots and chat-app link previews are not counted. Every link has a QR code in the dashboard. Priced in rupees: Free, Pro ₹149/month, Business ₹499/month.

## Stack (Cloudflare only)
- **Workers** – in front of every path (`run_worker_first`): short-link redirects, dashboard API; other paths fall through to static assets
- **Workers Static Assets** – landing page and dashboard
- **D1** – database `chhota` (schema in `migrations/`)
- **Housekeeping** – about 1 in 100 requests cleans up (sessions, rate limits, clicks older than 400 days)
- Safety: only http/https targets, no links back to this site, no links with passwords inside, per-user creation limit, admins can turn off a link by its short word (Overview page)

## Deploy (Cloudflare Workers Builds)
1. Workers & Pages → Create → Import a repository → this repo, project name `chhota`.
2. Build command `npm install`, deploy command `npx wrangler deploy`.
3. D1 id is in `wrangler.jsonc` and the schema is applied. Fresh database: `npx wrangler d1 migrations apply chhota --remote`.

## Settings (Worker → Settings → Variables and secrets)
| Name | Type | Needed for |
|---|---|---|
| `ADMIN_EMAILS` | secret | Emails that see Admin and can turn off links |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | secret | Paid plans (`rzp_test_` keys first) |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | text / secret | Optional bot check on sign-up |

## Tests
```
npm install && npx wrangler d1 migrations apply chhota --local && npx wrangler dev
node test/smoke.mjs http://localhost:8787
```
45 checks: auth, access control, cross-site blocking, unsafe targets, plan gates, redirect, capitals, bot filtering, device and source stats, editing, search, moderation guard, static files, deletion.
