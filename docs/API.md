# API and routes

Base path `/api/v1`. The generated reference is at `/api/docs`; its JSON is at `/api/docs/json`.

## Built

| Method and path                                    | Access                              |
| -------------------------------------------------- | ----------------------------------- |
| POST `/auth/otp/request`, `/auth/otp/verify`       | Public, rate limited                |
| POST `/auth/refresh`, `/auth/logout`               | Session cookie                      |
| GET, PATCH `/me`                                   | Signed in                           |
| GET `/me/sessions`, DELETE `/me/sessions/:id`      | Signed in, own sessions             |
| GET `/categories`                                  | Public                              |
| GET `/provider/branches`, `/provider/branches/:id` | Business members, own branches      |
| GET `/admin/audit`                                 | `platform.audit` permission         |
| GET `/health/live`, `/health/ready`                | Public                              |
| GET `/dev/sms`                                     | Exists only in development and test |

## Conventions

- Success: `{ "success": true, "data": … }`
- Failure: `{ "success": false, "error": { "code", "message", "fieldErrors?", "retryAfterSeconds?", "traceId" } }`
- POST, PATCH and DELETE need the `X-Kramik-Client` header and an allowed Origin.
- `SESSION_EXPIRED` (401): refresh once, then retry. `REFRESH_RACE` (409): another tab already refreshed, so retry.
- Lists page with `cursor` and `nextCursor`.

## Web routes

Built: `/`, `/auth`, `/account`, `/provider` (branch list), `/admin` (audit history). All other routes in the [master prompt](specs/Kramik_Claude_Code_Master_Prompt.md) are still to be built.
