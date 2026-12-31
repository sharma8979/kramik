import type { BookingView } from '@kramik/shared';

const text = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
const stamp = (iso: string) => iso.replace(/[-:]|\.\d+/g, '');

/** A calendar file made in the browser. Only for appointments: a live queue has no fixed time to put in a calendar. */
export function calendarFile(b: BookingView, title: string, url: string) {
  const { shop, track } = b;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kramik//Booking//EN',
    'BEGIN:VEVENT',
    `UID:${b.id}@kramik`,
    `DTSTAMP:${stamp(track.now)}`,
    `DTSTART:${stamp(track.scheduledStart!)}`,
    `DTEND:${stamp(b.scheduledEnd!)}`,
    `SUMMARY:${text(title)}`,
    `LOCATION:${text([shop.addressLine, shop.locality, shop.city].join(', '))}`,
    `DESCRIPTION:${text(`${b.reference}\n${url}`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  // The format allows at most 75 bytes a line; 24 characters stay below that in any script.
  const body = lines.map((l) => l.replace(/(.{24})(?=.)/gu, '$1\r\n ')).join('\r\n') + '\r\n';
  return new Blob([body], { type: 'text/calendar' });
}
