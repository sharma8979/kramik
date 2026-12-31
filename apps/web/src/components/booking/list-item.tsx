'use client';
import type { BookingListItem } from '@kramik/shared';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { dayAndTime, dayKey, dayText } from '@/lib/format';
import { useT } from '../providers';
import { Badge } from '../ui';
import { StatusOf } from './track';

export function BookingRow({ b, now }: { b: BookingListItem; now: number }) {
  const { t, lang } = useT();
  const when = b.scheduledStart
    ? b.mode === 'DROP_OFF'
      ? `${dayText(dayKey(b.scheduledStart, b.timezone), lang)}, ${t('dropOffShort')}`
      : dayAndTime(b.scheduledStart, lang, b.timezone, now, t)
    : `${dayText(dayKey(b.createdAt, b.timezone), lang)}, ${t('inQueue')}`;
  return (
    <article className="relative flex items-center gap-4 py-5">
      <div className="min-w-0 flex-1">
        <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-lg font-medium">
          <Link href={`/bookings/${b.id}`} className="after:absolute after:inset-0 hover:text-brand-dark">
            {b.businessName}
          </Link>
          <StatusOf status={b.status} />
          {b.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </h3>
        <p className="tabular-nums">
          {when} · {t(b.mode === 'DROP_OFF' ? 'jobNo' : 'tokenNo', { n: b.token })}
        </p>
        <p className="text-muted-strong">
          {b.services.map((s) => (lang === 'hi' && s.nameHi) || s.name).join(', ')}
          {b.attendeeName && ` · ${t('forPerson', { name: b.attendeeName })}`}
        </p>
      </div>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-muted" />
    </article>
  );
}
