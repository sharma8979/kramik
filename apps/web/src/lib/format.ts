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
export const hoursText = (w: readonly (readonly [string, string])[]) =>
  w.map(([a, b]) => `${a}–${b}`).join(', ');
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
