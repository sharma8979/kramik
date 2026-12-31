# Implementation status

Updated 31 December 2026. Read this first when resuming.

**No PRD requirement is fully complete yet.** Milestone 0 built the foundation. Of 105 requirements, 28 are partly built, 24 have database tables only and 53 have not started.

## Milestones

- [x] M0 Foundation, except that the CI workflow has never run
- [ ] M1 Discovery and provider setup (next)
- [ ] M2 Core booking and scheduling
- [ ] M3 Verified service and communication
- [ ] M4 Commercial, trust and admin
- [ ] M5 Polish and reliability
- [ ] M6 Deployment readiness

## Milestone 0

| Item                                                    | State                         | Evidence                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Strict TypeScript monorepo, lint, format                | Done                          | Type checks, ESLint and Prettier pass                                                                                                                                                                                     |
| PostGIS, Redis, schema, migrations, seed                | Done                          | Migrations and seed applied to the development and test databases                                                                                                                                                         |
| Sign-in, sessions, roles, tenant boundary               | Done                          | 29 integration tests pass                                                                                                                                                                                                 |
| Queue planner and booking lifecycle rules               | Done, not connected to an API | 33 unit tests pass, including configuration and contracts                                                                                                                                                                 |
| Worker, outbox, idempotency                             | Done                          | Restart and duplicate-delivery tests pass                                                                                                                                                                                 |
| Web foundation in English and Hindi                     | Done                          | 10 browser tests pass at five widths                                                                                                                                                                                      |
| Docker images                                           | Done                          | All four build; the stack runs as non-root and passes `pnpm health`; sign-in works through it; the worker delivered an event committed while it was stopped; API and worker refuse to start as production with simulators |
| CI workflow                                             | Written, **never run**        | Needs a GitHub repository                                                                                                                                                                                                 |
| Architecture, decisions, database, API and testing docs | Done                          | [docs](docs)                                                                                                                                                                                                              |

## Known gaps

- Kramik Prototype V2 could not be opened: its link needs a Google sign-in. The interface follows the written visual specification and has not been compared with the prototype. Screenshots in `docs/specs/` would fix this.
- The home page has no search or photography yet. Photos must be licensed or owned.
- No real SMS, push, map, payment or storage provider is integrated, so staging and production refuse to start.
- The language choice is a browser cookie; it is not saved to the account.
- Signed-in devices show the raw browser string.
- On 31 December 2026 the 5 tests in `access.test.ts` failed once while other checks were running. The message was not captured. A 5-second setup timeout is the likely cause; the limit is now 30 seconds and the next two runs under the same load passed. If it returns, capture the full log first.
- `next start` is replaced by the standalone server; use `pnpm build` before `pnpm test:e2e`.

## Next steps: Milestone 1

1. Directory API: `GET /businesses` with PostGIS radius, text search, filters, sorting and cursor paging, returning verified businesses only; then `/businesses/:id`, branches and services.
2. Web: `/explore`, `/categories/[slug]`, `/businesses/[id]`, manual locality with optional geolocation, and hero search.
3. Provider onboarding: business, branch, hours, services with versions, staff, resources, shifts and policies, with drafts and submission.
4. Private evidence upload behind a local storage adapter; admin verification queue and decisions.
5. Tests T01 and T17, plus tenant tests for every new route.
6. Save language to the account, and show readable device names.

Wait estimates on cards must say "not available" until M2 connects the queue planner.

## Requirement to test matrix

"Schema only" means tables and constraints exist but no code uses them.

| ID     | Requirement                           | Milestone | Status      | Notes                                                                                                                  | Tests                                |
| ------ | ------------------------------------- | --------- | ----------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| CUS-01 | Mobile OTP sign-in, profile, sessions | M0        | Partial     | Works: OTP, name/email, sign-out, device revocation, limits. Missing: account recovery, saving language to the account | integration/auth, e2e                |
| CUS-02 | Guest booking and tracking link       | M2        | Schema only |                                                                                                                        |                                      |
| CUS-03 | Optional location, manual locality    | M1        | Not started |                                                                                                                        |                                      |
| CUS-04 | Search and category pages             | M1        | Partial     | Category list from the database only                                                                                   | integration/access, e2e              |
| CUS-05 | Filters and sorting                   | M1        | Not started |                                                                                                                        |                                      |
| CUS-06 | Provider cards                        | M1        | Not started |                                                                                                                        |                                      |
| CUS-07 | Total-time comparison                 | M1        | Not started |                                                                                                                        |                                      |
| CUS-08 | Business detail                       | M1        | Not started |                                                                                                                        |                                      |
| CUS-09 | Price breakdown and quote             | M2        | Schema only |                                                                                                                        |                                      |
| CUS-10 | Favourites and repeat booking         | M2        | Schema only |                                                                                                                        |                                      |
| CUS-11 | Multiple services, preferred staff    | M2        | Schema only |                                                                                                                        |                                      |
| CUS-12 | Book now / book later                 | M2        | Not started |                                                                                                                        |                                      |
| CUS-13 | Book for someone else                 | M2        | Schema only |                                                                                                                        |                                      |
| CUS-14 | Three-minute hold                     | M2        | Schema only |                                                                                                                        |                                      |
| CUS-15 | Confirmation, calendar, share         | M2        | Not started |                                                                                                                        |                                      |
| CUS-16 | Live booking view                     | M2        | Not started |                                                                                                                        |                                      |
| CUS-17 | Check-in                              | M3        | Schema only |                                                                                                                        |                                      |
| CUS-18 | Running late                          | M2        | Not started |                                                                                                                        |                                      |
| CUS-19 | Cancel and reschedule                 | M2        | Not started |                                                                                                                        |                                      |
| CUS-20 | Directions, sharing, preferences      | M2        | Not started |                                                                                                                        |                                      |
| CUS-21 | History, receipts, time saved         | M4        | Not started |                                                                                                                        |                                      |
| PRO-01 | Business onboarding                   | M1        | Schema only |                                                                                                                        |                                      |
| PRO-02 | Verification review                   | M1        | Schema only |                                                                                                                        |                                      |
| PRO-03 | Service catalogue versions            | M1        | Schema only |                                                                                                                        |                                      |
| PRO-04 | Hours, shifts, pauses                 | M1        | Schema only |                                                                                                                        |                                      |
| PRO-05 | Staff accounts and roles              | M1        | Partial     | Role and branch permission checks work. No invitation or management screens                                            | integration/access                   |
| PRO-06 | Today dashboard                       | M2        | Not started |                                                                                                                        |                                      |
| PRO-07 | Walk-ins                              | M2        | Not started |                                                                                                                        |                                      |
| PRO-08 | QR poster                             | M2        | Not started |                                                                                                                        |                                      |
| PRO-09 | Live queue operations                 | M2–M3     | Not started |                                                                                                                        |                                      |
| PRO-10 | Missing customers and grace           | M2        | Not started |                                                                                                                        |                                      |
| PRO-11 | Public token display                  | M3        | Not started |                                                                                                                        |                                      |
| PRO-12 | Drop-off jobs                         | M3        | Schema only |                                                                                                                        |                                      |
| PRO-13 | Reports                               | M4        | Not started |                                                                                                                        |                                      |
| PRO-14 | Complaints and refund requests        | M4        | Schema only |                                                                                                                        |                                      |
| ADM-01 | Overview                              | M4        | Not started |                                                                                                                        |                                      |
| ADM-02 | Users and businesses                  | M1, M4    | Not started |                                                                                                                        |                                      |
| ADM-03 | Categories and policies               | M1, M4    | Schema only |                                                                                                                        |                                      |
| ADM-04 | Moderation                            | M4        | Not started |                                                                                                                        |                                      |
| ADM-05 | Finance                               | M4        | Not started |                                                                                                                        |                                      |
| ADM-06 | Operations and audit                  | M4        | Partial     | Audit history only                                                                                                     | integration/access, e2e              |
| ADM-07 | Commercial configuration (disabled)   | M4        | Not started |                                                                                                                        |                                      |
| CAT-01 | Category-independent rules            | M1        | Schema only | Five seeded categories with versioned policies; no editing                                                             |                                      |
| QUE-01 | One queue for all sources             | M2        | Partial     | Database: tokens unique per branch and day                                                                             | integration/database                 |
| QUE-02 | Assign eligible resources             | M2        | Partial     | Planner function only                                                                                                  | unit/planner                         |
| QUE-03 | Fair order, protected appointments    | M2        | Partial     | Planner function only                                                                                                  | unit/planner                         |
| QUE-04 | Predicted start range                 | M2        | Partial     | Planner function only                                                                                                  | unit/planner                         |
| QUE-05 | Learn from actual durations           | M3        | Not started |                                                                                                                        |                                      |
| QUE-06 | Recalculate and publish versions      | M2        | Not started |                                                                                                                        |                                      |
| QUE-07 | Freshness and limited data            | M2        | Not started |                                                                                                                        |                                      |
| QUE-08 | Concurrency-safe booking              | M2        | Partial     | Database rule and idempotency helper; no booking endpoint                                                              | integration/database                 |
| QUE-09 | No-show and grace                     | M2        | Partial     | Lifecycle function and database check only                                                                             | unit/lifecycle, integration/database |
| QUE-10 | Earlier slot offers                   | M2        | Schema only |                                                                                                                        |                                      |
| QUE-11 | Running late capacity                 | M2        | Not started |                                                                                                                        |                                      |
| QUE-12 | Fill gaps, handle absence             | M2        | Partial     | Gap filling in the planner only                                                                                        | unit/planner                         |
| QUE-13 | Clinical priority                     | M3        | Not started |                                                                                                                        |                                      |
| PIN-01 | Purpose and interaction               | M3        | Not started |                                                                                                                        |                                      |
| PIN-02 | Secure codes and reissue              | M3        | Schema only |                                                                                                                        |                                      |
| PIN-03 | Visible to the customer only          | M3        | Not started |                                                                                                                        |                                      |
| PIN-04 | Digest and retry limit                | M3        | Schema only |                                                                                                                        |                                      |
| PIN-05 | Atomic start                          | M3        | Not started |                                                                                                                        |                                      |
| PIN-06 | Audited exceptions                    | M3        | Not started |                                                                                                                        |                                      |
| PIN-07 | Completion                            | M3        | Partial     | Lifecycle function and database check only                                                                             | unit/lifecycle, integration/database |
| NOT-01 | Notification events                   | M3        | Not started |                                                                                                                        |                                      |
| NOT-02 | Inbox and push                        | M3        | Schema only |                                                                                                                        |                                      |
| NOT-03 | Reminder scheduling                   | M3        | Not started |                                                                                                                        |                                      |
| NOT-04 | Retries and dead letters              | M3        | Partial     | Outbox events only, no notifications                                                                                   | integration/database                 |
| NOT-05 | Preferences, discreet clinic text     | M3        | Schema only |                                                                                                                        |                                      |
| NOT-06 | Travel-aware reminder (later)         | Future    | Not started |                                                                                                                        |                                      |
| PAY-01 | Pay at business / online              | M4        | Not started |                                                                                                                        |                                      |
| PAY-02 | Server-priced orders, signed webhooks | M4        | Schema only |                                                                                                                        |                                      |
| PAY-03 | Reconciliation                        | M4        | Not started |                                                                                                                        |                                      |
| PAY-04 | Fees and refunds from policy          | M4        | Not started |                                                                                                                        |                                      |
| PAY-05 | Immutable transactions, refund cap    | M4        | Partial     | Database rules only                                                                                                    | integration/database                 |
| PAY-06 | Receipts                              | M4        | Schema only |                                                                                                                        |                                      |
| PAY-07 | Revenue dashboard                     | M4        | Not started |                                                                                                                        |                                      |
| TRU-01 | Verified reviews                      | M4        | Schema only |                                                                                                                        |                                      |
| TRU-02 | Reliability indicators                | M4        | Not started |                                                                                                                        |                                      |
| TRU-03 | Complaints                            | M4        | Schema only |                                                                                                                        |                                      |
| TRU-04 | Provider responses                    | M4        | Not started |                                                                                                                        |                                      |
| TRU-05 | Time saved                            | M4        | Not started |                                                                                                                        |                                      |
| TRU-06 | Aggregated operational data           | M4        | Not started |                                                                                                                        |                                      |
| UI-01  | English and Hindi                     | M0–M5     | Partial     | All current screens. API error messages are English only. Hindi needs a native review                                  | e2e                                  |
| UI-02  | Accessibility                         | M0–M5     | Partial     | axe passes on current screens. No screen-reader review                                                                 | e2e                                  |
| UI-03  | Mobile first, offline snapshot        | M0–M5     | Partial     | Layouts at five widths and an offline notice. No PWA                                                                   | e2e                                  |
| UI-04  | Clear states                          | M0–M5     | Partial     | Loading, empty and error on current screens                                                                            | e2e                                  |
| UI-05  | Access without a smartphone           | M2–M3     | Not started |                                                                                                                        |                                      |
| SEC-01 | Login, sessions, CSRF, limits         | M0        | Partial     | Complete locally. HTTPS depends on deployment; WSS on M2; no abuse monitoring                                          | integration/auth                     |
| SEC-02 | Roles and tenant isolation            | M0+       | Partial     | Every current route. Stronger admin sign-in is missing                                                                 | integration/access, e2e              |
| SEC-03 | Privacy and data requests             | M4        | Not started |                                                                                                                        |                                      |
| SEC-04 | No medical records                    | All       | Partial     | Nothing medical is stored or collected                                                                                 |                                      |
| SEC-05 | Encryption, private files             | M1, M6    | Not started |                                                                                                                        |                                      |
| SEC-06 | Input validation                      | M0+       | Partial     | Every current route                                                                                                    | integration/auth, unit/contracts     |
| SEC-07 | Audit trail                           | M0+       | Partial     | Append-only; covers auth and profile changes                                                                           | integration/database                 |
| SEC-08 | Fraud monitoring                      | M4        | Not started |                                                                                                                        |                                      |
| REL-01 | No double booking, start or charge    | M2–M4     | Partial     | Database rules only                                                                                                    | integration/database                 |
| REL-02 | Realtime within 2 s p95               | M2, M5    | Not started |                                                                                                                        |                                      |
| REL-03 | API speed targets                     | M5        | Not started | Not measured under realistic load                                                                                      |                                      |
| REL-04 | Availability target                   | M6        | Not started |                                                                                                                        |                                      |
| REL-05 | Durable background jobs               | M0+       | Partial     | Outbox, retries, dead letters, restart recovery. No lag alerts                                                         | integration/database                 |
| REL-06 | Backup and recovery                   | M6        | Not started |                                                                                                                        |                                      |
| REL-07 | Reconnect and uncertainty             | M2, M5    | Partial     | Network failures are never shown as success                                                                            | e2e                                  |
| REL-08 | Payment resilience                    | M4        | Not started |                                                                                                                        |                                      |
| REL-09 | Scaling                               | M5        | Partial     | Indexes and paged audit list only                                                                                      |                                      |
| REL-10 | Observability                         | M4–M5     | Partial     | Redacted structured logs and trace IDs. No metrics or alerts                                                           | unit/config                          |

Test files: `unit/*` in `packages/*/src`, `integration/*` in `tests/integration`, `e2e` in `tests/e2e`.

## Acceptance scenarios

| ID  | Scenario                         | Milestone | Status      | Notes                                            |
| --- | -------------------------------- | --------- | ----------- | ------------------------------------------------ |
| T01 | Search by location               | M1        | Not started |                                                  |
| T02 | New and guest users              | M0, M2    | Partial     | OTP half passes; guest half not built            |
| T03 | Family and repeat booking        | M2        | Not started |                                                  |
| T04 | Simultaneous booking             | M2        | Partial     | Passes against the database; no booking endpoint |
| T05 | Multiple services and staff      | M2        | Partial     | Planner only                                     |
| T06 | Online, walk-in and QR           | M2        | Not started |                                                  |
| T07 | Parallel staff queue             | M2        | Partial     | Worked two-barber example passes in the planner  |
| T08 | Early advancement                | M2        | Not started |                                                  |
| T09 | No-show                          | M2        | Partial     | Lifecycle only                                   |
| T10 | Late and reschedule              | M2        | Not started |                                                  |
| T11 | Clinic exception                 | M3        | Not started |                                                  |
| T12 | Check-in and PIN                 | M3        | Not started |                                                  |
| T13 | Phone unavailable                | M3        | Not started |                                                  |
| T14 | Completion                       | M3        | Not started |                                                  |
| T15 | Notifications                    | M3        | Not started |                                                  |
| T16 | Waiting-time uncertainty         | M2        | Partial     | Planner gives a reason instead of a guess        |
| T17 | Provider onboarding              | M1        | Not started |                                                  |
| T18 | Public display                   | M3        | Not started |                                                  |
| T19 | Drop-off                         | M3        | Not started |                                                  |
| T20 | Online payment race              | M4        | Not started |                                                  |
| T21 | Cancellation and refund          | M4        | Partial     | Refund cap only                                  |
| T22 | Reviews and complaints           | M4        | Not started |                                                  |
| T23 | Permissions and tenant isolation | M0+       | Partial     | Passes for every current route                   |
| T24 | Internet, server, worker loss    | M0+       | Partial     | Worker restart and API outage pass               |
| T25 | Backup restoration               | M6        | Not started |                                                  |
| T26 | Hindi, English, accessibility    | M0+       | Partial     | Current screens                                  |
| T27 | Reporting                        | M4        | Not started |                                                  |
| T28 | Admin configuration              | M4        | Not started |                                                  |
| T29 | Invalid API actions              | M0+       | Partial     | Current routes                                   |
| T30 | Performance and load             | M5        | Not started |                                                  |
