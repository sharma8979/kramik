import { cn } from './ui';

/** The sign next to the name. It says nothing by itself, so the name or a label always stands with it. */
export const LogoMark = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 36 36" fill="none" strokeLinecap="round" aria-hidden className={cn('size-7', className)}>
    <path d="M7 6v24" stroke="currentColor" strokeWidth="2.4" />
    <path d="M12.5 10v16" stroke="currentColor" strokeOpacity=".35" strokeWidth="1.8" />
    <path d="M16 18 28.5 6.5" className="stroke-brand" strokeWidth="2.4" />
    <path d="m16 18 12.5 11.5" stroke="currentColor" strokeWidth="2.4" />
    <circle cx="28.5" cy="6.5" r="2.1" className="fill-brand" />
  </svg>
);
export const Logo = () => (
  <span className="flex items-center gap-2 font-display text-xl font-medium tracking-tight">
    <LogoMark /> Kramik
  </span>
);
