'use client';
import type { Me } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api, ApiError } from './api';

/** `null` = signed out. Errors stay errors so an outage is not mistaken for being signed out. */
export const useMe = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: () =>
      api<Me>('/me').catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }),
    staleTime: 60_000,
  });
export const useOnline = () =>
  useSyncExternalStore(
    (cb) => {
      addEventListener('online', cb);
      addEventListener('offline', cb);
      return () => {
        removeEventListener('online', cb);
        removeEventListener('offline', cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );
