import pino from 'pino';

const secretKeys = [
  'authorization',
  'cookie',
  'set-cookie',
  'code',
  'otp',
  'pin',
  'phone',
  'email',
  'token',
  'accessToken',
  'refreshToken',
];
export const createLogger = (service: string, level: string, destination?: pino.DestinationStream) =>
  pino(
    {
      level,
      base: { service },
      redact: {
        paths: secretKeys.flatMap((k) => [`["${k}"]`, `*["${k}"]`, `*.*["${k}"]`]),
        censor: '[redacted]',
      },
    },
    destination ?? pino.destination(1),
  );
export type Logger = pino.Logger;
export const maskPhone = (p: string | null) => (p ? `${p.slice(0, 3)}******${p.slice(-4)}` : null);
