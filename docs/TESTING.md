# Testing

| Suite       | Location                   | Covers                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | `packages/*/src/*.spec.ts` | Planner, bookable times, lifecycle, job stages, learned durations, reminders, message texts, push addresses, contracts, configuration safety                                                                                                                                                                                                                                                       |
| Integration | `tests/integration`        | Auth, tenancy, database rules under concurrency, idempotency, outbox, worker restart, directory search and waits, onboarding and review, holds, booking, queue, waitlist, live updates, arrival, PIN, start and finish, messages and reminders, waiting-room screen, drop-off work                                                                                                                 |
| Browser     | `tests/e2e`                | Sign-in, profile, roles, API outage, search, favourites, registration to approval, invitations, category rules, booking, live queue, guests, walk-ins, running late, earlier times, lost connection, a whole visit from arriving to finished, starting without a PIN, messages, waiting-room screen, drop-off work; overflow and axe checks at 1440, 1280, 768, 390 and 360px in English and Hindi |

- Integration and browser tests reset their database first. The reset refuses any database whose name does not end in `_test`.
- Browser tests run the standalone production server and the API's simulated SMS inbox. Their OTP limits are raised; the real limits are covered by integration tests.
- `booking.e2e.ts` and `service.e2e.ts` give every journey its own shop and runs the worker inside the API process, checking for due work every 3 seconds.
- Queue tests move the times stored in the database instead of waiting, so they test real expiry with the database clock.
- `TEST_LOG=info pnpm test:e2e` prints how long every API request took.
- No test contacts a real push or SMS service. The push check that decides which addresses may be called has its own unit test.
- Screenshots go to `test-results/screens`.
- axe finds only part of all accessibility problems. A screen-reader and keyboard review is still needed (M5).
