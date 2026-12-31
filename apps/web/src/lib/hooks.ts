'use client';
import type { Me } from '@kramik/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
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

/** Runs one write at a time and exposes field errors from the server, which is the authority. */
export function useSave<Out>(onSaved?: (out: Out) => void) {
  const m = useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) =>
      api<Out>(v.path, v.method ?? 'POST', v.body),
    onSuccess: (out) => onSaved?.(out),
  });
  const fields = m.error instanceof ApiError ? (m.error.body.fieldErrors ?? {}) : {};
  /** Finds "branch.city" for the input named "city" too. */
  const fieldError = (name: string) =>
    Object.entries(fields).find(([k]) => k === name || k.endsWith(`.${name}`))?.[1][0];
  return {
    save: (path: string, body?: unknown, method = 'POST') => m.mutate({ path, method, body }),
    fieldError,
    /** Shown above the button when no single field explains the failure. */
    formError: m.error && !Object.keys(fields).length ? m.error : null,
    busy: m.isPending,
    saved: m.isSuccess,
    error: m.error,
    reset: m.reset,
  };
}
