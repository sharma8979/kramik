'use client';
import type { GuestView, Me } from '@kramik/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useT } from '@/components/providers';
import { api, ApiError } from './api';
import { hindiMessage } from './i18n';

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
/** A phone number confirmed in this browser without an account. `null` = none. */
export const useGuest = (enabled = true) =>
  useQuery({
    queryKey: ['guest'],
    queryFn: () => api<GuestView | null>('/guest-sessions/current'),
    staleTime: 60_000,
    enabled,
  });
/** Who can book in this browser: an account, a confirmed phone number, or nobody yet. */
export function useParty() {
  const me = useMe();
  const guest = useGuest(me.data === null);
  const error = me.error ?? guest.error;
  return {
    me: me.data ?? null,
    guest: guest.data ?? null,
    known: !!me.data || !!guest.data,
    ready: me.data !== undefined && (me.data !== null || guest.data !== undefined),
    error,
    refetch: () => void (me.isError ? me : guest).refetch(),
  };
}
/** The server's clock, ticking. Countdowns must not depend on the time set on the phone. */
export function useServerNow(serverNow: string | undefined, receivedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return serverNow ? Date.parse(serverNow) + Math.max(0, now - receivedAt) : now;
}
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
  const { lang } = useT();
  // The same request keeps its key until it succeeds, so trying again after a lost connection cannot do it twice.
  const last = useRef({ request: '', key: '' });
  const m = useMutation({
    mutationFn: (v: { path: string; method?: string; body?: unknown }) => {
      const request = JSON.stringify([v.method, v.path, v.body]);
      if (last.current.request !== request) last.current = { request, key: crypto.randomUUID() };
      return api<Out>(v.path, v.method ?? 'POST', v.body, last.current.key);
    },
    onSuccess: (out) => {
      last.current = { request: '', key: '' };
      onSaved?.(out);
    },
  });
  const fields = m.error instanceof ApiError ? (m.error.body.fieldErrors ?? {}) : {};
  /** Finds "branch.city" for the input named "city" too. */
  const fieldError = (name: string) => {
    const said = Object.entries(fields).find(([k]) => k === name || k.endsWith(`.${name}`))?.[1][0];
    return said && lang === 'hi' ? (hindiMessage(said) ?? said) : said;
  };
  return {
    save: (path: string, body?: unknown, method = 'POST') => m.mutate({ path, method, body }),
    fieldError,
    /** Shown above the button when no single field explains the failure. */
    formError: m.error && !Object.keys(fields).length ? m.error : null,
    busy: m.isPending,
    saved: m.isSuccess,
    data: m.data,
    error: m.error,
    reset: m.reset,
  };
}
