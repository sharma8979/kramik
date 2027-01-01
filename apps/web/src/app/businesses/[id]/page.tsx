'use client';
import type { BusinessDetail, ListingView } from '@kramik/shared';
import { DAYS } from '@kramik/shared/values';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Heart, Navigation, Phone } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Earliest, OpenState, Photo, Rating, samplePhoto, Wait } from '@/components/listing';
import { useAreas, useSavedPlace } from '@/components/place-picker';
import { useT } from '@/components/providers';
import { Reliability } from '@/components/reliability';
import { PublicReviews } from '@/components/reviews';
import { SketchMap } from '@/components/sketch-map';
import { Alert, Badge, Button, buttonClass, card, cn, Failure, Section, Skeleton } from '@/components/ui';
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
type BranchView = BusinessDetail['branches'][number];
/** Where it is, how long the wait is now, and what to do next. */
function BranchHead({ b, many, bookable }: { b: BranchView; many: boolean; bookable: boolean }) {
  const { t } = useT();
  return (
    <div>
      {many && <h2 className="title mb-1">{b.name}</h2>}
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
      {bookable && b.earliest && (
        <p className="mt-1 text-muted-strong">
          <Earliest at={b.earliest} timezone={b.timezone} />
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-3">
        {bookable && (
          <Link
            className={buttonClass('primary', 'px-7')}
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
  );
}
function Branch({ b, many, bookable }: { b: BranchView; many: boolean; bookable: boolean }) {
  const { t, lang } = useT();
  const place = useSavedPlace();
  const areas = useAreas();
  return (
    <div className="space-y-6">
      {many && (
        <div className={cn(card, 'p-5 sm:p-6')}>
          <BranchHead b={b} many bookable={bookable} />
        </div>
      )}
      <Section id={`s-${b.id}`} title={t('services')}>
        <ul className="rows">
          {b.services.map((s) => (
            <li key={s.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-4">
              <div className="min-w-0 flex-1 basis-56">
                <h3 className="font-medium">{(lang === 'hi' && s.nameHi) || s.name}</h3>
                {s.description && <p className="text-muted-strong">{s.description}</p>}
                <p className="text-sm text-muted-strong tabular-nums">
                  {t('usually', { a: s.durationLowMin, b: s.durationHighMin })}
                </p>
              </div>
              <p className="figures text-[15px]">{priceText(s.pricing, t)}</p>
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
      <div className="grid gap-6 sm:grid-cols-2">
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
            <li>{t(`shopPay_${b.payOnline}`)}</li>
          </ul>
          {b.accessibility.length > 0 && (
            <>
              <h3 className="mt-5 mb-1 font-medium">{t('access')}</h3>
              <p className="text-muted-strong">{b.accessibility.map((a) => t(`access_${a}`)).join(', ')}</p>
            </>
          )}
        </Section>
      </div>
      <Section id={`m-${b.id}`} title={t('mapShop')}>
        <SketchMap
          label={t('mapShop')}
          here={place}
          areas={areas}
          points={[{ id: b.id, lat: b.lat, lng: b.lng, label: b.name }]}
        />
      </Section>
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
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 md:py-8">
      {missing ? (
        <>
          <h1 className="mb-6 title">{t('notFound')}</h1>
          <Link href="/explore" className={buttonClass()}>
            {t('explore')}
          </Link>
        </>
      ) : q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !b ? (
        <Skeleton rows={5} />
      ) : (
        <div className="space-y-6">
          <Link
            href="/explore"
            className="mb-2 inline-flex min-h-11 items-center gap-1.5 text-[15px] text-muted-strong hover:text-ink"
          >
            <ArrowLeft aria-hidden className="size-4" /> {t('backToResults')}
          </Link>
          <section
            aria-labelledby="name"
            className={cn(card, 'overflow-hidden md:grid md:grid-cols-[2fr_3fr] md:items-stretch')}
          >
            {b.photos.length > 1 ? (
              <ul className="flex snap-x overflow-x-auto" tabIndex={0} aria-label={t('photos')}>
                {b.photos.map((p) => (
                  <li key={p.id} className="w-full shrink-0 snap-start">
                    <Photo
                      id={p.id}
                      alt={p.alt}
                      icon={b.category.icon}
                      className="h-56 w-full rounded-none md:h-full"
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <Photo
                id={b.photos[0]?.id ?? null}
                sample={samplePhoto(b)}
                alt={b.photos[0]?.alt ?? ''}
                icon={b.category.icon}
                className="h-52 w-full rounded-none md:h-full md:min-h-80"
              />
            )}
            <div className="min-w-0 p-5 sm:p-8">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-strong">
                {b.isDemo ? (
                  <Badge tone="warn">{t('demo')}</Badge>
                ) : (
                  <Badge tone="brand">{t('verified')}</Badge>
                )}
                <Link className="underline underline-offset-4" href={`/categories/${b.category.slug}`}>
                  {(lang === 'hi' && b.category.nameHi) || b.category.name}
                </Link>
                <Rating rating={b.rating} />
              </p>
              <h1 id="name" className="title mt-3">
                {b.name}
              </h1>
              {b.description && <p className="mt-2 max-w-2xl text-muted-strong">{b.description}</p>}
              {b.branches.length === 1 && (
                <div className="mt-2">
                  <BranchHead b={b.branches[0]!} many={false} bookable={b.categoryOpen} />
                </div>
              )}
              <div className="mt-3">
                <SaveButton id={b.id} />
              </div>
            </div>
          </section>
          {b.isDemo && <p className="rounded-xl bg-warn-soft px-4 py-3 text-warn-ink">{t('demoNote')}</p>}
          {!b.categoryOpen && (
            <p className="rounded-xl bg-brand-soft px-4 py-3 text-brand-dark">{t('categoryLater')}</p>
          )}
          {b.branches.map((x) => (
            <Branch key={x.id} b={x} many={b.branches.length > 1} bookable={b.categoryOpen} />
          ))}
          <Reliability r={b.reliability} id="reliability" />
          <Section id="reviews" title={t('reviews')}>
            <PublicReviews id={b.id} />
          </Section>
        </div>
      )}
    </div>
  );
}
