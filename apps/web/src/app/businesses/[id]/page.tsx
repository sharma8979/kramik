'use client';
import type { BusinessDetail, ListingView, Page } from '@kramik/shared';
import { DAYS } from '@kramik/shared/values';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Heart, Navigation, Phone } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { OpenState, Photo, Rating, Wait } from '@/components/listing';
import { useT } from '@/components/providers';
import { Alert, Badge, Button, buttonClass, cn, Failure, Section, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { dateTime, directionsUrl, hoursText, priceText } from '@/lib/format';
import { useMe } from '@/lib/hooks';

function SaveButton({ id }: { id: string }) {
  const { t, err } = useT();
  const me = useMe();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['favourites'],
    queryFn: () => api<ListingView[]>('/me/favourites'),
    enabled: !!me.data,
  });
  const saved = !!list.data?.some((f) => f.id === id);
  const toggle = useMutation({
    mutationFn: () =>
      saved ? api(`/me/favourites/${id}`, 'DELETE') : api('/me/favourites', 'POST', { businessId: id }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['favourites'] }),
  });
  const heart = <Heart aria-hidden className={cn('size-4', saved && 'fill-brand text-brand')} />;
  if (me.data === null)
    return (
      <Link className={buttonClass('secondary')} href={`/auth?next=/businesses/${id}`}>
        {heart} {t('saveBusiness')}
      </Link>
    );
  return (
    <>
      <Button
        variant="secondary"
        aria-pressed={saved}
        busy={toggle.isPending}
        disabled={!list.data}
        onClick={() => toggle.mutate()}
      >
        {!toggle.isPending && heart} {t(saved ? 'savedBusiness' : 'saveBusiness')}
      </Button>
      {toggle.isError && <Alert>{err(toggle.error)}</Alert>}
    </>
  );
}
interface ReviewRow {
  id: string;
  rating: number;
  comment: string | null;
  providerResponse: string | null;
  createdAt: string;
}
function Reviews({ id, rating }: { id: string; rating: BusinessDetail['rating'] }) {
  const { t, lang } = useT();
  const q = useQuery({
    queryKey: ['reviews', id],
    queryFn: () => api<Page<ReviewRow>>(`/businesses/${id}/reviews`),
    enabled: rating.count > 0,
  });
  if (!rating.count) return <p className="text-muted-strong">{t('noReviews')}</p>;
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={2} />;
  return (
    <ul className="divide-y divide-line">
      {q.data.items.map((r) => (
        <li key={r.id} className="py-4">
          <p className="font-medium tabular-nums">
            {r.rating}/5{' '}
            <span className="ml-2 text-sm font-normal text-muted-strong">
              {dateTime(r.createdAt, lang, 'date')}
            </span>
          </p>
          {r.comment && <p className="mt-1">{r.comment}</p>}
          {r.providerResponse && (
            <p className="mt-2 rounded-lg bg-surface p-3 text-sm">{r.providerResponse}</p>
          )}
        </li>
      ))}
    </ul>
  );
}
function Branch({
  b,
  many,
  bookable,
}: {
  b: BusinessDetail['branches'][number];
  many: boolean;
  bookable: boolean;
}) {
  const { t, lang } = useT();
  return (
    <div className="space-y-8">
      <div>
        {many && <h2 className="text-2xl font-medium">{b.name}</h2>}
        <p className="text-muted-strong">
          {b.addressLine}, {b.locality}, {b.city} {b.pinCode}
        </p>
        <div className="mt-3 text-sm text-muted-strong">
          <OpenState open={b.openNow} availability={b.availability} />
        </div>
        {bookable && (
          <p className="mt-3 text-lg text-muted-strong">
            <Wait wait={b.wait} />
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
          {bookable && (
            <Link
              className={buttonClass()}
              href={`/book/${b.id}`}
              aria-label={many ? t('bookAt', { name: b.name }) : undefined}
            >
              {t('bookNow')}
            </Link>
          )}
          <a
            className={buttonClass('secondary')}
            target="_blank"
            rel="noopener noreferrer"
            href={directionsUrl(b.lat, b.lng)}
          >
            <Navigation aria-hidden className="size-4" /> {t('directions')}
          </a>
          {b.contactPhone && (
            <a className={buttonClass('secondary')} href={`tel:${b.contactPhone}`}>
              <Phone aria-hidden className="size-4" /> {t('call')}
            </a>
          )}
        </div>
      </div>
      <Section id={`s-${b.id}`} title={t('services')}>
        <ul className="divide-y divide-line border-y border-line">
          {b.services.map((s) => (
            <li key={s.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-4">
              <div className="min-w-0 flex-1 basis-56">
                <h3 className="font-medium">{(lang === 'hi' && s.nameHi) || s.name}</h3>
                {s.description && <p className="text-muted-strong">{s.description}</p>}
                <p className="text-sm text-muted-strong tabular-nums">
                  {t('usually', { a: s.durationLowMin, b: s.durationHighMin })}
                </p>
              </div>
              <p className="font-medium tabular-nums">{priceText(s.pricing, t)}</p>
            </li>
          ))}
        </ul>
      </Section>
      {b.team.length > 0 && (
        <Section id={`t-${b.id}`} title={t('team')}>
          <ul className="flex flex-wrap gap-x-10 gap-y-4">
            {b.team.map((p) => (
              <li key={p.id}>
                <p className="font-medium">{p.name}</p>
                {p.specialty && <p className="text-sm text-muted-strong">{p.specialty}</p>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <div className="grid gap-8 sm:grid-cols-2">
        <Section id={`h-${b.id}`} title={t('hours')}>
          <dl className="space-y-1.5">
            {DAYS.map((d) => (
              <div key={d} className="flex justify-between gap-4">
                <dt>{t(`day_${d}`)}</dt>
                <dd className="text-right text-muted-strong tabular-nums">
                  {b.openingRules[d]?.length ? hoursText(b.openingRules[d]) : t('closed')}
                </dd>
              </div>
            ))}
          </dl>
          {b.closures.length > 0 && (
            <>
              <h3 className="mt-5 mb-1 font-medium">{t('upcomingClosures')}</h3>
              <ul className="text-sm text-muted-strong">
                {b.closures.map((c) => (
                  <li key={c.startAt}>
                    {dateTime(c.startAt, lang)} – {dateTime(c.endAt, lang)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
        <Section id={`p-${b.id}`} title={t('policy')}>
          <ul className="space-y-2 text-muted-strong">
            <li>{b.policy.bookingModes.map((m) => t(`mode_${m}`)).join(', ')}</li>
            <li>{t('policyGrace', { n: b.policy.graceMinutes })}</li>
            <li>{t('policyCancel', { n: b.policy.cancellation.freeUntilMinutesBefore })}</li>
            {b.policy.cancellation.lateFeePercent > 0 && (
              <li>{t('policyFee', { n: b.policy.cancellation.lateFeePercent })}</li>
            )}
          </ul>
          {b.accessibility.length > 0 && (
            <>
              <h3 className="mt-5 mb-1 font-medium">{t('access')}</h3>
              <p className="text-muted-strong">{b.accessibility.map((a) => t(`access_${a}`)).join(', ')}</p>
            </>
          )}
        </Section>
      </div>
    </div>
  );
}
export default function BusinessPage() {
  const { t, lang } = useT();
  const { id } = useParams<{ id: string }>();
  const q = useQuery({
    queryKey: ['business', id],
    queryFn: () => api<BusinessDetail>(`/businesses/${id}`),
    refetchInterval: 60_000,
  });
  const missing = q.error instanceof ApiError && q.error.status === 404;
  const b = q.data;
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 md:py-12">
      {missing ? (
        <>
          <h1 className="mb-6 text-3xl font-medium">{t('notFound')}</h1>
          <Link href="/explore" className={buttonClass()}>
            {t('explore')}
          </Link>
        </>
      ) : q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !b ? (
        <Skeleton rows={5} />
      ) : (
        <div className="space-y-8">
          {b.photos.length > 0 ? (
            <ul className="flex snap-x gap-3 overflow-x-auto" tabIndex={0} aria-label={t('photos')}>
              {b.photos.map((p) => (
                <li key={p.id} className="shrink-0 snap-start">
                  <Photo id={p.id} alt={p.alt} icon={b.category.icon} className="h-56 w-80 max-w-[80vw]" />
                </li>
              ))}
            </ul>
          ) : (
            <Photo id={null} alt="" icon={b.category.icon} className="h-36 w-full sm:h-48" />
          )}
          <header>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <h1 className="text-3xl font-medium tracking-tight sm:text-4xl">{b.name}</h1>
                <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-strong">
                  <Link className="underline underline-offset-4" href={`/categories/${b.category.slug}`}>
                    {(lang === 'hi' && b.category.nameHi) || b.category.name}
                  </Link>
                  <Rating rating={b.rating} />
                  {b.isDemo ? (
                    <Badge tone="warn">{t('demo')}</Badge>
                  ) : (
                    <Badge tone="ok">{t('verified')}</Badge>
                  )}
                </p>
              </div>
              <SaveButton id={b.id} />
            </div>
            {b.description && <p className="mt-4 max-w-2xl text-lg">{b.description}</p>}
            {b.isDemo && (
              <p className="mt-4 rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">{t('demoNote')}</p>
            )}
            {!b.categoryOpen && (
              <p className="mt-3 rounded-lg bg-brand-soft px-4 py-3 text-brand-dark">{t('categoryLater')}</p>
            )}
          </header>
          {b.branches.map((x) => (
            <Branch key={x.id} b={x} many={b.branches.length > 1} bookable={b.categoryOpen} />
          ))}
          <Section id="reviews" title={t('reviews')}>
            <Reviews id={b.id} rating={b.rating} />
          </Section>
        </div>
      )}
    </div>
  );
}
