# Release checklist

For the first release, and after that for every release (the lines marked ↻). A line is done when someone has seen the result.

**State today: not ready for real customers.** SMS, payment and map services are simulators, the legal texts are placeholders, and no server exists.

## Must be solved first

- [ ] SMS provider connected and tested with real phones on several networks. The API refuses to start in staging or production with the simulator
- [ ] Payment provider connected, or the decision to start without online payment: `PAYMENT_ADAPTER=none`
- [ ] Maps: either a provider, or the decision that the simple map is enough: `MAPS_ADAPTER=sketch`
- [ ] Terms, privacy page, refund rules and the rules for late cancelling reviewed by a lawyer
- [ ] Kramik’s name checked as a trademark and the domain registered
- [ ] Penetration test, or at least a review by someone who did not write the code
- [ ] Review with a screen reader, and of the Hindi texts by a native speaker

## Security

- [ ] `APP_ENV=production`. The program itself then refuses simulators, placeholder secrets, plain `http` and the local database password
- [ ] Every secret is new, 32 random bytes, different from the others, and only in the secret store ↻ (yearly, and when someone leaves)
- [ ] Only the web server can be reached from the internet. API port 4100, database, Redis, ClamAV and `/metrics` cannot
- [ ] TLS at the load balancer, `http` sent on to `https`, HSTS switched on once everything works
- [ ] `TRUST_PROXY_HOPS` is the real number of proxies. Otherwise limits per address can be avoided, or hit everyone at once
- [ ] The programs use the database user from [app-role.sql](../infrastructure/postgres/app-role.sql), not the owner of the tables
- [ ] `STAFF_SECOND_STEP=required`, two administrators, no demo users (`pnpm db:seed` refuses to run there)
- [ ] `pnpm audit --prod` has nothing high or critical ↻
- [ ] Uploads are scanned: an EICAR test file is refused ↻

## Data

- [ ] Backups every day plus continuous archiving, encrypted, kept in another account
- [ ] A restore has been practised this quarter on the real backup, and the time was added to [RECOVERY.md](RECOVERY.md) ↻
- [ ] Deletion and retention periods decided and written in the privacy page

## Every release ↻

- [ ] CI is green for exactly this commit: format, lint, types, unit, integration, browser, images
- [ ] The release notes say what changes for customers and shops
- [ ] Migrations read by a second person. They only add, or the change is split over two releases
- [ ] A backup from the last hour
- [ ] Staging runs this version, and the smoke test there passes
- [ ] The steps in [DEPLOYMENT.md](DEPLOYMENT.md), with someone who can go back to the version before
- [ ] An hour of watching the health page and the alerts afterwards
