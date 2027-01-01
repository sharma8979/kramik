# Recovery

What to do when the database is lost, and what was seen when it was practised.

## When it happens

1. Stop the worker and the API. Customers see that Kramik is not available, which is better than bookings that vanish later.
2. Do not delete or repair the old database. Somebody will want to look at it.
3. On AWS: restore the database to the last good minute. It becomes a new database next to the old one. If that is not possible, take the newest file from the backup account and use [restore.sh](../infrastructure/scripts/restore.sh) with an empty database. It refuses any other.
4. Run the `migrate` image. It adds only what is missing.
5. Run [app-role.sql](../infrastructure/postgres/app-role.sql) as the owner, and give the programs their user again. Rights are not in the backup file.
6. Change the database address in the secret store. Start the API, then the worker.
7. Look at Admin, Health and Admin, Money. Payments and refunds that the payment company knows and the restored database does not are found by the comparison that the worker makes, but only for orders the database still has. Ask the company for its list of the missing time.
8. Tell the shops which minutes are missing. Bookings from that time have to be made again.

Uploaded files are not in the database. Their bucket keeps old versions.

## Practised

`sh infrastructure/scripts/restore-exercise.sh` does it with the local containers: back up, restore into a new empty database, compare every table row by row and every rule, trigger, index and function, and check that wrong files are refused. GitHub repeats it with the finished images for every commit.

| When, where              | Database                                                                 | Result                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 1 January 2027, a laptop | Development database, 64 tables, no bookings, 45 KB as an encrypted file | 15 seconds for backup and restore together. Every table, 231 rules, 7 triggers, 169 indexes and 11 functions the same |
| 1 January 2027, a laptop | Test database, 64 tables, 4 bookings, 65 KB                              | 11 seconds, with the same result                                                                                      |

A wrong key, a damaged file and a database that already had tables were refused, and a refused file left nothing behind. The audit history in the copy could not be changed. To test the comparison itself, an index was removed from one copy and a trigger switched off in another: both were found.

This shows that the files can be restored. It does not show how long it takes with real amounts of data on a real server, so the goals from the specification (lose at most 15 minutes, be back within 4 hours) are **not proven**. Practise on staging before the pilot, and write the time here.
