'use client';
import type { BookingListItem, CategoryView, ListingView, Page } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { BellRing, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BookingRow } from '@/components/booking/list-item';
import { CategoryIcon, ListingCard } from '@/components/listing';
import { PlacePicker, useSavedPlace } from '@/components/place-picker';
import { useT } from '@/components/providers';
import { Badge, Button, buttonClass, Failure, Field, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useParty } from '@/lib/hooks';

function QueueExample() {
  const { t } = useT();
  return (
    <figure className="w-full max-w-sm rounded-2xl border border-line bg-white p-6 shadow-[0_12px_32px_-16px_rgb(15_23_42/0.25)]">
      <figcaption className="mb-5 text-sm text-muted-strong">{t('exampleLabel')}</figcaption>
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm text-muted-strong">{t('yourToken')}</p>
          <p className="text-5xl font-medium tracking-tight tabular-nums">15</p>
        </div>
        <Badge tone="ok">{t('waiting')}</Badge>
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-line pt-5">
        <div>
          <dt className="text-sm text-muted-strong">{t('ahead')}</dt>
          <dd className="text-xl font-medium tabular-nums">2</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-strong">{t('estStart')}</dt>
          <dd className="text-xl font-medium tabular-nums">{t('estValue')}</dd>
        </div>
      </dl>
      <p className="mt-5 flex items-center gap-2 text-sm text-muted-strong">
        <BellRing aria-hidden className="size-4 shrink-0 text-brand" /> {t('reminder')}
      </p>
    </figure>
  );
}

/** A shortcut back to a booking in progress. */
function Active() {
  const { t } = useT();
  const { known } = useParty();
  const q = useQuery({
    queryKey: ['my-bookings', 'home'],
    queryFn: () => api<Page<BookingListItem>>('/me/bookings?scope=active&limit=2'),
    enabled: known,
  });
  if (!q.data?.items.length) return null;
  return (
    <section aria-labelledby="active" className="border-b border-line bg-brand-soft">
      <div className="mx-auto max-w-6xl px-4 pt-5 sm:px-6">
        <h2 id="active" className="text-sm font-medium text-brand-dark">
          {t('activeBooking')}
        </h2>
        <ul className="divide-y divide-line">
          {q.data.items.map((b) => (
            <li key={b.id}>
              <BookingRow b={b} now={q.dataUpdatedAt} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
function Nearby() {
  const { t } = useT();
  const place = useSavedPlace();
  const query = place ? `&lat=${place.lat}&lng=${place.lng}` : '';
  const q = useQuery({
    queryKey: ['nearby', query],
    queryFn: () => api<Page<ListingView>>(`/businesses?limit=4${query}`),
  });
  if (q.data && !q.data.items.length) return null;
  return (
    <section aria-labelledby="near" className="mx-auto max-w-6xl px-4 pb-14 sm:px-6 md:pb-20">
      <div className="mb-4 flex items-end justify-between gap-4">
        <h2 id="near" className="text-3xl font-medium tracking-tight">
          {t('nearbyTitle')}
        </h2>
        <Link href="/explore" className={buttonClass('ghost', 'px-2 text-brand-dark')}>
          {t('seeAll')}
        </Link>
      </div>
      {q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton />
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {q.data.items.map((i) => (
            <li key={i.id}>
              <ListingCard item={i} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function HomePage() {
  const { t, lang } = useT();
  const router = useRouter();
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<CategoryView[]>('/categories') });
  return (
    <>
      <Active />
      <section className="relative overflow-hidden border-b border-line">
        <div aria-hidden className="hero-grid absolute inset-0" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 py-14 sm:px-6 md:grid-cols-[1.2fr_1fr] md:py-24">
          <div className="min-w-0">
            <h1 className="text-4xl leading-[1.08] font-medium tracking-tight sm:text-6xl">{t('tagline')}</h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted-strong">{t('heroBody')}</p>
            <form
              role="search"
              className="mt-8 max-w-lg space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const q = String(new FormData(e.currentTarget).get('q')).trim();
                router.push(`/explore${q ? `?q=${encodeURIComponent(q)}` : ''}`);
              }}
            >
              <Field name="q" type="search" label={t('searchLabel')} placeholder={t('searchPlaceholder')} />
              <div className="flex flex-wrap gap-3">
                <PlacePicker className="min-h-12 max-w-full flex-1 basis-44" />
                <Button type="submit" className="min-h-12 flex-1 basis-32">
                  {t('search')}
                </Button>
              </div>
            </form>
            <p className="mt-5 max-w-lg text-sm text-muted-strong">{t('noticeBooking')}</p>
          </div>
          <div className="flex md:justify-end">
            <QueueExample />
          </div>
        </div>
      </section>
      <section aria-labelledby="cats" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 md:py-20">
        <h2 id="cats" className="text-3xl font-medium tracking-tight">
          {t('categories')}
        </h2>
        <p className="mt-2 mb-8 max-w-xl text-muted-strong">{t('categoriesBody')}</p>
        {cats.isPending ? (
          <Skeleton />
        ) : cats.isError ? (
          <Failure error={cats.error} retry={() => void cats.refetch()} />
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {cats.data.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/categories/${c.slug}`}
                  className="flex min-h-16 items-center gap-4 py-4 hover:text-brand-dark"
                >
                  <CategoryIcon
                    icon={c.icon}
                    className={c.bookable ? 'size-6 text-brand' : 'size-6 text-muted'}
                  />
                  <span className="mr-auto text-lg">{lang === 'hi' && c.nameHi ? c.nameHi : c.name}</span>
                  <Badge tone={c.bookable ? 'brand' : 'neutral'}>
                    {t(c.bookable ? 'openFirst' : 'later')}
                  </Badge>
                  <ChevronRight aria-hidden className="size-5 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Nearby />
      <section aria-labelledby="how" className="border-t border-line bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 md:py-20">
          <h2 id="how" className="mb-10 text-3xl font-medium tracking-tight">
            {t('how')}
          </h2>
          <ol className="grid gap-10 md:grid-cols-3">
            {(['how1', 'how2', 'how3'] as const).map((k, i) => (
              <li key={k}>
                <span aria-hidden className="text-2xl text-brand tabular-nums">
                  {i + 1}
                </span>
                <h3 className="mt-2 text-xl font-medium">{t(k)}</h3>
                <p className="mt-2 leading-relaxed text-muted-strong">{t(`${k}b`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <div className="mx-auto grid max-w-6xl gap-12 px-4 py-14 sm:px-6 md:grid-cols-2 md:py-20">
        <section aria-labelledby="who" className="space-y-8">
          <h2 id="who" className="sr-only">
            {t('forCustomers')}
          </h2>
          <div>
            <h3 className="text-2xl font-medium">{t('forCustomers')}</h3>
            <p className="mt-2 leading-relaxed text-muted-strong">{t('forCustomersBody')}</p>
          </div>
          <div>
            <h3 className="text-2xl font-medium">{t('forBusinesses')}</h3>
            <p className="mt-2 mb-4 leading-relaxed text-muted-strong">{t('forBusinessesBody')}</p>
            <Link href="/provider/new" className={buttonClass('secondary')}>
              {t('registerBusiness')}
            </Link>
          </div>
        </section>
        <section aria-labelledby="faq">
          <h2 id="faq" className="mb-4 text-2xl font-medium">
            {t('faq')}
          </h2>
          <div className="divide-y divide-line border-y border-line">
            {(['faq1', 'faq2', 'faq3'] as const).map((k) => (
              <details key={k} className="group py-4">
                <summary className="flex min-h-6 cursor-pointer list-none items-center justify-between gap-4 text-lg">
                  {t(k)}
                  <ChevronRight
                    aria-hidden
                    className="size-5 shrink-0 text-muted transition-transform group-open:rotate-90"
                  />
                </summary>
                <p className="mt-2 leading-relaxed text-muted-strong">{t(`${k}b`)}</p>
              </details>
            ))}
          </div>
        </section>
      </div>
      <footer className="border-t border-line bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-8 text-sm text-muted-strong sm:px-6">{t('footerNote')}</div>
      </footer>
    </>
  );
}
