import localFont from 'next/font/local';

/** Served by Kramik itself, so no other company learns who opens a page. See README.md in this folder. */
const inter = localFont({
  src: './inter.woff2',
  weight: '300 700',
  variable: '--font-inter',
  fallback: [],
});
const jakarta = localFont({
  src: './jakarta.woff2',
  weight: '300 600',
  variable: '--font-jakarta',
  fallback: [],
});
const jetbrains = localFont({
  src: './mono.woff2',
  weight: '400 600',
  variable: '--font-jetbrains',
  fallback: [],
  adjustFontFallback: false,
  preload: false,
});
export const fonts = `${inter.variable} ${jakarta.variable} ${jetbrains.variable}`;
