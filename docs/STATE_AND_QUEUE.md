# Booking states and queue planning

The rules are pure functions in `packages/domain`. `packages/server/src/bookings.ts` and `queue.ts` apply them inside database transactions. Start and complete have rules but no endpoint until Milestone 3.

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

## How a change is made

1. Lock the branch row. Every booking, queue and set-up change for that branch waits here.
2. Mark expired holds and offers, so they stop blocking time.
3. Read the booking again and check the state machine.
4. Write the change, its history entry, its audit entry (staff only) and its outbox event.
5. Forecast today's queue again, store it with a new version, and commit everything together.

The worker then publishes the event to open pages and offers any freed time to people waiting for an earlier one. Every 30 seconds it also looks for branches where time alone has changed something: an expired hold or offer, an automatic no-show, a booking left from yesterday, or an estimate older than 25 seconds in a shop that is in use. One query finds them, so idle shops cost nothing.

## The planner

`planQueue` in `packages/domain/src/planner.ts` places appointments first, then the live queue in arrival order, filling gaps only when that delays nobody. It respects staff choice, skills, working hours and time off. Its output is an estimate, never a reservation: only `resource_reservations` holds capacity. Appointments and called customers have reservations; people waiting in the live queue do not.

## How certain an estimate is

| Level   | When                                                           | What customers see                     |
| ------- | -------------------------------------------------------------- | -------------------------------------- |
| LIVE    | Staff had the queue open in the last 5 minutes                 | A range and the number of people ahead |
| LIMITED | 5 to 15 minutes ago, or the shop says it is on a break or late | The same, marked as less accurate      |
| STALE   | More than 15 minutes ago                                       | No time. New live places are closed    |

The 15 minutes is `QUEUE_STALE_AFTER_SECONDS`; the first limit is a third of it.
