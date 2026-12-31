'use client';
import type { CategoryView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { BellRing, Car, PawPrint, Scissors, Stethoscope, TestTube, type LucideIcon } from 'lucide-react';
import { useT } from '@/components/providers';
import { Badge, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';

const icons: Record<string, LucideIcon> = {
  scissors: Scissors,
  stethoscope: Stethoscope,
  'test-tube': TestTube,
  car: Car,
  'paw-print': PawPrint,
};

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

export default function HomePage() {
  const { t, lang } = useT();
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<CategoryView[]>('/categories') });
  return (
    <>
      <section className="relative overflow-hidden border-b border-line">
        <div aria-hidden className="hero-grid absolute inset-0" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 py-14 sm:px-6 md:grid-cols-[1.2fr_1fr] md:py-24">
          <div>
            <h1 className="text-4xl leading-[1.08] font-medium tracking-tight sm:text-6xl">{t('tagline')}</h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted-strong">{t('heroBody')}</p>
            <p className="mt-8 max-w-lg rounded-lg bg-brand-soft px-4 py-3 text-brand-dark">{t('notice')}</p>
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
            {cats.data.map((c) => {
              const Icon = icons[c.icon ?? ''] ?? Scissors;
              return (
                <li key={c.id} className="flex min-h-16 items-center gap-4 py-4">
                  <Icon aria-hidden className={c.bookable ? 'size-6 text-brand' : 'size-6 text-muted'} />
                  <span className="mr-auto text-lg">{lang === 'hi' && c.nameHi ? c.nameHi : c.name}</span>
                  <Badge tone={c.bookable ? 'brand' : 'neutral'}>
                    {t(c.bookable ? 'openFirst' : 'later')}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </section>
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
    </>
  );
}
