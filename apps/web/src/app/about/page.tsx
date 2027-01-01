'use client';
import Link from 'next/link';
import { Article } from '@/components/article';
import { useT } from '@/components/providers';
import { buttonClass } from '@/components/ui';

export default function AboutPage() {
  const { t } = useT();
  return (
    <Article
      title="how"
      lead="aboutLead"
      parts={['about1', 'about2', 'about3', 'about4', 'about5', 'about6', 'about7']}
    >
      <Link href="/explore" className={buttonClass()}>
        {t('explore')}
      </Link>
      <Link href="/support" className={buttonClass('secondary')}>
        {t('support')}
      </Link>
    </Article>
  );
}
