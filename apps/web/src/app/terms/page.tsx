'use client';
import { Article } from '@/components/article';

export default function TermsPage() {
  return (
    <Article
      title="terms"
      lead="termsLead"
      note="legalDraft"
      parts={['terms1', 'terms2', 'terms3', 'terms4', 'terms5', 'terms6', 'terms7']}
    />
  );
}
