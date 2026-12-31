import type { NextConfig } from 'next';
import path from 'node:path';

const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4100';
const config: NextConfig = {
  output: 'standalone',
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
