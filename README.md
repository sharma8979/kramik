# Kramik

Less waiting. More living. A local-services marketplace with booking and live queues, for India.

**In development.** Working today: search and business pages, booking for a fixed time or the live queue, live tracking, check-in and service PIN, starting and finishing, reminders, the waiting-room screen, drop-off work, the provider's queue and calendar, provider registration and set-up, admin review, sign-in and roles, payment at the shop, simulated online payment, refunds and receipts, reviews, complaints, reports, and the administrator's pages. It can be installed on a phone. SMS, online payment and maps have no real provider. [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) has the exact state.

## Requirements

- Node 22.12 or later in the 22 line
- pnpm 10: `npm i -g pnpm@10`
- Docker Desktop (Windows) or Docker Engine with Compose (Linux), running

On Windows, keep the repository outside OneDrive. Syncing `node_modules` and build output slows installs, builds and tests.

## Set up

Windows PowerShell:

```powershell
Copy-Item .env.example .env
pnpm install
pnpm infra:up
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Linux:

```bash
cp .env.example .env
pnpm install && pnpm infra:up && pnpm db:generate && pnpm db:migrate && pnpm db:seed && pnpm dev
```

| Service       | Address                        |
| ------------- | ------------------------------ |
| Web           | http://localhost:3100          |
| API           | http://localhost:4100/api/v1   |
| API reference | http://localhost:4100/api/docs |
| PostgreSQL    | 127.0.0.1:55432                |
| Redis         | 127.0.0.1:56379                |

`pnpm health` checks a running stack. `pnpm infra:down` stops the containers and keeps their data.

## Demo sign-ins

Development only. No SMS is sent: the sign-in page shows the code. All seeded businesses are fictional.

| Role                      | Mobile      |
| ------------------------- | ----------- |
| Customer                  | 90000 00001 |
| Business owner            | 90000 00002 |
| Receptionist              | 90000 00003 |
| Professional              | 90000 00004 |
| Platform admin            | 90000 00005 |
| Owner of another business | 90000 00006 |
| Kramik support            | 90000 00007 |
| Kramik finance            | 90000 00008 |

## Try the live queue

1. Sign in as the business owner, open **Neem Street Salon** and choose **Open queue**. Leave that page open: customers can join only while someone is running the queue.
2. In a private window, find the same shop, choose **Book** and join as the customer or as a guest.
3. Call the customer from the queue page and watch their page change.
4. Choose **Arrived**. The customer's page now shows a 6-digit PIN. Choose **Start**, type the PIN, and later **Finish**.
5. Messages are simulated. http://localhost:3100/dev/messages lists what would have been sent.

**QR poster** also makes the link for a waiting-room screen. To try drop-off work, sign in as the platform admin, switch on **Vehicles**, then open **Pahiya Auto Care**.

## Try payments, reviews and complaints

1. After **Finish**, a window asks what the customer paid. **Payments** and **Reports** in the shop's menu show the result, and the customer finds a receipt on their booking page.
2. For online payment, sign in as the platform admin and choose **Settings → Turn on**. Then sign in as the owner, open **Set up → Rules** and choose **Customer chooses** or **Needed to confirm a booking**. The payment page is a simulator: its buttons act as the payment company and no real money moves.
3. After a finished visit the customer can write a review, or choose **Get help** to complain. The owner answers in the shop's menu, Kramik support decides under **Admin**.

The shop is open from 9:00 to 21:00 India time. Outside those hours you can still book a later time.

## Install it on a phone

At the bottom of the home page, **Keep Kramik on your phone** has an **Install** button, or says where your browser hides it. On an iPhone: **Share → Add to Home Screen**. This needs HTTPS, or `localhost` on the same computer. Without a connection the app shows the last known state of open bookings and nothing else.

`pnpm icons` draws the icons again after a change to `icon.svg`.

## Checks

| Command                                            | What it does                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm lint`, `pnpm format:check`, `pnpm typecheck` | Static checks                                                                                                |
| `pnpm test:unit`                                   | Domain rules, contracts and configuration                                                                    |
| `pnpm test:integration`                            | Real PostgreSQL and Redis. Resets `kramik_test` only                                                         |
| `pnpm build`, then `pnpm test:e2e`                 | Browser tests on the production build. Needs Chrome, and ports 3100 and 4100 free. Resets `kramik_test` only |
| `pnpm test:load`                                   | Speed, a race for one place and a killed worker, on `kramik_test`. Needs port 4180 free                      |

Do not run the integration and browser suites together: they share the test database.

## Configuration

Uploaded documents and photos are stored in `STORAGE_DIR`, by default `.storage`, which Git ignores.

Every variable is described in [.env.example](.env.example). `APP_ENV` matters most: with `staging` or `production`, the API and worker refuse to start if a simulator, placeholder secret, local database password or non-HTTPS address is configured. Administrators of Kramik need a second code from an authenticator app there (`STAFF_SECOND_STEP`), and uploads a virus scanner (`SCAN_ADAPTER=clamd`). Real browser push is free: run `pnpm keys:push`, add the two keys to `.env` and set `PUSH_ADAPTER=webpush`. Files can be stored on S3 (`STORAGE_ADAPTER=s3`); online payment and a map provider can be left out on purpose (`PAYMENT_ADAPTER=none`, `MAPS_ADAPTER=sketch`). No SMS provider is connected, so staging and production cannot start yet.

## Whole stack in containers

```bash
docker compose --profile app up --build
```

Stop `pnpm dev` first, since both use ports 3100 and 4100. Migrations run automatically; load demo data with `pnpm db:seed`. `node infrastructure/scripts/smoke.mjs` checks the running containers, and `sh infrastructure/scripts/restore-exercise.sh` practises a recovery. The first build can take 10 minutes or more on a laptop with 8 GB of memory, so run nothing else heavy beside it. Pressing Ctrl+C may leave the build running inside Docker.

## Documentation

- [Implementation status](IMPLEMENTATION_STATUS.md): checklist, evidence and next steps
- Specifications: the master prompt and the seven product and design documents are not part of this repository
- [Architecture](docs/ARCHITECTURE.md), [decisions](docs/DECISIONS.md), [database](docs/DATABASE.md)
- [API and routes](docs/API.md), [booking states and queue](docs/STATE_AND_QUEUE.md), [testing](docs/TESTING.md)
- [Running Kramik](docs/OPERATIONS.md): monitoring, alerts and restarts; [speed](docs/PERFORMANCE.md), [recovery](docs/RECOVERY.md)
- [Screenshots](docs/SCREENSHOTS.md)
- Going live: [deployment plan](docs/DEPLOYMENT.md), [release checklist](docs/RELEASE.md), [pilot checklist](docs/PILOT.md)
