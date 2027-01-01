'use client';
import type { BookingListItem } from '@kramik/shared';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { dayAndTime, dayKey, dayText } from '@/lib/format';
import { useT } from '../providers';
import { Badge, card, cn } from '../ui';
import { isActive, StatusOf } from './track';

export function BookingRow({ b, now }: { b: BookingListItem; now: number }) {
  const { t, lang } = useT();
  const when = b.scheduledStart
    ? b.mode === 'DROP_OFF'
      ? `${dayText(dayKey(b.scheduledStart, b.timezone), lang)}, ${t('dropOffShort')}`
      : dayAndTime(b.scheduledStart, lang, b.timezone, now, t)
    : `${dayText(dayKey(b.createdAt, b.timezone), lang)}, ${t('inQueue')}`;
  return (
    <article
      className={cn(
        card,
        'relative flex flex-wrap items-center gap-x-4 gap-y-3 p-4 transition-colors hover:border-brand/50 sm:p-5',
      )}
    >
      <div className="min-w-0 flex-1 basis-60">
        <p className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="figures font-medium">
            {t(b.mode === 'DROP_OFF' ? 'jobNo' : 'tokenNo', { n: b.token })}
          </span>
          <StatusOf status={b.status} />
          {b.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </p>
        <h3 className="text-[17px] font-medium">
          <Link href={`/bookings/${b.id}`} className="after:absolute after:inset-0 hover:text-brand-dark">
            {b.businessName}
          </Link>
        </h3>
        <p className="text-[15px] text-muted-strong">
          {b.services.map((s) => (lang === 'hi' && s.nameHi) || s.name).join(', ')}
          {b.attendeeName && ` · ${t('forPerson', { name: b.attendeeName })}`}
        </p>
        <p className="text-[15px] text-muted-strong tabular-nums">{when}</p>
      </div>
      {/* The name is the link, and it covers the whole card. */}
      <span
        aria-hidden
        className={cn(
          'inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 text-[15px] font-medium',
          isActive(b.status) ? 'bg-brand-soft text-brand-dark' : 'border border-line text-muted-strong',
        )}
      >
        {t(isActive(b.status) ? 'track' : 'details')} <ArrowRight className="size-4" />
      </span>
    </article>
  );
}
