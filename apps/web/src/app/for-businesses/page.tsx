'use client';
import Link from 'next/link';
import { Article } from '@/components/article';
import { useT } from '@/components/providers';
import { buttonClass } from '@/components/ui';

export default function ForBusinessesPage() {
  const { t } = useT();
  return (
    <Article
      title="forBusinesses"
      lead="forBusinessesBody"
      parts={['biz1', 'biz2', 'biz3', 'biz4', 'biz5', 'biz6', 'biz7']}
    >
      <Link href="/provider/new" className={buttonClass()}>
        {t('registerBusiness')}
      </Link>
    </Article>
  );
}
