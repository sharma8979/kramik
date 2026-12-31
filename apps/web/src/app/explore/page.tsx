'use client';
import { Suspense } from 'react';
import { Explore } from '@/components/explore';
import { useT } from '@/components/providers';

export default function ExplorePage() {
  const { t } = useT();
  return (
    <>
      <h1 className="sr-only">{t('explore')}</h1>
      <Suspense>
        <Explore />
      </Suspense>
    </>
  );
}
