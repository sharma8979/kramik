# Architecture

```mermaid
flowchart LR
  B[Browser] -->|same origin| W[web: Next.js :3100]
  W -->|/api/v1 rewrite| A[api: NestJS :4100]
  A --> P[(PostgreSQL + PostGIS)]
  A --> R[(Redis)]
  P -->|outbox rows| K[worker]
  K -->|BullMQ| R
  K --> P
  K -->|pub/sub| R
  A -->|Socket.IO| B
```

| Path              | Contains                                                                                                         | May import                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `packages/shared` | Zod contracts, error codes, roles and permissions                                                                | nothing internal                                                           |
| `packages/domain` | Queue planner, booking and job rules, learned durations, reminders; pure functions, no I/O                       | nothing internal                                                           |
| `packages/server` | Config, database, Redis, crypto, audit, outbox, idempotency, push and SMS, bookings, queue, service and messages | shared, domain                                                             |
| `apps/api`        | HTTP modules                                                                                                     | server, shared, domain                                                     |
| `apps/worker`     | Outbox dispatch, consumers for live updates, offers and messages, the timed queue check and sending              | server, shared                                                             |
| `apps/web`        | User interface                                                                                                   | shared only: types from the root, plain lists from `@kramik/shared/values` |

## A request

1. The web server forwards `/api/v1/*` unchanged.
2. The API assigns a trace ID, checks Origin and `X-Kramik-Client` on unsafe methods, then resolves the session from its cookie.
3. Input is validated with the shared Zod contract.
4. `AccessService` checks tenant membership and permission against the database.
5. A write, its audit record and its outbox event commit in one transaction.
6. The worker claims outbox rows with `FOR UPDATE SKIP LOCKED` and queues them. `consumed_events` makes repeated delivery harmless to the database.
7. For booking and queue events, the worker publishes to Redis. Every API process passes that on to the pages watching, and they ask the API again. The message carries no personal data.

Every 30 seconds (`QUEUE_SWEEP_SECONDS`) the worker also handles what only time changes: expired holds and offers, no-shows, bookings left from yesterday, drifting estimates and reminders. Messages that are due go out every second.

Payments follow the same path. `PaymentGateway` in `packages/server/src/gateway.ts` is the only door to a payment company, and only a simulator exists. Money counts as received when a signed message arrives at `/webhooks/payment`, or when the worker asks the gateway itself. It looks every 5 seconds for refunds that are due and for open orders it has not asked about in the last minute. Both end in the same function, so it does not matter which comes first or how often. See [STATE_AND_QUEUE.md](STATE_AND_QUEUE.md#money).

The worker leaves a sign of life in `system_signals` every 15 seconds. The administrator’s System page and the warnings on the overview read it.

PostgreSQL is the source of truth. Uploaded files go through a virus scan (`scan.ts`: ClamAV, or a stand-in during development) and then through `StorageAdapter`: a local folder, or a private S3 bucket (`apps/api/src/common/storage.ts`). Files always pass through the API, which checks who is asking. If the scanner does not answer, uploads are refused. Redis holds rate limits, queues and the development message list.

## On the phone

Kramik can be installed from the browser. `public/sw.js` keeps the files of the current version and one offline page. It never stores an answer of the API or a page with somebody's data. The offline page shows what `lib/snapshot.ts` last wrote down about open bookings: shop, token, time and status, for 24 hours. There is no name, number or PIN in it, and it is deleted on signing out and when the session has ended.

A new version is announced with a button. Nothing reloads by itself, because somebody may be typing.

## Maps

No map provider is connected. `components/sketch-map.tsx` draws shops and the names of areas at their real positions, without streets, and says so. Directions open in the phone's own map app. A real provider would replace this one component.

## On a server

The same images run everywhere; only settings differ. `apps/api/dist/command.js` does the two things that need a command line: `reference` puts roles and first categories in place, and `grant` makes the first administrator. The programs use a database user that may read and write rows and nothing else. See [DEPLOYMENT.md](DEPLOYMENT.md).

## Not built yet

Real SMS, payment and map adapters. See [IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md).
