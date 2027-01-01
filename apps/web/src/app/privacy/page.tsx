'use client';
import Link from 'next/link';
import { Article } from '@/components/article';
import { useT } from '@/components/providers';
import { buttonClass } from '@/components/ui';

export default function PrivacyPage() {
  const { t } = useT();
  return (
    <Article
      title="privacy"
      lead="privacyLead"
      note="legalDraft"
      parts={['priv1', 'priv2', 'priv3', 'priv4', 'priv5', 'priv6', 'priv7']}
    >
      <Link href="/account" className={buttonClass('secondary')}>
        {t('account')}
      </Link>
    </Article>
  );
}
