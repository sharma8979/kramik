'use client';
import type { ListingView } from '@kramik/shared';
import { Car, PawPrint, Scissors, Star, Stethoscope, TestTube, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { dayAndTime, distance, hoursText, money } from '@/lib/format';
import { useT } from './providers';
import { Badge, buttonClass, cn } from './ui';

const icons: Record<string, LucideIcon> = {
  scissors: Scissors,
  stethoscope: Stethoscope,
  'test-tube': TestTube,
  car: Car,
  'paw-print': PawPrint,
};
export function CategoryIcon({ icon, className }: { icon: string | null; className?: string }) {
  const Icon = icons[icon ?? ''] ?? Scissors;
  return <Icon aria-hidden className={className} />;
}
/** A photo, or a calm category tile when there is none or it fails to load. */
export function Photo({
  id,
  alt,
  icon,
  className,
  base = '/photos',
}: {
  id: string | null;
  alt: string;
  icon: string | null;
  className?: string;
  base?: string;
}) {
  const [failed, setFailed] = useState(false);
  const box = cn('flex items-center justify-center overflow-hidden rounded-xl bg-brand-soft', className);
  if (!id || failed)
    return (
      <div className={box}>
        <CategoryIcon icon={icon} className="size-8 text-brand" />
      </div>
    );
  // A plain img: the API already serves resized WebP.
  return (
    <div className={box}>
      <img
        src={`/api/v1${base}/${id}`}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        className="size-full object-cover"
      />
    </div>
  );
}
export function Rating({ rating }: { rating: ListingView['rating'] }) {
  const { t } = useT();
  return rating.average === null ? (
    <span>{t('noReviews')}</span>
  ) : (
    <span className="inline-flex items-center gap-1">
      <Star aria-hidden className="size-4 fill-warn text-warn" />
      <span className="font-medium text-ink tabular-nums">{rating.average.toFixed(1)}</span> (
      {t('reviewsCount', { n: rating.count })})
    </span>
  );
}
export function OpenState({
  open,
  hours,
  availability,
}: {
  open: boolean;
  hours?: ListingView['todayHours'];
  availability: ListingView['availability'];
}) {
  const { t } = useT();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Badge tone={open ? 'ok' : 'neutral'}>{t(open ? 'openNow' : 'closedNow')}</Badge>
      {open && availability !== 'OPEN' && <Badge tone="warn">{t(`avail_${availability}`)}</Badge>}
      {hours && <span className="tabular-nums">{hours.length ? hoursText(hours) : t('closedToday')}</span>}
    </span>
  );
}
/** The wait for someone joining now. Never a guess: without a running queue it says so. */
export function Wait({ wait }: { wait: ListingView['wait'] }) {
  const { t } = useT();
  if (!wait) return <span>{t('waitUnknown')}</span>;
  return (
    <span className="font-medium text-ink tabular-nums">
      {wait.toMin <= 5 ? t('waitNone') : t('waitRange', { a: wait.fromMin, b: wait.toMin })}
    </span>
  );
}
/** The first free appointment. The booking page works out the real choices. */
export function Earliest({ at, timezone }: { at: string | null; timezone: string }) {
  const { t, lang } = useT();
  const [now] = useState(() => Date.now());
  if (!at) return null;
  return (
    <span className="tabular-nums">{t('earliestAt', { at: dayAndTime(at, lang, timezone, now, t) })}</span>
  );
}
export function ListingCard({ item, n }: { item: ListingView; n?: number }) {
  const { t, lang } = useT();
  const category = (lang === 'hi' && item.category.nameHi) || item.category.name;
  return (
    <article className="relative flex gap-4 py-5 sm:gap-6">
      <Photo
        id={item.photoId}
        alt=""
        icon={item.category.icon}
        className="size-20 shrink-0 sm:h-32 sm:w-44"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <h3 className="text-lg font-medium">
            <Link
              href={`/businesses/${item.id}`}
              className="after:absolute after:inset-0 hover:text-brand-dark"
            >
              {n && <span className="tabular-nums">{n}. </span>}
              {item.name}
            </Link>
          </h3>
          <p className="font-medium tabular-nums">
            {item.priceFromMinor === null
              ? t('priceOnRequest')
              : t('from', { price: money(item.priceFromMinor) })}
          </p>
        </div>
        <p className="text-muted-strong">
          {category}, {item.locality}
          {item.distanceM !== null && <span className="tabular-nums"> · {distance(item.distanceM)}</span>}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-strong">
          <OpenState open={item.openNow} hours={item.todayHours} availability={item.availability} />
          <Rating rating={item.rating} />
          {item.teamCount > 0 && <span>{t('professionals', { n: item.teamCount })}</span>}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-strong">
          {item.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
          {item.categoryOpen ? <Wait wait={item.wait} /> : <span>{t('categoryLater')}</span>}
          {item.categoryOpen && <Earliest at={item.earliest} timezone={item.timezone} />}
          {item.categoryOpen && (
            <Link
              href={`/book/${item.branchId}`}
              aria-label={t('bookAt', { name: item.name })}
              className={buttonClass('secondary', 'relative z-1 ml-auto')}
            >
              {t('bookNow')}
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
