'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, use, useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { dictionaries, hindiErrors, hindiMessage, type Key, type Lang } from '@/lib/i18n';

const LangContext = createContext<Lang>('en');
export function useT() {
  const lang = use(LangContext);
  const t = (k: Key, vars: Record<string, string | number> = {}) =>
    Object.entries(vars).reduce((s, [n, v]) => s.replace(`{${n}}`, String(v)), dictionaries[lang][k]);
  const err = (e: unknown) =>
    e instanceof ApiError && e.message
      ? (lang === 'hi' && (hindiMessage(e.message) ?? hindiErrors[e.body.code ?? ''])) || e.message
      : t('networkError');
  return { t, lang, err };
}
export function Providers({ lang, children }: { lang: Lang; children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
          },
        },
      }),
  );
  return (
    <LangContext value={lang}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </LangContext>
  );
}
