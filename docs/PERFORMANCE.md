# Speed and recovery

Measured with `pnpm test:load` on 1 January 2027. The script starts the API and the worker as separate programs, fills the test database with 300 shops and 600 people who work in them, and plays the customers itself.

**These are not promises.** Everything ran on one laptop: an Intel i3-1005G1 with 4 threads and 8 GB of memory, with the database, Redis, the API, the worker and all the customers on it. A server should do better, but that has not been measured. Repeat the test on the real machines before opening to customers.

## Goals from the specification

Milliseconds. “95%” means that 95 of 100 requests were at least this fast.

| What                     | Goal, 95% | 5 readers: middle | 5 readers: 95% | 20 readers: middle | 20 readers: 95% |
| ------------------------ | --------- | ----------------- | -------------- | ------------------ | --------------- |
| Search                   | 500       | 180               | **484**        | 426                | 930             |
| Business page            | 500       | 135               | **330**        | 860                | 1743            |
| Free times               | 500       | 141               | **278**        | 602                | 1277            |
| Live booking             | 500       | 102               | **239**        | 343                | 1102            |
| Booking confirmation     | 1000      | 739 (6 at once)   | 1856           |                    |                 |
| Live update to open page | 2000      | 304               | **455**        |                    |                 |

A reader opens four pages in a row, waits 0.2 to 0.6 seconds and goes on without end. Five of them are far more than five real visitors.

- With 5 readers every page meets its goal. With 20, this laptop has no processor time left and the goal is missed.
- Booking confirmation is not reliable on this laptop. Three runs within ten minutes gave 774, 1237 and 1856 ms. It is measured while six people at a time book in the same 12 shops, and bookings in one shop wait for each other on purpose.
- One request on its own takes about 40 to 55 ms for search, a business page or free times.

## What the test found

The first run found that search took 5.8 seconds in the middle, and 9.3 seconds for the slowest 5%. Two things were wrong:

1. The wait, team, photo and price were worked out for every shop in range, although only 20 are shown. Ordering and filters now work out only what they need; the rest is added for the rows on the page.
2. SQL functions called each other, and PostgreSQL planned the inner ones again on every call. They keep their plans now ([0009](../prisma/migrations/0009_keep_function_plans/migration.sql)). One wait went from about 2.2 ms to 0.25 ms, and the first free appointment from 3 to 0.6 ms.

## When something goes wrong

| Tried                                                       | Result                                                                                        |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 30 people ask for the same quarter of an hour               | 1 got it, 29 were told that it was taken, 1 booking in the database                           |
| 60 pages open while shops call and check in                 | No page missed an update                                                                      |
| The worker is killed without warning while 60 people book   | All 60 bookings worked. 120 waiting events were handled 2 to 6 seconds after it was restarted |
| The same, looking for messages that were delivered twice    | None                                                                                          |
| The database, Redis or the connection of a phone is missing | Covered by the integration and browser tests, not by this one                                 |

## Not measured

- Real phones on mobile networks.
- Several API servers at once.
- The monthly availability goal of 99.5%. It needs a real environment over months.
