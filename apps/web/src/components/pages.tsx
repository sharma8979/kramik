'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useT } from './providers';
import { Button } from './ui';

/** A list that comes in parts. `path` may already have a query. */
export function usePages<P extends { items: unknown[]; nextCursor: string | null }>(
  path: string,
  queryKey: unknown[],
) {
  const q = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) =>
      api<P>(pageParam ? `${path}${path.includes('?') ? '&' : '?'}cursor=${pageParam}` : path),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
  });
  return {
    q,
    first: q.data?.pages[0],
    items: q.data?.pages.flatMap((p) => p.items) as P['items'] | undefined,
  };
}
export function More({
  q,
}: {
  q: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => Promise<unknown> };
}) {
  const { t } = useT();
  return q.hasNextPage ? (
    <Button
      variant="secondary"
      className="mt-6"
      busy={q.isFetchingNextPage}
      onClick={() => void q.fetchNextPage()}
    >
      {t('loadMore')}
    </Button>
  ) : null;
}
