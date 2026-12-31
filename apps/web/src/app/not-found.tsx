'use client';
import Link from 'next/link';
import { useT } from '@/components/providers';
import { buttonClass } from '@/components/ui';

export default function NotFound() {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
      <h1 className="mb-6 text-3xl font-medium">{t('notFound')}</h1>
      <Link href="/" className={buttonClass()}>
        {t('goHome')}
      </Link>
    </div>
  );
}
