# API and routes

Base path `/api/v1`. The generated reference is at `/api/docs`; its JSON is at `/api/docs/json`.

## Built

| Method and path                                                                                                      | Access                                          |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| POST `/auth/otp/request`, `/auth/otp/verify`                                                                         | Public, rate limited                            |
| POST `/auth/refresh`, `/auth/logout`                                                                                 | Session cookie                                  |
| GET, PATCH `/me`                                                                                                     | Signed in                                       |
| GET `/me/sessions`, DELETE `/me/sessions/:id`                                                                        | Signed in, own sessions                         |
| GET `/categories`                                                                                                    | Public                                          |
| GET `/businesses`, `/businesses/:id`, `/businesses/:id/reviews`, `/localities`, `/photos/:id`                        | Public, listed businesses only                  |
| GET, POST `/me/favourites`, DELETE `/me/favourites/:id`                                                              | Signed in                                       |
| GET `/me/invitations`, POST `/me/invitations/:id/accept` or `/decline`                                               | Signed in, own invitations                      |
| GET, POST `/provider/businesses`; GET, PATCH `/provider/businesses/:id`                                              | Signed in to register; owner after that         |
| POST `/provider/businesses/:id/submit`, `/reverify`, `/evidence`, `/photos`                                          | Owner. The last two are multipart, 8 MB at most |
| GET `/provider/evidence/:id`; GET, DELETE `/provider/photos/:id`                                                     | Owner                                           |
| GET `/provider/branches`, `/provider/branches/:id`                                                                   | Business members, own branches                  |
| POST `/provider/branches`                                                                                            | Owner                                           |
| GET `/provider/branches/:id/setup`, PATCH `/provider/branches/:id`, POST `/provider/branches/:id/policy`             | Owner, branch manager                           |
| POST, PATCH `/provider/services`, `/provider/staff`, `/provider/resources`                                           | Owner, branch manager                           |
| POST `/provider/shifts`; POST, DELETE `/provider/availability-exceptions`                                            | Owner, branch manager                           |
| POST, DELETE `/provider/memberships`                                                                                 | Owner; branch manager within their branch       |
| GET `/admin/verification`, `/admin/verification/:id`, `/admin/evidence/:id`; POST `/admin/verification/:id/decision` | `platform.verification` permission              |
| GET `/admin/businesses`, POST `/admin/businesses/:id/status`                                                         | `platform.businesses` permission                |
| GET, POST `/admin/categories`, PATCH `/admin/categories/:id`, POST `/admin/categories/:id/policy`                    | `platform.categories` permission                |
| GET `/admin/audit`                                                                                                   | `platform.audit` permission                     |
| GET `/health/live`, `/health/ready`                                                                                  | Public                                          |
| GET `/dev/sms`                                                                                                       | Exists only in development and test             |

## Conventions

- Success: `{ "success": true, "data": … }`
- Failure: `{ "success": false, "error": { "code", "message", "fieldErrors?", "retryAfterSeconds?", "traceId" } }`
- POST, PATCH and DELETE need the `X-Kramik-Client` header and an allowed Origin.
- `SESSION_EXPIRED` (401): refresh once, then retry. `REFRESH_RACE` (409): another tab already refreshed, so retry.
- Lists page with `cursor` and `nextCursor`.

## Web routes

| Route                                                                                                       | Page                                                      |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `/`, `/explore`, `/categories/[slug]`, `/businesses/[id]`                                                   | Public                                                    |
| `/auth`, `/account`                                                                                         | Sign-in; profile, invitations, favourites and devices     |
| `/provider`, `/provider/new`, `/provider/businesses/[id]`                                                   | Business list, registration, documents and submission     |
| `/provider/branches/[id]/[section]`                                                                         | `details`, `hours`, `services`, `team`, `rules`, `people` |
| `/admin/verification`, `/admin/verification/[id]`, `/admin/businesses`, `/admin/categories`, `/admin/audit` | Platform staff, by permission                             |

Other routes in the [master prompt](specs/Kramik_Claude_Code_Master_Prompt.md) are still to be built.
