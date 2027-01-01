import type { NextConfig } from 'next';
import path from 'node:path';

// One name for this version, in the pages and in the service worker, so an open page can tell that it is old.
// Kept in the environment because this file is read again by every process of the build.
const build = (process.env.KRAMIK_BUILD ??= Date.now().toString(36));
const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4100';
const config: NextConfig = {
  output: 'standalone',
  generateBuildId: () => build,
  env: { NEXT_PUBLIC_BUILD: process.env.NODE_ENV === 'production' ? build : '' },
  poweredByHeader: false,
  outputFileTracingRoot: path.join(__dirname, '../..'),
  turbopack: { root: path.join(__dirname, '../..') },
  // Same-origin API: cookies stay first-party and the browser never needs CORS.
  rewrites: async () => [{ source: '/api/v1/:path*', destination: `${api}/api/v1/:path*` }],
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'geolocation=(self), camera=(self), microphone=()' },
      ],
    },
  ],
};
export default config;
