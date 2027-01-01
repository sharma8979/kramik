import type { Pricing } from '@kramik/shared';
import type { Key, Lang } from './i18n';

export type T = (k: Key, vars?: Record<string, string | number>) => string;
const locale = (l: Lang) => (l === 'hi' ? 'hi-IN' : 'en-IN');
/** Amounts are whole paise. Latin digits in both languages, as on Indian price boards. */
export const money = (minor: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: minor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(minor / 100);
export const priceText = (p: Pricing, t: T) =>
  p.mode === 'FIXED'
    ? money(p.priceMinor)
    : p.mode === 'RANGE'
      ? `${money(p.minPriceMinor)} – ${money(p.maxPriceMinor)}`
      : t('priceOnRequest');
export const distance = (m: number) =>
  m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(1)} km`;
export const dateTime = (iso: string, lang: Lang, style: 'date' | 'both' = 'both') =>
  new Intl.DateTimeFormat(locale(lang), {
    dateStyle: 'medium',
    ...(style === 'both' ? { timeStyle: 'short' as const } : {}),
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
/** Times are shown in the shop's own time zone, wherever the reader is. */
const clockFormat = (lang: Lang, timeZone: string) =>
  new Intl.DateTimeFormat(locale(lang), { hour: 'numeric', minute: '2-digit', timeZone });
export const clock = (iso: string | number, lang: Lang, timeZone: string) =>
  clockFormat(lang, timeZone).format(new Date(iso));
/** A whole hour such as "9 am", for the side of a calendar. */
export const hourText = (hour: number, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { hour: 'numeric', timeZone: 'UTC' }).format(hour * 3600_000);
export function clockRange(from: string, to: string, lang: Lang, timeZone: string) {
  const f = clockFormat(lang, timeZone);
  const [a, b] = [new Date(from), new Date(to)];
  // Across midnight formatRange adds both dates, which is far more than an estimate needs.
  return dayKey(from, timeZone) === dayKey(to, timeZone)
    ? f.formatRange(a, b)
    : `${f.format(a)} – ${f.format(b)}`;
}
/** The shop's calendar day, as YYYY-MM-DD. */
export const dayKey = (iso: string | number, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(new Date(iso));
/** Formats a YYYY-MM-DD day without moving it across time zones. */
export const dayText = (day: string, lang: Lang, weekday: 'short' | 'long' = 'short') =>
  new Intl.DateTimeFormat(locale(lang), { weekday, day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
/** "January 2027" for "2027-01". */
export const monthText = (month: string, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** "Today, 10:45 am" or "Tue, 5 Jan, 10:45 am". `now` is the server's clock. */
export function dayAndTime(iso: string, lang: Lang, timeZone: string, now: string | number, t: T) {
  const day = dayKey(iso, timeZone);
  const today = dayKey(now, timeZone);
  const label = day === today ? t('today') : day === addDays(today, 1) ? t('tomorrow') : dayText(day, lang);
  return `${label}, ${clock(iso, lang, timeZone)}`;
}
export const minutesUntil = (iso: string, now: number) =>
  Math.max(0, Math.round((Date.parse(iso) - now) / 60_000));
/** 125 seconds as "2:05". */
export const countdown = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const directionsUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
/** Hours after midnight are stored past 24:00 and shown as on a clock: 26:00 is 02:00. */
export const clockOf = (time: string) =>
  time > '24:00' ? `${String(Number(time.slice(0, 2)) - 24).padStart(2, '0')}${time.slice(2)}` : time;
export const hoursText = (w: readonly (readonly [string, string])[]) =>
  w.map(([a, b]) => `${a}–${clockOf(b)}`).join(', ');
/** "Chrome on Windows" is recognisable; the raw browser string is not. */
export function deviceName(ua: string | null): { browser: string; os: string } | null {
  if (!ua) return null;
  const pick = (list: [RegExp, string][]) => list.find(([re]) => re.test(ua))?.[1];
  const browser = pick([
    [/Edg/, 'Edge'],
    [/OPR|Opera/, 'Opera'],
    [/SamsungBrowser/, 'Samsung Internet'],
    [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'],
    [/Safari/, 'Safari'],
  ]);
  const os = pick([
    [/Android/, 'Android'],
    [/iPhone|iPad/, 'iOS'],
    [/Windows/, 'Windows'],
    [/Mac OS/, 'macOS'],
    [/Linux/, 'Linux'],
  ]);
  return browser && os ? { browser, os } : null;
}

/** Kramik serves India only, which has one time zone. Turns a datetime-local value into an exact time. */
export const indiaTime = (local: string) => (local ? `${local}:00+05:30` : '');
export const todayInIndia = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const mapUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
/** Form text to whole paise. Empty stays invalid so the server refuses it instead of saving ₹0. */
export const paise = (v: FormDataEntryValue | null) => (v ? Math.round(Number(v) * 100) : null);
