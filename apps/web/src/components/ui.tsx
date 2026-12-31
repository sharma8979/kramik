'use client';
import { clsx, type ClassValue } from 'clsx';
import { AlertCircle, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { twMerge } from 'tailwind-merge';
import { useT } from './providers';

export const cn = (...c: ClassValue[]) => twMerge(clsx(c));
const variants = {
  primary: 'bg-brand text-white hover:bg-brand-dark',
  secondary: 'border border-control bg-white text-ink hover:bg-surface',
  ghost: 'text-muted-strong hover:bg-surface hover:text-ink',
};
export const buttonClass = (variant: keyof typeof variants = 'primary', className?: string) =>
  cn(
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 text-[15px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55',
    variants[variant],
    className,
  );

export function Button({
  variant,
  busy,
  className,
  children,
  disabled,
  type = 'button',
  ...p
}: ComponentProps<'button'> & { variant?: keyof typeof variants; busy?: boolean }) {
  return (
    <button
      type={type}
      className={buttonClass(variant, className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...p}
    >
      {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
      {children}
    </button>
  );
}
export function Field({
  label,
  hint,
  error,
  prefix,
  className,
  ...p
}: Omit<ComponentProps<'input'>, 'prefix'> & {
  label: string;
  hint?: string;
  error?: string;
  prefix?: string;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label} {hint && <span className="font-normal text-muted-strong">({hint})</span>}
      </label>
      <div
        className={cn(
          'flex min-h-12 items-center rounded-lg border border-control bg-white focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand',
          error && 'border-bad-ink',
        )}
      >
        {prefix && <span className="pl-3.5 text-muted-strong">{prefix}</span>}
        <input
          id={id}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-e` : undefined}
          className={cn('min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-base outline-none', className)}
          {...p}
        />
      </div>
      {error && (
        <p id={`${id}-e`} className="mt-1.5 text-sm text-bad-ink">
          {error}
        </p>
      )}
    </div>
  );
}
const tones = {
  ok: 'bg-ok-soft text-ok-ink',
  warn: 'bg-warn-soft text-warn-ink',
  neutral: 'bg-surface text-muted-strong',
  brand: 'bg-brand-soft text-brand-dark',
};
export const Badge = ({ tone = 'neutral', children }: { tone?: keyof typeof tones; children: ReactNode }) => (
  <span
    className={cn(
      'inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap',
      tones[tone],
    )}
  >
    {children}
  </span>
);
export const Alert = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="flex items-start gap-2 rounded-lg bg-bad-soft px-3.5 py-3 text-sm text-bad-ink">
    <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
    <span>{children}</span>
  </p>
);
export function Skeleton({ rows = 3 }: { rows?: number }) {
  const { t } = useT();
  return (
    <div role="status" aria-label={t('loading')} className="space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-16 animate-pulse rounded-lg bg-surface" />
      ))}
    </div>
  );
}
export function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  const { t, err } = useT();
  return (
    <div className="space-y-3">
      <Alert>{err(error)}</Alert>
      <Button variant="secondary" onClick={retry}>
        {t('retry')}
      </Button>
    </div>
  );
}
export function SignInPrompt({ next }: { next: string }) {
  const { t } = useT();
  return (
    <div className="rounded-xl border border-line p-6">
      <p className="mb-4 text-lg">{t('signInNeeded')}</p>
      <Link className={buttonClass()} href={`/auth?next=${encodeURIComponent(next)}`}>
        {t('signIn')}
      </Link>
    </div>
  );
}
