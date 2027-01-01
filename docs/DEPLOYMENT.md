# Deployment plan

A plan, not a description of something that exists. Nothing has been created at AWS, no domain is registered and nothing here has cost money. Every step that creates something or costs something is done by a person, after the owner of Kramik has agreed.

## Shape

```mermaid
flowchart LR
  U[Phones and browsers] -->|HTTPS| L[Load balancer, TLS]
  subgraph private network
    L -->|3100| W[web ×2]
    W -->|/api/v1| A[api ×2]
    L -.->|/api/v1/realtime| A
    A --> P[(PostgreSQL + PostGIS)]
    A --> R[(Redis)]
    K[worker ×1] --> P
    K --> R
    A --> S[(S3, private)]
    A --> C[ClamAV]
    M[Prometheus] -->|/metrics| A
  end
  P -->|snapshots, archive| B[(Backup account)]
```

| Part             | Proposal for the pilot                                                                                                                                                                          | Why                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Region           | `ap-south-1` (Mumbai), two zones                                                                                                                                                                | Close to the customers, and personal data stays in India                                                            |
| Programs         | ECS on Fargate, images from ECR. web and api: 2 tasks each, 0.5 vCPU and 1 GB. worker: 1 task, 0.5 vCPU and 1 GB                                                                                | No servers to look after. Start small and measure                                                                   |
| Entry            | Application load balancer with a certificate from ACM. `/api/v1/realtime*` straight to api with sticky sessions, everything else to web                                                         | Live updates are WebSockets; sticky sessions keep one connection on one task                                        |
| Database         | RDS PostgreSQL 17 with PostGIS, `db.t4g.medium`, encrypted, not reachable from the internet, 14 days of point-in-time recovery                                                                  | Recovery to any minute meets the goal of losing at most 15 minutes. Single zone for the pilot, two zones after that |
| Redis            | ElastiCache, one small node with a replica, encryption and password, eviction policy `noeviction`                                                                                               | Jobs must never be thrown away to make room                                                                         |
| Files            | One private S3 bucket, encryption and versions on, every kind of public access blocked. `STORAGE_ADAPTER=s3`. The task role may read, write and delete objects in it, and ask whether it exists | Identity documents are in here                                                                                      |
| Virus scan       | ClamAV as its own service with 2 GB of memory                                                                                                                                                   | Needs more memory than the API                                                                                      |
| Secrets          | Secrets Manager, read by the task at the start                                                                                                                                                  | Not in images, not in Git                                                                                           |
| Logs and numbers | CloudWatch for logs, 30 days. Prometheus (managed, or one small container) with [alerts.yml](../infrastructure/monitoring/alerts.yml)                                                           |                                                                                                                     |
| Way out          | One NAT gateway, only to the SMS, push and payment addresses                                                                                                                                    | The API calls nobody else                                                                                           |

The worker may run more than once: each event and each message is taken by only one of them. One is enough for the pilot.

**Cheaper, for staging or a very small pilot:** one virtual machine with Docker, the `app` profile of [docker-compose.yml](../docker-compose.yml) as a starting point, a reverse proxy with TLS in front, and the database on RDS. It has no second machine to take over.

Prices change, so none are written here. Put the table above into the AWS price calculator, ask for the result to be approved, and set a budget alarm before anything is created.

## Three separate environments

|                  | Local                 | Staging                                            | Production                           |
| ---------------- | --------------------- | -------------------------------------------------- | ------------------------------------ |
| `APP_ENV`        | `development`, `test` | `staging`                                          | `production`                         |
| Data             | Fictional             | Fictional, made by hand. Never a copy of real data | Real                                 |
| Outside services | Simulators            | The providers’ test accounts                       | Real accounts                        |
| AWS account      | None                  | Its own                                            | Its own                              |
| Who releases     |                       | A developer                                        | Two people: one releases, one agrees |

Staging and production refuse to start with simulators, placeholder secrets, plain `http`, or without the second sign-in step. Two things may be left out on purpose: `PAYMENT_ADAPTER=none` means that shops take the money themselves, and `MAPS_ADAPTER=sketch` keeps the simple map. SMS cannot be left out, because nobody could sign in. **No SMS provider is connected, so neither environment can start today**: see [what is missing](#what-is-missing).

## First set-up

Each step is done by hand, in this order, after approval of the cost.

1. Accounts for staging, production and backups. Multi-factor sign-in for everyone, a budget alarm, CloudTrail on.
2. Network: public subnets for the load balancer only, private ones for everything else. Security groups: internet → load balancer 443; load balancer → web 3100 and api 4100; web → api 4100; api and worker → database 5432 and Redis 6379; api → ClamAV 3310; Prometheus → api 4100.
3. Database. Then, as its administrator: `CREATE EXTENSION postgis; CREATE EXTENSION btree_gist;`, a database, and the user `kramik_owner` that owns it and runs the migrations.
4. Redis, bucket, ClamAV.
5. Secrets: `SESSION_SECRET`, `OTP_SECRET`, `PIN_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `METRICS_TOKEN`, each from `openssl rand -hex 32`; VAPID keys from `pnpm keys:push`; the two database addresses. `PIN_SECRET` also encrypts the authenticator keys: keep an offline copy.
6. Settings: everything in [.env.example](../.env.example) that is not a secret. Set `TRUST_PROXY_HOPS=2` (load balancer and web server) and check it: the address in the log of a request must be your own.
7. First release, as below, but after the migrations and before the programs start:
   - as `kramik_owner`, run [app-role.sql](../infrastructure/postgres/app-role.sql) and make the user of the programs: `CREATE USER kramik_programs PASSWORD '…' IN ROLE kramik_app`. They may read and write rows, and not change the audit history. All automatic tests run with these rights;
   - run the `api` image once with `node apps/api/dist/command.js reference`. It puts the roles and the first categories in place.
8. First administrator: sign in once on the site, then run the `api` image once with `node apps/api/dist/command.js grant +91XXXXXXXXXX platform_admin`. They set up the authenticator app at once and give everyone else their roles.
9. Point the domain at the load balancer.

## A release

CI builds four images for every commit to `main`, starts them together, signs in, stores a file, and restores a backup. It sends them nowhere. A release is the workflow **Release**, started by hand on a tag; it makes the images, a list of what is inside them, and their checksums. Sending them to ECR and the steps below are done by a person.

1. Everything under “Every release” in the [release checklist](RELEASE.md).
2. Push the four images to ECR under the commit’s name. Never use `latest`.
3. Take a database snapshot.
4. Run the `migrate` image once, with the address of `kramik_owner`. It runs each new migration once and stops at the first error.
5. Replace the worker, then api, then web. Tasks of the version before keep running until the new ones answer `health/ready`.
6. Smoke test: home page, search, sign in, book at the test shop, see the call arrive, cancel. Admin, Health is green.
7. Watch the alerts for an hour.

**Going back:** run the images of the version before. That works because migrations only add, so the older programs still understand the database. Something that removes or renames is split: release one stops using it, release two removes it. If a migration itself is wrong, write a new one that puts it right; never edit one that has run.

**Worker and API during a release** may be of different versions for some minutes. An event holds only ids and a type, and a worker ignores types it does not know. So: release the worker before the API when a new kind of event is added.

## Backup and recovery

Goals from the specification: lose at most 15 minutes, be back within 4 hours. They depend on the real servers and have been practised only on a laptop: see [RECOVERY.md](RECOVERY.md).

- Point-in-time recovery of RDS is the first choice. It makes a new database next to the old one.
- Every night [backup.sh](../infrastructure/scripts/backup.sh) makes an encrypted file as well, sent to the backup account. It also works when the AWS account itself is lost, and its age is on the health page.
- The key for these files is kept outside AWS too. Without it they are worthless.

## What is missing

| Needed                          | State                                                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SMS provider                    | Simulator only. Add an adapter in `packages/server/src/sms.ts` and its name in `config.ts`. Needs an account and DLT registration. **Nothing can start without it** |
| Payment provider                | Simulator only. Add an adapter in `packages/server/src/gateway.ts`. Needs an account and a contract. Until then `PAYMENT_ADAPTER=none`                              |
| Map provider                    | A simple map without streets. Enough for the pilot if the owner agrees: `MAPS_ADAPTER=sketch`                                                                       |
| Infrastructure as code          | Not written. Write it when the shape above is approved                                                                                                              |
| Domain, TLS certificate, e-mail | Not registered                                                                                                                                                      |
| Tested under AWS                | Nothing                                                                                                                                                             |
