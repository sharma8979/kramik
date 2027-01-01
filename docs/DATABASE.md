# Database

PostgreSQL 17 with PostGIS and btree_gist. [schema.prisma](../prisma/schema.prisma) defines all 64 models. Rules Prisma cannot express are in [0002_constraints](../prisma/migrations/0002_constraints/migration.sql), [0003_directory_and_verification](../prisma/migrations/0003_directory_and_verification/migration.sql), [0004_booking_and_queue](../prisma/migrations/0004_booking_and_queue/migration.sql), [0005_public_wait](../prisma/migrations/0005_public_wait/migration.sql), [0006_service_and_messages](../prisma/migrations/0006_service_and_messages/migration.sql), [0007_money_and_trust](../prisma/migrations/0007_money_and_trust/migration.sql), [0008_earliest_and_second_step](../prisma/migrations/0008_earliest_and_second_step/migration.sql) and [0009_keep_function_plans](../prisma/migrations/0009_keep_function_plans/migration.sql).

```mermaid
erDiagram
  User ||--o{ Membership : has
  Role ||--o{ Membership : grants
  Business ||--o{ Membership : scopes
  Business ||--o{ Branch : owns
  Category ||--o{ Business : classifies
  Branch ||--o{ Service : offers
  Service ||--o{ ServiceVersion : versions
  Branch ||--o{ Resource : has
  Resource ||--o{ Shift : works
  Resource ||--o{ ResourceReservation : reserved
  BookingHold ||--o{ ResourceReservation : holds
  Booking ||--o{ ResourceReservation : uses
  Booking ||--o{ BookingItem : contains
  Booking ||--o| QueueEntry : queued
  Booking ||--o{ ServicePin : verified
  Booking ||--o{ ServiceEvent : logs
  Booking ||--o{ PaymentOrder : paid
  Payment ||--o{ Refund : refunded
```

The diagram shows the main relations only. The schema file is authoritative.

## Rules the database enforces

| Rule                                                                                              | How                                  |
| ------------------------------------------------------------------------------------------------- | ------------------------------------ |
| A resource cannot be double-booked, nor its shifts overlap                                        | Exclusion constraints on time ranges |
| A held slot has an expiry and an owner                                                            | Check                                |
| A booking has one owner, customer or guest; only a walk-in may have none                          | Check                                |
| No-show needs a call, no check-in and no start                                                    | Check                                |
| Completed means it was started and has an end time                                                | Check                                |
| One active PIN per booking, one active version per service                                        | Partial unique index                 |
| A business has one open verification case                                                         | Partial unique index                 |
| A resource serves one customer at a time                                                          | Partial unique index                 |
| A booking has one open waitlist entry, and that entry one open offer                              | Partial unique indexes               |
| Starting without a PIN always has a reason, and only then                                         | Check                                |
| PIN tries stay within the limit; a used PIN is never also revoked                                 | Checks                               |
| A message and a push device belong to one person, customer or guest                               | Checks                               |
| A job has one open price at a time                                                                | Partial unique index                 |
| A cancellation fee never exceeds the price                                                        | Check                                |
| Refunds cannot exceed the payment                                                                 | Trigger                              |
| A received payment never changes; only its settlement date may be filled in                       | Trigger                              |
| A payment written down at the shop names who wrote it, and never counts as confirmed by a gateway | Checks                               |
| One open payment order for each hold and each booking                                             | Partial unique indexes               |
| The same money problem is listed once                                                             | Unique index                         |
| What was taken off a price never exceeds it                                                       | Check                                |
| A hidden review always has a reason; one person reports a review once                             | Check, unique constraint             |
| A complaint belongs to an account or a booking                                                    | Check                                |
| Audit, service, payment, refund and complaint events cannot be edited or deleted                  | Trigger                              |

These SQL functions are the only source for their answers:

| Function                                   | Answers                                                                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `effective_policy_id(branch)`              | The rules in force                                                                                                |
| `branch_open_at(branch, time)`             | Whether a branch is open, counting closures and its time zone                                                     |
| `branch_modes(branch)`                     | The booking kinds that both the branch and its category allow                                                     |
| `branch_windows(branch, from, to)`         | Opening times as real moments, for each local day                                                                 |
| `branch_wait(branch, stale seconds)`       | The public wait, or nothing when the queue is not being run                                                       |
| `branch_earliest(branch, from, to, staff)` | The first appointment somebody could have, by opening hours, shifts, time off, bookings, holds and the live queue |

Write functions that call each other in `plpgsql`, not in `sql`. Inside another function, a `sql` one is planned again on every call; that made search ten times slower.

Code that changes bookings, the queue or a branch's set-up locks the branch row first. See [STATE_AND_QUEUE.md](STATE_AND_QUEUE.md).

An expired hold still blocks its slot until its reservation is marked `EXPIRED`, because the constraint cannot depend on the current time. Code that takes capacity must expire old holds first, in the same transaction.

## Who may do what

Migrations run as the owner of the tables. The API and the worker use a user with the role `kramik_app` from [app-role.sql](../infrastructure/postgres/app-role.sql): it reads and writes rows, and cannot change the audit history, the tables or their rules. The automatic tests use the same rights. On a developer's computer everything runs as the owner.

## Changing the schema

1. Edit `schema.prisma`.
2. Add a new numbered folder in `prisma/migrations`. Never edit one that has been applied.
3. Run `pnpm db:generate`, `pnpm db:migrate`, then `pnpm test:integration`.

Amounts are integers in paise. Times are `timestamptz`.
