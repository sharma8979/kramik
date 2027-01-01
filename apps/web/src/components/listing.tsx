'use client';
import type { ListingView } from '@kramik/shared';
import { Car, PawPrint, Scissors, Star, Stethoscope, TestTube, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { dayAndTime, distance, hoursText, money } from '@/lib/format';
import { useT } from './providers';
import { Badge, buttonClass, card, cn } from './ui';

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
/** One colour for each kind of service, always next to its name. */
const TINTS: Record<string, string> = {
  scissors: 'border-blue-200 bg-blue-50 text-blue-600',
  stethoscope: 'border-emerald-200 bg-emerald-50 text-emerald-600',
  'test-tube': 'border-purple-200 bg-purple-50 text-purple-600',
  car: 'border-amber-200 bg-amber-50 text-amber-600',
  'paw-print': 'border-rose-200 bg-rose-50 text-rose-600',
};
export const CategoryTile = ({ icon }: { icon: string | null }) => (
  <span
    className={cn(
      'flex size-11 shrink-0 items-center justify-center rounded-xl border',
      TINTS[icon ?? ''] ?? TINTS.scissors,
    )}
  >
    <CategoryIcon icon={icon} className="size-5" />
  </span>
);

const SAMPLES: Record<string, string[]> = {
  scissors: ['salon', 'salon-2'],
  stethoscope: ['clinic'],
  'test-tube': ['lab'],
  car: ['car'],
  'paw-print': ['pet'],
};
/**
 * A stock photo for an invented demo shop, which is labelled as one. A real shop without photos never gets one: people
 * would take it for a picture of that shop.
 */
export function samplePhoto(shop: { id: string; isDemo: boolean; category: { icon: string | null } }) {
  const files = shop.isDemo ? SAMPLES[shop.category.icon ?? ''] : undefined;
  return files && `/samples/${files[parseInt(shop.id.slice(-2), 16) % files.length]}.webp`;
}
/** A photo, or a calm category tile when there is none or it fails to load. */
export function Photo({
  id,
  alt,
  icon,
  className,
  sample,
  base = '/photos',
}: {
  id: string | null;
  alt: string;
  icon: string | null;
  className?: string;
  /** Shown when there is no photo. */
  sample?: string;
  base?: string;
}) {
  const [failed, setFailed] = useState(false);
  const box = cn('flex items-center justify-center overflow-hidden rounded-xl bg-brand-soft', className);
  const src = id ? `/api/v1${base}/${id}` : sample;
  if (!src || failed)
    return (
      <div className={box}>
        <CategoryIcon icon={icon} className="size-9 text-brand" />
      </div>
    );
  // A plain img: the API already serves resized WebP.
  return (
    <div className={box}>
      <img
        src={src}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        className="size-full object-cover"
      />
    </div>
  );
}
/** The short form for a card. */
function Score({ rating }: { rating: ListingView['rating'] }) {
  const { t } = useT();
  if (rating.average === null) return null;
  return (
    <span className="figures inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5 text-sm">
      <Star aria-hidden className="size-3.5 fill-ink" />
      {rating.average.toFixed(1)}
      <span className="sr-only"> ({t('reviewsCount', { n: rating.count })})</span>
    </span>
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
/** The same next to a label that already says what it is. */
function WaitShort({ wait }: { wait: ListingView['wait'] }) {
  const { t } = useT();
  if (!wait) return <span>{t('waitNotLive')}</span>;
  return (
    <span className={cn('font-medium text-brand-dark', wait.toMin > 5 && 'figures')}>
      {wait.toMin <= 5 ? t('waitNone') : t('waitMinutes', { a: wait.fromMin, b: wait.toMin })}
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
  const open = item.openNow && item.availability === 'OPEN';
  return (
    <article
      className={cn(
        card,
        'relative flex h-full flex-col overflow-hidden transition-colors hover:border-brand/50',
      )}
    >
      <Photo
        id={item.photoId}
        sample={samplePhoto(item)}
        alt=""
        icon={item.category.icon}
        className="h-44 w-full rounded-none border-b border-line"
      />
      <div className="absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
        <Badge className={open ? 'border-ok-ink bg-ok-ink text-white' : 'border-white bg-white text-ink'}>
          {t(!item.openNow ? 'closedNow' : open ? 'openNow' : `avail_${item.availability}`)}
        </Badge>
        {item.isDemo ? (
          <Badge tone="warn">{t('demo')}</Badge>
        ) : (
          <Badge className="border-white bg-white text-brand-dark">{t('verified')}</Badge>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 text-[17px] leading-snug font-medium">
            <Link
              href={`/businesses/${item.id}`}
              className="after:absolute after:inset-0 hover:text-brand-dark"
            >
              {n && <span className="tabular-nums">{n}. </span>}
              {item.name}
            </Link>
          </h3>
          <Score rating={item.rating} />
        </div>
        <p className="text-[15px] text-muted-strong">
          {category} · {item.locality}
          {item.distanceM !== null && <span className="tabular-nums"> · {distance(item.distanceM)}</span>}
        </p>
        <p className="text-[15px] text-muted-strong">
          <span className="font-medium text-ink">
            {item.priceFromMinor === null
              ? t('priceOnRequest')
              : t('from', { price: money(item.priceFromMinor) })}
          </span>
          {' · '}
          <span className="tabular-nums">
            {item.todayHours.length ? hoursText(item.todayHours) : t('closedToday')}
          </span>
        </p>
        <div className="mt-auto pt-2">
          <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm text-muted-strong">
            {item.categoryOpen ? (
              <>
                <p className="flex flex-wrap justify-between gap-x-3">
                  <span>{t('estWait')}</span> <WaitShort wait={item.wait} />
                </p>
                {item.earliest && (
                  <p className="mt-0.5">
                    <Earliest at={item.earliest} timezone={item.timezone} />
                  </p>
                )}
              </>
            ) : (
              t('categoryLater')
            )}
          </div>
        </div>
        <div className="mt-2.5 flex gap-2">
          <Link
            href={`/businesses/${item.id}`}
            aria-label={t('detailsOf', { name: item.name })}
            className={buttonClass('secondary', 'relative z-1 flex-1 px-3')}
          >
            {t('details')}
          </Link>
          {item.categoryOpen && (
            <Link
              href={`/book/${item.branchId}`}
              aria-label={t('bookAt', { name: item.name })}
              className={buttonClass('primary', 'relative z-1 flex-1 px-3')}
            >
              {t('bookNow')}
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
/** Listing cards side by side. */
export const Cards = ({ items, numbered }: { items: ListingView[]; numbered?: boolean }) => (
  <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
    {items.map((i, n) => (
      <li key={i.id} className="min-w-0">
        <ListingCard item={i} n={numbered ? n + 1 : undefined} />
      </li>
    ))}
  </ul>
);
