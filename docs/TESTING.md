# Testing

| Suite       | Location                   | Covers                                                                                                              |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Unit        | `packages/*/src/*.spec.ts` | Planner, lifecycle, contracts, configuration safety                                                                 |
| Integration | `tests/integration`        | Auth, tenancy, database rules under concurrency, idempotency, outbox, worker restart                                |
| Browser     | `tests/e2e`                | Sign-in, profile, roles, API outage; overflow and axe checks at 1440, 1280, 768, 390 and 360px in English and Hindi |

- Integration and browser tests reset their database first. The reset refuses any database whose name does not end in `_test`.
- Browser tests run the standalone production server and the API's simulated SMS inbox. Their OTP limits are raised; the real limits are covered by integration tests.
- Screenshots go to `test-results/screens`.
- axe finds only part of all accessibility problems. A screen-reader and keyboard review is still needed (M5).
