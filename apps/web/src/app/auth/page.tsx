import { AuthForm } from './form';

export const metadata = { title: 'Sign in' };
export default async function AuthPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  // Same-site paths only: "//evil" and "/\evil" would leave the site.
  const safe = typeof next === 'string' && /^\/(?![/\\])[\w\-/?=&%.]*$/.test(next) ? next : '/account';
  return (
    <AuthForm
      next={safe}
      showDevInbox={process.env.NODE_ENV !== 'production' || process.env.KRAMIK_DEV_INBOX === '1'}
    />
  );
}
