'use client';
import { useT } from '@/components/providers';
import { Button } from '@/components/ui';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
      <h1 className="mb-6 text-3xl font-medium">{t('somethingWrong')}</h1>
      <Button onClick={reset}>{t('retry')}</Button>
    </div>
  );
}
