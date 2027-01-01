import './globals.css';
import { GeistSans } from 'geist/font/sans';
import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { Providers } from '@/components/providers';
import { LANG_COOKIE, type Lang } from '@/lib/i18n';

export const metadata: Metadata = {
  title: { default: 'Kramik: less waiting, more living', template: '%s | Kramik' },
  description: 'Book a turn at nearby local services and follow the queue from home.',
  icons: { icon: '/icon.svg', apple: '/apple-touch-icon.png' },
  appleWebApp: { title: 'Kramik', capable: true },
};
export const viewport: Viewport = { themeColor: '#2563EB', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const lang: Lang = (await cookies()).get(LANG_COOKIE)?.value === 'hi' ? 'hi' : 'en';
  return (
    <html lang={lang} className={GeistSans.variable}>
      <body>
        <Providers lang={lang}>
          <Header />
          <main id="main" tabIndex={-1} className="min-h-[60vh] outline-none">
            {children}
          </main>
          <Footer />
        </Providers>
      </body>
    </html>
  );
}
