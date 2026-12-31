# Testing

| Suite       | Location                   | Covers                                                                                                                                                                                                                                                                              |
| ----------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | `packages/*/src/*.spec.ts` | Planner, bookable times, lifecycle, contracts, configuration safety                                                                                                                                                                                                                 |
| Integration | `tests/integration`        | Auth, tenancy, database rules under concurrency, idempotency, outbox, worker restart, directory search and waits, onboarding and review, holds, booking, queue, waitlist, live updates                                                                                              |
| Browser     | `tests/e2e`                | Sign-in, profile, roles, API outage, search, favourites, registration to approval, invitations, category rules, booking, live queue, guests, walk-ins, running late, earlier times, lost connection; overflow and axe checks at 1440, 1280, 768, 390 and 360px in English and Hindi |

- Integration and browser tests reset their database first. The reset refuses any database whose name does not end in `_test`.
- Browser tests run the standalone production server and the API's simulated SMS inbox. Their OTP limits are raised; the real limits are covered by integration tests.
- `booking.e2e.ts` gives every journey its own shop and runs the worker inside the API process, checking for due work every 3 seconds.
- Queue tests move the times stored in the database instead of waiting, so they test real expiry with the database clock.
- Screenshots go to `test-results/screens`.
- axe finds only part of all accessibility problems. A screen-reader and keyboard review is still needed (M5).
