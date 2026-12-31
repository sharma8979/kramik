# Booking states and queue planning

The rules are pure functions in `packages/domain` and are unit tested. No API endpoint uses them yet.

```mermaid
stateDiagram-v2
  [*] --> SCHEDULED
  [*] --> WAITING
  SCHEDULED --> CALLED: call
  WAITING --> CALLED: call
  CALLED --> WAITING: defer
  CALLED --> IN_SERVICE: start
  IN_SERVICE --> COMPLETED: complete
  SCHEDULED --> CANCELLED: cancel
  WAITING --> CANCELLED: cancel
  CALLED --> CANCELLED: cancel
  CALLED --> NO_SHOW: no-show
```

- Check-in records arrival and does not change the status. Rescheduling keeps `SCHEDULED`.
- Call needs the booking to be next and its resource to be free.
- Start needs check-in and either a PIN or a recorded exception.
- No-show needs a communicated call, expired grace and no check-in.
- `COMPLETED`, `CANCELLED` and `NO_SHOW` are final.

`planQueue` in `packages/domain/src/planner.ts` forecasts start times in arrival order, around protected appointments and staff preference. Its output is an estimate, never a reservation. Only `resource_reservations` holds capacity.
