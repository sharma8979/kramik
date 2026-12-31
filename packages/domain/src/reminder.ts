export interface ReminderState {
  /** Minutes until the expected start, now. */
  minutesLeft: number;
  /** When this person wants to be reminded, from what the shop allows. */
  wanted: readonly number[];
  /** Reminders already sent since the time last changed. */
  sent: readonly number[];
}
/**
 * The one reminder that is due, or null. When an estimate jumps from 40 minutes to 4, only the closest reminder is
 * sent, and the ones it overtook never are.
 */
export function dueReminder({ minutesLeft, wanted, sent }: ReminderState): number | null {
  if (minutesLeft <= 0) return null;
  const due = Math.min(...wanted.filter((m) => minutesLeft <= m));
  if (!Number.isFinite(due) || sent.some((m) => m <= due)) return null;
  return due;
}
/** Later than this against what the person was last told is worth a message of its own. */
export const DELAY_MINUTES = 10;
