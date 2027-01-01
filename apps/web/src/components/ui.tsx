'use client';
import { clsx, type ClassValue } from 'clsx';
import { AlertCircle, Loader2, X } from 'lucide-react';
import Link from 'next/link';
import { Dialog } from 'radix-ui';
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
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
    <div className="min-w-0">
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
/** Shown instead of a page that this person's role does not include. */
export function NoAccess({ nothing }: { nothing?: boolean }) {
  const { t } = useT();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-medium tracking-tight">{t(nothing ? 'adminNothing' : 'noAccess')}</h1>
      <Link className={buttonClass('secondary')} href="/">
        {t('goHome')}
      </Link>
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

const control =
  'min-h-12 w-full rounded-lg border border-control bg-white px-3.5 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:bg-surface disabled:text-muted-strong';
function Labelled({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label} {hint && <span className="font-normal text-muted-strong">({hint})</span>}
      </label>
      {children}
      {error && (
        <p id={`${id}-e`} className="mt-1.5 text-sm text-bad-ink">
          {error}
        </p>
      )}
    </div>
  );
}
type Extra = { label: string; hint?: string; error?: string };
export function Select({ label, hint, error, className, children, ...p }: ComponentProps<'select'> & Extra) {
  const id = useId();
  return (
    <Labelled {...{ id, label, hint, error }}>
      <select
        id={id}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-e` : undefined}
        className={cn(control, className)}
        {...p}
      >
        {children}
      </select>
    </Labelled>
  );
}
export function TextArea({ label, hint, error, className, ...p }: ComponentProps<'textarea'> & Extra) {
  const id = useId();
  return (
    <Labelled {...{ id, label, hint, error }}>
      <textarea
        id={id}
        rows={3}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-e` : undefined}
        className={cn(control, 'py-2.5', className)}
        {...p}
      />
    </Labelled>
  );
}
export function Check({
  label,
  className,
  ...p
}: Omit<ComponentProps<'input'>, 'type'> & { label: ReactNode }) {
  return (
    <label className={cn('flex min-h-11 cursor-pointer items-center gap-3', className)}>
      <input type="checkbox" className="size-5 shrink-0 accent-brand" {...p} />
      <span>{label}</span>
    </label>
  );
}
/** A bottom sheet on phones, a centred box on larger screens. */
export function Modal({
  title,
  open,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useT();
  const opener = useRef<Element | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40" />
        <Dialog.Content
          aria-describedby={undefined}
          // There is no trigger element, so the button that opened this gets the focus back here.
          onOpenAutoFocus={() => {
            opener.current = document.activeElement;
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (opener.current instanceof HTMLElement) opener.current.focus();
          }}
          className="fixed inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-t-2xl bg-white p-5 sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <Dialog.Title className="pt-1.5 text-xl font-medium">{title}</Dialog.Title>
            <Dialog.Close
              aria-label={t('close')}
              className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface"
            >
              <X aria-hidden className="size-5" />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
/** A radio or checkbox drawn as a card. It stays a real input, so keyboards and screen readers work as usual. */
export function Choice({
  type = 'radio',
  className,
  children,
  ...p
}: Omit<ComponentProps<'input'>, 'type'> & { type?: 'radio' | 'checkbox' }) {
  return (
    <label
      className={cn(
        'relative flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-control px-4 py-3 has-checked:border-brand has-checked:bg-brand-soft has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand has-disabled:cursor-not-allowed has-disabled:border-line has-disabled:bg-surface has-disabled:text-muted-strong',
        className,
      )}
    >
      {/* The margin keeps the focused choice clear of the header and of the bar at the bottom. */}
      <input type={type} className="size-5 shrink-0 scroll-my-36 accent-brand outline-none" {...p} />
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}
export function Saved({ show }: { show: boolean }) {
  const { t } = useT();
  return (
    <p role="status" className="text-sm text-ok-ink">
      {show && t('saved')}
    </p>
  );
}
export const Section = ({
  title,
  note,
  children,
  id,
}: {
  title: string;
  note?: string;
  children: ReactNode;
  id: string;
}) => (
  <section aria-labelledby={id} className="border-t border-line pt-8">
    <h2 id={id} className="text-xl font-medium">
      {title}
    </h2>
    {note && <p className="mt-1 max-w-2xl text-muted-strong">{note}</p>}
    <div className="mt-5">{children}</div>
  </section>
);
/** Section links: a column on desktop, one scrolling row on phones. */
export function SideNav({
  label,
  items,
}: {
  label: string;
  items: { href: string; label: string; current: boolean }[];
}) {
  const nav = useRef<HTMLElement>(null);
  const current = items.find((i) => i.current)?.href;
  // On phones the row scrolls, so bring the current section into view without moving the page.
  useEffect(() => {
    const link = nav.current?.querySelector('[aria-current]');
    if (link && nav.current)
      nav.current.scrollLeft +=
        link.getBoundingClientRect().left - nav.current.getBoundingClientRect().left - 16;
  }, [current]);
  return (
    <nav
      ref={nav}
      aria-label={label}
      className="-mx-4 overflow-x-auto px-4 md:mx-0 md:w-52 md:shrink-0 md:overflow-visible md:px-0"
    >
      <ul className="flex gap-1 md:flex-col">
        {items.map((i) => (
          <li key={i.href}>
            <Link
              href={i.href}
              aria-current={i.current ? 'page' : undefined}
              className={cn(
                'flex min-h-11 items-center rounded-lg px-3.5 whitespace-nowrap text-muted-strong hover:bg-surface hover:text-ink',
                i.current && 'bg-brand-soft font-medium text-brand-dark',
              )}
            >
              {i.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
