'use client';
import Link from 'next/link';
import { useT } from '@/components/providers';
import { buttonClass } from '@/components/ui';

export default function GoodbyePage() {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-14 sm:px-6">
      <h1 className="text-3xl font-medium tracking-tight">{t('erased')}</h1>
      <p className="text-muted-strong">{t('erasedBody')}</p>
      <Link href="/" className={buttonClass()}>
        {t('home')}
      </Link>
    </div>
  );
}
