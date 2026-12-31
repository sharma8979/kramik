# Database

PostgreSQL 17 with PostGIS and btree_gist. [schema.prisma](../prisma/schema.prisma) defines all 57 models; most have no application code yet. Rules Prisma cannot express are in [0002_constraints](../prisma/migrations/0002_constraints/migration.sql) and [0003_directory_and_verification](../prisma/migrations/0003_directory_and_verification/migration.sql).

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

| Rule                                                                     | How                                  |
| ------------------------------------------------------------------------ | ------------------------------------ |
| A resource cannot be double-booked, nor its shifts overlap               | Exclusion constraints on time ranges |
| A held slot has an expiry and an owner                                   | Check                                |
| A booking has one owner, customer or guest; only a walk-in may have none | Check                                |
| No-show needs a call, no check-in and no start                           | Check                                |
| Completed means it was started and has an end time                       | Check                                |
| One active PIN per booking, one active version per service               | Partial unique index                 |
| A business has one open verification case                                | Partial unique index                 |
| Refunds cannot exceed the payment                                        | Trigger                              |
| Audit, service, payment and refund events cannot be edited or deleted    | Trigger                              |

Two SQL functions are the only source for their answers: `effective_policy_id(branch)` gives the rules in force, and `branch_open_at(branch, time)` says whether a branch is open, counting closures and its time zone.

An expired hold still blocks its slot until its reservation is marked `EXPIRED`, because the constraint cannot depend on the current time. Code that takes capacity must expire old holds first, in the same transaction.

## Changing the schema

1. Edit `schema.prisma`.
2. Add a new numbered folder in `prisma/migrations`. Never edit one that has been applied.
3. Run `pnpm db:generate`, `pnpm db:migrate`, then `pnpm test:integration`.

Amounts are integers in paise. Times are `timestamptz`.
