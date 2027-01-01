# Running Kramik

What to watch, and what to do when something is wrong. For the person who looks after the servers.

Nothing here has been used with real customers yet. The limits are first guesses for a pilot of ten shops.

## What to look at

| Where                      | Shows                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Admin, Health              | Database, Redis, files, worker, backup, waiting events, messages and queues, for people with `platform.health`     |
| `GET /metrics` on the API  | The same and more, for Prometheus. Needs `Authorization: Bearer <METRICS_TOKEN>`. Without the setting it is a 404  |
| `GET /api/v1/health/live`  | The process runs. Restart it when this fails                                                                       |
| `GET /api/v1/health/ready` | It also reaches the database and Redis. Send no traffic while this fails                                           |
| Logs of `api` and `worker` | One JSON line per event. `traceId` is on every answer as `X-Request-Id`, so one customer’s problem can be followed |

`/metrics` is outside `/api`, so the web server does not pass it on. Keep port 4100 closed to the internet.

Logs and metrics hold no phone numbers, names, PINs or search terms.

## The numbers

| Number                                                 | Meaning                                                                   | Goal                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------- | -------------------- |
| `kramik_http_request_seconds`                          | Time to answer, by route and result                                       | 95% of reads ≤ 0.5 s |
| `kramik_refusals_total{code}`                          | Refused requests. `SLOT_UNAVAILABLE` and `CONFLICT` are booking conflicts |                      |
| `kramik_live_delay_seconds`                            | From saving a change to telling open pages                                | 95% ≤ 2 s            |
| `kramik_live_connections`                              | Pages connected for live updates                                          |                      |
| `kramik_outbox_waiting`, `_oldest_seconds`, `_dead`    | Changes waiting, how late, and given up on                                | dead = 0             |
| `kramik_worker_silent_seconds`                         | Since the worker’s last sign of life                                      | < 120                |
| `kramik_messages{state}`                               | Messages of the last day                                                  |                      |
| `kramik_queues{state}`                                 | Queues of today with someone in them: `open` or `stale`                   | stale = 0            |
| `kramik_estimate_hits_ratio`, `kramik_estimate_visits` | Share of visits that began inside the first estimate                      | measure first        |
| `kramik_money_cases_open`, `kramik_refunds_waiting`    | Money that waits for a person, refunds on their way                       | 0, few               |
| `kramik_complaints_open`                               | Complaints waiting for Kramik                                             |                      |
| `kramik_backup_age_seconds`                            | Since the last reported backup                                            | < 26 hours           |

Alert rules are in [alerts.yml](../infrastructure/monitoring/alerts.yml), with an example [Prometheus configuration](../infrastructure/monitoring/prometheus.yml). `page` means now, `ticket` means today.

## When an alert fires

| Alert                 | First steps                                                                                                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KramikDown            | `health/ready`. If it answers 503, look at the database and Redis first; the API recovers by itself when they return                                                                                                  |
| KramikErrors          | Search the API log for `unhandled error`. After a new version: go back to the previous image. Do not undo a migration by hand                                                                                         |
| KramikSlowReads       | `kramik_http_request_seconds` by route. Look for one slow route, a full connection pool, or a database without memory                                                                                                 |
| KramikWorkerSilent    | Start the worker. Nothing is lost: changes wait in the database, and each is handled once                                                                                                                             |
| KramikEventsLate      | Is the worker running, and Redis reachable? Otherwise it is catching up; `kramik_outbox_waiting` should fall                                                                                                          |
| KramikEventsGivenUp   | `SELECT id, event_type, last_error FROM outbox_events WHERE dead_at IS NOT NULL`. After fixing the cause, try again with `UPDATE outbox_events SET dead_at = NULL, attempts = 0, available_at = now() WHERE id = '…'` |
| KramikLiveUpdatesSlow | Same as KramikEventsLate. Pages also ask every few seconds by themselves, so customers still see their turn                                                                                                           |
| KramikMessagesFail    | Admin, Health shows the state. Check the SMS or push provider. Customers keep every message in the app                                                                                                                |
| KramikQueuesStale     | Call the shop. Customers already see that the estimate is not reliable. People are marked as absent only while the shop works on its queue                                                                            |
| KramikMoneyWaits      | Admin, Money. Someone with the finance role decides each case. Never correct an amount in the database                                                                                                                |
| KramikBackupOld       | Run the backup by hand and read its output. Do not release a new version before one has worked                                                                                                                        |

## Restarts

- All three programs may be stopped at any time. The API finishes running requests first, and the worker its current job.
- Every change and the events it causes are saved in one database transaction. After a crash the worker continues where it stopped, and events are sent again if it is not certain that they arrived. Each effect happens once.
- Open pages connect again by themselves and then ask for the current state.
- If Redis loses its data: bookings and sessions are not affected, they are in the database. Changes that were already handed to Redis but not handled yet are lost. The queue check, twice a minute, puts queues and estimates right; a message about such a change can be missing. That is why Redis keeps an append-only file and should have a replica.

## People who run Kramik

- Roles are given in Admin, Settings, by a `platform_admin`. The person signs in once before.
- `STAFF_SECOND_STEP=required` asks every one of them for a code from an authenticator app, once in 12 hours. The API refuses to start in staging or production without it.
- Lost phone: another administrator uses “Remove the second step” in Settings. This also signs the person out everywhere. Check who is asking, by a call to a number you already know.
- The first administrator: after signing in once, `node apps/api/dist/command.js grant +91XXXXXXXXXX platform_admin` on the server. On your own computer: `pnpm admin grant +91XXXXXXXXXX platform_admin`.
- Keep at least two administrators. With one, a lost phone means a change in the database: `DELETE FROM second_steps WHERE user_id = '…'`, as the owner of the tables or as the user of the programs.
- Everything they do is in Admin, Audit. Entries cannot be changed, not even with the application’s database access.

## Backups

[backup.sh](../infrastructure/scripts/backup.sh) writes the whole database into one encrypted file and reports it to the health page. [restore.sh](../infrastructure/scripts/restore.sh) puts such a file into an empty database, and refuses any other. Uploaded files are not in it: they have the versions of their bucket. Practise with [RECOVERY.md](RECOVERY.md) before you need it.
