# API and routes

Base path `/api/v1`. The generated reference is at `/api/docs`; its JSON is at `/api/docs/json`.

## Built

| Method and path                                                                                                                                                                         | Access                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| POST `/auth/otp/request`, `/auth/otp/verify`                                                                                                                                            | Public, rate limited                                                  |
| POST `/auth/refresh`, `/auth/logout`                                                                                                                                                    | Session cookie                                                        |
| GET, PATCH `/me`                                                                                                                                                                        | Signed in                                                             |
| GET `/me/sessions`, DELETE `/me/sessions/:id`                                                                                                                                           | Signed in, own sessions                                               |
| GET `/categories`                                                                                                                                                                       | Public                                                                |
| GET `/businesses`, `/businesses/:id`, `/businesses/:id/reviews`, `/localities`, `/photos/:id`                                                                                           | Public, listed businesses only                                        |
| GET, POST `/me/favourites`, DELETE `/me/favourites/:id`                                                                                                                                 | Signed in                                                             |
| GET `/me/invitations`, POST `/me/invitations/:id/accept` or `/decline`                                                                                                                  | Signed in, own invitations                                            |
| GET, POST `/provider/businesses`; GET, PATCH `/provider/businesses/:id`                                                                                                                 | Signed in to register; owner after that                               |
| POST `/provider/businesses/:id/submit`, `/reverify`, `/evidence`, `/photos`                                                                                                             | Owner. The last two are multipart, 8 MB at most                       |
| GET `/provider/evidence/:id`; GET, DELETE `/provider/photos/:id`                                                                                                                        | Owner                                                                 |
| GET `/provider/branches`, `/provider/branches/:id`                                                                                                                                      | Business members, own branches                                        |
| POST `/provider/branches`                                                                                                                                                               | Owner                                                                 |
| GET `/provider/branches/:id/setup`, PATCH `/provider/branches/:id`, POST `/provider/branches/:id/policy`                                                                                | Owner, branch manager                                                 |
| POST, PATCH `/provider/services`, `/provider/staff`, `/provider/resources`                                                                                                              | Owner, branch manager                                                 |
| POST `/provider/shifts`; POST, DELETE `/provider/availability-exceptions`                                                                                                               | Owner, branch manager                                                 |
| POST, DELETE `/provider/memberships`                                                                                                                                                    | Owner; branch manager within their branch                             |
| GET `/admin/verification`, `/admin/verification/:id`, `/admin/evidence/:id`; POST `/admin/verification/:id/decision`                                                                    | `platform.verification` permission                                    |
| GET `/admin/businesses`, POST `/admin/businesses/:id/status`                                                                                                                            | `platform.businesses` permission                                      |
| GET, POST `/admin/categories`, PATCH `/admin/categories/:id`, POST `/admin/categories/:id/policy`                                                                                       | `platform.categories` permission                                      |
| GET `/admin/audit`                                                                                                                                                                      | `platform.audit` permission                                           |
| GET `/branches/:id`, GET `/branches/:id/availability?serviceIds=a,b&staffId&date`                                                                                                       | Public, listed businesses only                                        |
| POST `/guest-sessions`; GET, DELETE `/guest-sessions/current`                                                                                                                           | Public with a phone code; then the guest cookie                       |
| POST `/booking-holds`; GET, DELETE `/booking-holds/:id`                                                                                                                                 | Customer or guest, own holds                                          |
| POST `/bookings`\*                                                                                                                                                                      | Customer or guest, from their own hold                                |
| GET `/bookings/:id`; POST `/bookings/:id/cancel`, `/reschedule`\*, `/defer`, `/call-seen`; GET `/bookings/:id/reschedule-options`, `/defer-options`; POST, DELETE `/bookings/:id/share` | The customer or guest who owns the booking                            |
| POST `/waitlist`, DELETE `/waitlist/:bookingId`; POST `/slot-offers/:id/accept` or `/decline`                                                                                           | The same                                                              |
| GET `/shared/:token`, POST `/shared/:token/claim`                                                                                                                                       | Anyone with the link: shop, token and timing only. A claim works once |
| GET `/me/bookings?scope&cursor`; GET, POST `/me/attendees`, DELETE `/me/attendees/:id`                                                                                                  | Customer or guest, own records                                        |
| GET `/me/guest-bookings`, POST `/me/guest-bookings/link`                                                                                                                                | Signed in with the number the guest proved                            |
| GET `/provider/branches/:id/queue?date`, `/provider/branches/:id/calendar?from&days`                                                                                                    | Branch team. Professionals see only their own customers               |
| POST `/provider/branches/:id/heartbeat`, `/provider/branches/:id/admissions`, `/provider/walk-ins`\*                                                                                    | `queue.operate`: every branch role except professional                |
| POST `/provider/bookings/:id/call`, `/check-in`, `/no-show`, `/defer`, `/assign`, `/cancel`, `/reschedule`; GET `/provider/bookings/:id/reschedule-options`                             | The same                                                              |
| Socket.IO at `/api/v1/realtime`                                                                                                                                                         | Session or guest cookie, or a share token                             |
| GET `/health/live`, `/health/ready`                                                                                                                                                     | Public                                                                |
| GET `/dev/sms`                                                                                                                                                                          | Exists only in development and test                                   |

\* Needs an `Idempotency-Key` header. The same key and body return the first answer again.

## Live updates

A page sends `watch` with one booking, branch or share token, and `unwatch` when it leaves. The server checks access, then sends `event` whenever something changed. The message says only that, so the page asks the API again. Pages also ask again after reconnecting, and every so often while the connection is down.

## Conventions

- Success: `{ "success": true, "data": … }`
- Failure: `{ "success": false, "error": { "code", "message", "fieldErrors?", "retryAfterSeconds?", "traceId" } }`
- POST, PATCH and DELETE need the `X-Kramik-Client` header and an allowed Origin.
- `SESSION_EXPIRED` (401): refresh once, then retry. `REFRESH_RACE` (409): another tab already refreshed, so retry.
- `SLOT_UNAVAILABLE` and `CONFLICT` (409): someone else was faster or the queue changed, so load again and choose. `EXPIRED` (410): the hold, offer or link has ended.
- Lists page with `cursor` and `nextCursor`.

## Web routes

| Route                                                                                                       | Page                                                                       |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `/`, `/explore`, `/categories/[slug]`, `/businesses/[id]`                                                   | Public                                                                     |
| `/book/[branchId]`                                                                                          | Choose services, person and time, review, confirm                          |
| `/bookings`, `/bookings/[id]`, `/bookings/[id]/confirmation`                                                | List, live view with changes, confirmation                                 |
| `/g/[token]`                                                                                                | Shared tracking, and a walk-in taking over their booking                   |
| `/auth`, `/account`                                                                                         | Sign-in; profile, invitations, favourites, people you book for and devices |
| `/provider`, `/provider/new`, `/provider/businesses/[id]`                                                   | Business list, registration, documents and submission                      |
| `/provider/branches/[id]/[section]`                                                                         | `details`, `hours`, `services`, `team`, `rules`, `people`                  |
| `/provider/branches/[id]/queue`, `/calendar`, `/poster`                                                     | Today and the live queue, calendar, printable QR poster                    |
| `/admin/verification`, `/admin/verification/[id]`, `/admin/businesses`, `/admin/categories`, `/admin/audit` | Platform staff, by permission                                              |

Other routes in the [master prompt](specs/Kramik_Claude_Code_Master_Prompt.md) are still to be built.
