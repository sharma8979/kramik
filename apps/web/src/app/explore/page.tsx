'use client';
import { Suspense } from 'react';
import { Explore } from '@/components/explore';
import { useT } from '@/components/providers';

export default function ExplorePage() {
  const { t } = useT();
  return (
    <Suspense>
      <Explore heading={<h1 className="title">{t('exploreTitle')}</h1>} />
    </Suspense>
  );
}
