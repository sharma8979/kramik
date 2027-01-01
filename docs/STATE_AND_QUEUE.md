# Booking states and queue planning

The rules are pure functions in `packages/domain`. `packages/server/src/bookings.ts` and `queue.ts` apply them inside database transactions.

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
- Start needs check-in and either the customer’s PIN or a recorded exception. A shop’s rules may switch the PIN off.
- Complete needs a start. It frees the person or bay at once and records the outcome and final price.
- No-show needs a communicated call, expired grace and no check-in.
- `COMPLETED`, `CANCELLED` and `NO_SHOW` are final.

## Drop-off work

A booking left for work stays `SCHEDULED` until it is handed over and `IN_SERVICE` until it is collected. Its own stages show the rest.

```mermaid
stateDiagram-v2
  [*] --> INTAKE: receive
  INTAKE --> INSPECTION: inspect
  INSPECTION --> QUOTED: quote
  QUOTED --> APPROVED: customer says yes
  QUOTED --> INSPECTION: customer says no
  APPROVED --> IN_PROGRESS: start
  IN_PROGRESS --> DELAYED: delay
  DELAYED --> IN_PROGRESS: resume
  IN_PROGRESS --> READY: ready
  READY --> COLLECTED: collect with PIN
  COLLECTED --> CLOSED: close
```

A new price can be quoted at any stage before `READY`, and work stops until it is answered. An item can be returned without work before work starts. Work with an agreed price can start without a quote.

## How a change is made

1. Lock the branch row. Every booking, queue and set-up change for that branch waits here.
2. Mark expired holds and offers, so they stop blocking time.
3. Read the booking again and check the state machine.
4. Write the change, its history entry, its audit entry (staff only) and its outbox event.
5. Forecast today's queue again, store it with a new version, and commit everything together.

The worker then publishes the event to open pages, writes the messages that belong to it and offers any freed time to people waiting for an earlier one. Every 30 seconds it also looks for branches where time alone has changed something: an expired hold or offer, an automatic no-show, a booking left from yesterday, an estimate older than 25 seconds in a shop that is in use, or a reminder that is due. One query finds them, so idle shops cost nothing.

## The planner

`planQueue` in `packages/domain/src/planner.ts` places appointments first, then the live queue in arrival order, filling gaps only when that delays nobody. It respects staff choice, skills, working hours and time off. Its output is an estimate, never a reservation: only `resource_reservations` holds capacity. Appointments and called customers have reservations; people waiting in the live queue do not.

Durations come from the shop’s own list until a service has 10 finished visits. After that the middle of the last 30 is used, with their spread as the range.

## How certain an estimate is

| Level   | When                                                           | What customers see                     |
| ------- | -------------------------------------------------------------- | -------------------------------------- |
| LIVE    | Staff had the queue open in the last 5 minutes                 | A range and the number of people ahead |
| LIMITED | 5 to 15 minutes ago, or the shop says it is on a break or late | The same, marked as less accurate      |
| STALE   | More than 15 minutes ago                                       | No time. New live places are closed    |

The 15 minutes is `QUEUE_STALE_AFTER_SECONDS`; the first limit is a third of it.

## Money

The money of a booking is separate from its status. `packages/domain/src/money.ts` works it out from what is owed, what arrived and what went back, so it can never contradict the payments.

| State                                        | Meaning                                                     |
| -------------------------------------------- | ----------------------------------------------------------- |
| NOT_REQUIRED                                 | Nothing is owed                                             |
| UNPAID, PART_PAID, PAID                      | Nothing, a part or everything has arrived                   |
| PENDING, FAILED                              | An online order is open, or the last try did not go through |
| REFUND_PENDING, PARTIALLY_REFUNDED, REFUNDED | Money is on its way back, or has arrived                    |

1. **Paying first.** The order takes its amount from the hold. The booking is made only when the money is confirmed. The page that the customer returns to proves nothing.
2. **Too late.** If the hold has ended, the worker tries to give the same time again. If it is taken, everything goes back and the customer is told.
3. **Paid at the shop.** Staff write down what they received. It is shown as “recorded by the shop”, never as confirmed by a payment company. A mistake can be corrected for 24 hours.
4. **After a change.** Cancelling, missing a visit, or a lower final price gives back what is above the amount owed. The late fee kept is never more than what was paid.
5. **Giving back.** An online payment goes back through the gateway, with a key that stops it from being paid twice, and growing pauses between tries. Money paid at the shop is handed back there, and staff confirm it.
6. **What does not fit** (a wrong amount, an unknown order, a second payment, a refund that keeps failing) becomes a case for a person in Finance. Nothing is corrected quietly.

## Complaints

`OPEN` → `ASSIGNED` → `RESOLVED` or `CLOSED`, with `AWAITING_CUSTOMER` in between when an answer is needed. After `RESOLVED` the customer can ask once, within 14 days, for a second look (`APPEALED`), which another person must take if there is one. The shop sees only cases about a visit, or those support asked it about. Internal notes never leave Kramik.

## Messages

| Step    | What happens                                                                                                                            |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Event   | The worker writes one inbox message per event. The same event twice writes one message                                                  |
| Reach   | Push goes to devices that turned it on. SMS goes only to people who agreed, for urgent messages, when push cannot reach them            |
| Sending | A row is leased for 60 seconds, so two workers never send it together. Just before sending, a message that is no longer true is dropped |
| Failure | Tried again after growing pauses, five times at most. Then the shop’s queue page lists the person as not reached                        |
| Words   | Fixed texts in both languages, without PIN, service or reason. Health services also leave out the shop’s name on the lock screen        |

A crash between sending and recording it can send one message twice. It can never lose one.
