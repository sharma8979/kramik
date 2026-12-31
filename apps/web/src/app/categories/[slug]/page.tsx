'use client';
import type { CategoryView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { notFound, useParams } from 'next/navigation';
import { Suspense } from 'react';
import { Explore } from '@/components/explore';
import { useT } from '@/components/providers';
import { api } from '@/lib/api';

export default function CategoryPage() {
  const { t, lang } = useT();
  const { slug } = useParams<{ slug: string }>();
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<CategoryView[]>('/categories') });
  const c = cats.data?.find((x) => x.slug === slug);
  if (cats.data && !c) notFound();
  return (
    <>
      <div className="mx-auto max-w-6xl px-4 pt-10 sm:px-6">
        <h1 className="min-h-10 text-3xl font-medium tracking-tight">
          {c ? (lang === 'hi' && c.nameHi) || c.name : t('loading')}
        </h1>
        {c && !c.bookable && <p className="mt-2 text-muted-strong">{t('categoryLater')}</p>}
      </div>
      <Suspense>
        <Explore category={slug} />
      </Suspense>
    </>
  );
}
