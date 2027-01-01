'use client';
import type { BookingListItem, CategoryView, ListingView, Page } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, MoveRight, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, type ReactNode } from 'react';
import { BookingRow } from '@/components/booking/list-item';
import { Cards, CategoryTile } from '@/components/listing';
import { InstallNote } from '@/components/install';
import { PlacePicker, useSavedPlace } from '@/components/place-picker';
import { useT } from '@/components/providers';
import { Badge, Button, buttonClass, card, cn, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useParty } from '@/lib/hooks';

const wrap = 'mx-auto max-w-page px-4 sm:px-6';

/** What a live turn looks like. Invented numbers, and it says so. */
function QueueExample() {
  const { t } = useT();
  return (
    <figure className="relative mx-3 -mt-16 rounded-2xl border border-line bg-white p-4 shadow-float sm:mx-5 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="min-w-24 rounded-xl bg-ink px-4 py-2.5 text-center text-white">
          <p className="eyebrow text-night-text">{t('tokenLabel')}</p>
          <p className="figures text-2xl">15</p>
        </div>
        <div className="min-w-0 flex-1 basis-52 space-y-0.5 text-sm text-muted-strong">
          <figcaption className="font-medium text-ink">{t('exampleLabel')}</figcaption>
          <p className="tabular-nums">{t('exampleNow', { a: 12, n: 2 })}</p>
          <p>
            {t('estWait')}: <span className="figures font-medium text-brand-dark">{t('estValue')}</span>
          </p>
        </div>
      </div>
      <div aria-hidden className="mt-3.5 h-1.5 overflow-hidden rounded-full bg-line">
        <div className="h-full w-3/5 rounded-full bg-brand" />
      </div>
      <p className="mt-2.5 text-sm text-muted-strong">{t('reminder')}</p>
    </figure>
  );
}
function Hero() {
  const { t } = useT();
  const router = useRouter();
  const id = useId();
  return (
    <section className="hero-grid relative overflow-hidden border-b border-line">
      <div aria-hidden className="absolute -top-24 right-10 size-80 rounded-full bg-blue-400/15 blur-3xl" />
      <div
        aria-hidden
        className="absolute right-1/3 bottom-0 size-72 rounded-full bg-emerald-400/15 blur-3xl"
      />
      <div
        className={cn(
          wrap,
          'relative grid items-center gap-10 py-10 sm:py-14 lg:grid-cols-2 lg:gap-12 lg:py-20',
        )}
      >
        <div className="min-w-0 animate-rise space-y-6">
          <p className="inline-flex items-center gap-2 rounded-full border border-line bg-white px-3.5 py-1.5 text-sm text-muted-strong">
            <span aria-hidden className="size-1.5 rounded-full bg-ok" /> {t('startsIn')}
          </p>
          <h1 className="font-display text-[2.5rem] leading-[1.06] font-light tracking-[-0.025em] sm:text-5xl xl:text-6xl">
            {t('tagline')}
          </h1>
          <p className="max-w-xl text-lg leading-relaxed text-muted-strong">{t('heroBody')}</p>
          <form
            role="search"
            className={cn(
              card,
              'grid max-w-2xl gap-2 p-2 shadow-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] sm:items-center',
            )}
            onSubmit={(e) => {
              e.preventDefault();
              const q = String(new FormData(e.currentTarget).get('q')).trim();
              router.push(`/explore${q ? `?q=${encodeURIComponent(q)}` : ''}`);
            }}
          >
            <PlacePicker className="min-h-12 w-full justify-start border-transparent px-3 font-normal" />
            <div className="border-line max-sm:border-t sm:border-l">
              <label htmlFor={id} className="sr-only">
                {t('searchLabel')}
              </label>
              <input
                id={id}
                name="q"
                type="search"
                placeholder={t('searchPlaceholder')}
                className="min-h-12 w-full rounded-xl bg-transparent px-3.5 text-base placeholder:text-muted focus-visible:outline-2 focus-visible:outline-brand"
              />
            </div>
            <Button type="submit" className="min-h-12 whitespace-nowrap">
              {t('findServices')}
            </Button>
          </form>
          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-strong">
            {(['heroNote1', 'heroNote2', 'heroNote3'] as const).map((k) => (
              <li key={k} className="flex items-center gap-2">
                <Check aria-hidden className="size-4 shrink-0 text-ok-ink" /> {t(k)}
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0 animate-rise">
          <img
            src="/samples/hero-800.webp"
            srcSet="/samples/hero-800.webp 800w, /samples/hero-1400.webp 1400w"
            sizes="(min-width: 64rem) 45vw, 100vw"
            width={1400}
            height={868}
            fetchPriority="high"
            alt={t('heroPhoto')}
            className="h-64 w-full rounded-2xl border border-line bg-surface object-cover sm:h-96"
          />
          <QueueExample />
        </div>
      </div>
    </section>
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
      <div className={cn(wrap, 'py-5')}>
        <h2 id="active" className="mb-3 text-sm font-medium text-brand-dark">
          {t('activeBooking')}
        </h2>
        <ul className={cn('grid gap-3', q.data.items.length > 1 && 'lg:grid-cols-2')}>
          {q.data.items.map((b) => (
            <li key={b.id} className="min-w-0">
              <BookingRow b={b} now={q.dataUpdatedAt} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
function Head({ id, title, body, more }: { id: string; title: string; body: string; more?: string }) {
  const { t } = useT();
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
      <div>
        <h2 id={id} className="title">
          {title}
        </h2>
        <p className="mt-1.5 max-w-2xl text-muted-strong">{body}</p>
      </div>
      {more && (
        <Link
          href={more}
          className="inline-flex min-h-11 items-center gap-1.5 font-medium text-brand-dark hover:underline"
        >
          {t('seeAll')} <ArrowRight aria-hidden className="size-4" />
          <span className="sr-only">: {title}</span>
        </Link>
      )}
    </div>
  );
}
function Categories() {
  const { t, lang } = useT();
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<CategoryView[]>('/categories') });
  return (
    <section aria-labelledby="cats" className={cn(wrap, 'py-12 md:py-16')}>
      <Head id="cats" title={t('categories')} body={t('categoriesBody')} />
      {cats.isPending ? (
        <Skeleton rows={2} />
      ) : cats.isError ? (
        <Failure error={cats.error} retry={() => void cats.refetch()} />
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
          {cats.data.map((c) => (
            <li key={c.id}>
              <Link
                href={`/categories/${c.slug}`}
                className={cn(
                  card,
                  'flex h-full flex-col gap-4 p-4 transition hover:-translate-y-0.5 hover:border-brand sm:p-5',
                )}
              >
                <span className="flex flex-wrap items-start justify-between gap-2">
                  <CategoryTile icon={c.icon} />
                  <Badge tone={c.bookable ? 'brand' : 'neutral'}>
                    {t(c.bookable ? 'openFirst' : 'later')}
                  </Badge>
                </span>
                <span className="font-medium">{lang === 'hi' && c.nameHi ? c.nameHi : c.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
function Nearby() {
  const { t } = useT();
  const place = useSavedPlace();
  const query = place ? `&lat=${place.lat}&lng=${place.lng}` : '';
  const q = useQuery({
    queryKey: ['nearby', query],
    queryFn: () => api<Page<ListingView>>(`/businesses?limit=3${query}`),
  });
  if (q.data && !q.data.items.length) return null;
  return (
    <section aria-labelledby="near" className="border-y border-line bg-surface">
      <div className={cn(wrap, 'py-12 md:py-16')}>
        <Head id="near" title={t('nearbyTitle')} body={t('nearbyBody')} more="/explore" />
        {q.isError ? (
          <Failure error={q.error} retry={() => void q.refetch()} />
        ) : !q.data ? (
          <Skeleton />
        ) : (
          <Cards items={q.data.items} />
        )}
      </div>
    </section>
  );
}
function How() {
  const { t } = useT();
  return (
    <section aria-labelledby="how" className={cn(wrap, 'py-12 md:py-16')}>
      <div className="mb-8 text-center">
        <h2 id="how" className="title">
          {t('how')}
        </h2>
        <p className="mt-1.5 text-muted-strong">{t('howBody')}</p>
      </div>
      <ol className="grid gap-4 md:grid-cols-3 md:gap-6">
        {(['how1', 'how2', 'how3'] as const).map((k, i) => (
          <li key={k} className={cn(card, 'p-6')}>
            <p className="eyebrow figures text-brand-dark">{t('stepNo', { n: i + 1 })}</p>
            <h3 className="mt-3 text-lg font-medium">{t(k)}</h3>
            <p className="mt-2 leading-relaxed text-muted-strong">{t(`${k}b`)}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
function Side({
  tone,
  label,
  title,
  points,
  children,
}: {
  tone: 'brand' | 'ok';
  label: string;
  title: string;
  points: string[];
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn(card, 'border-t-2 p-6 sm:p-8', tone === 'brand' ? 'border-t-brand' : 'border-t-ok')}
    >
      <p className={cn('eyebrow', tone === 'brand' ? 'text-brand-dark' : 'text-ok-ink')}>{label}</p>
      <h2 className="title mt-3">{title}</h2>
      <ul className="mt-5 space-y-3 text-muted-strong">
        {points.map((p) => (
          <li key={p} className="flex gap-3">
            <Check aria-hidden className="mt-1 size-4 shrink-0 text-ok-ink" /> {p}
          </li>
        ))}
      </ul>
      <div className="mt-6">{children}</div>
    </section>
  );
}
function Faq() {
  const { t } = useT();
  return (
    <section aria-labelledby="faq" className={cn(wrap, 'py-12 md:py-16')}>
      <h2 id="faq" className="title mb-6 text-center">
        {t('faq')}
      </h2>
      <div className={cn(card, 'mx-auto max-w-3xl divide-y divide-line')}>
        {(['faq1', 'faq4', 'faq5', 'faq2', 'faq3'] as const).map((k) => (
          <details key={k} className="group">
            <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-2xl px-5 py-3.5 font-medium [&::-webkit-details-marker]:hidden">
              {t(k)}
              <Plus
                aria-hidden
                className="size-5 shrink-0 text-muted transition-transform group-open:rotate-45"
              />
            </summary>
            <p className="px-5 pb-5 leading-relaxed text-muted-strong">{t(`${k}b`)}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export default function HomePage() {
  const { t } = useT();
  return (
    <>
      <Active />
      <Hero />
      <Categories />
      <Nearby />
      <How />
      <div className="border-y border-line bg-surface">
        <div className={cn(wrap, 'grid gap-5 py-12 md:py-16 lg:grid-cols-2')}>
          <Side
            tone="brand"
            label={t('forCustomers')}
            title={t('customersTitle')}
            points={[t('customers1'), t('customers2'), t('customers3')]}
          >
            <Link href="/explore" className={buttonClass('ghost', '-ml-3 px-3 text-brand-dark')}>
              {t('findServices')} <MoveRight aria-hidden className="size-4" />
            </Link>
          </Side>
          <Side
            tone="ok"
            label={t('forBusinesses')}
            title={t('businessesTitle')}
            points={[t('businesses1'), t('businesses2'), t('businesses3')]}
          >
            <Link href="/provider/new" className={buttonClass('ghost', '-ml-3 px-3 text-ok-ink')}>
              {t('registerBusiness')} <MoveRight aria-hidden className="size-4" />
            </Link>
          </Side>
        </div>
      </div>
      <Faq />
      <InstallNote />
    </>
  );
}
