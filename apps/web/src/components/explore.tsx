'use client';
import type { CategoryView, ListingView, Page } from '@kramik/shared';
import { ACCESSIBILITY, BOOKING_MODES, DAY_PARTS, SORTS } from '@kramik/shared/values';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { List, Map as MapIcon, SlidersHorizontal } from 'lucide-react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { addDays, dayKey, money } from '@/lib/format';
import { ListingCard } from './listing';
import { PlacePicker, useAreas, useSavedPlace } from './place-picker';
import { useT } from './providers';
import { SketchMap } from './sketch-map';
import { Button, Check, cn, Failure, Field, Select, Skeleton } from './ui';

const FILTERS = [
  'q',
  'category',
  'sort',
  'openNow',
  'availableNow',
  'maxPriceMinor',
  'minRating',
  'radiusKm',
  'mode',
  'accessibility',
  'date',
  'part',
];

/** Sorts that compare distances, so they need a place. */
const NEEDS_PLACE = ['nearest', 'fastest'];
/** Shops can take appointments at most this many days ahead. */
const FAR = 60;

/** Filters live in the address, so results can be shared and Back works. The location does not: it stays on the device. */
export function Explore({ category }: { category?: string }) {
  const { t, lang } = useT();
  const path = usePathname();
  const params = useSearchParams();
  const place = useSavedPlace();
  const [open, setOpen] = useState(false);
  const [today] = useState(() => dayKey(Date.now(), 'Asia/Kolkata'));
  const get = (k: string) => params.get(k) ?? '';
  const show = (address: string) => window.history.replaceState(null, '', address);
  const set = (changes: Record<string, string>) => {
    // Read the address itself: two changes can happen before React renders again, and neither may be lost.
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(changes))
      if (v) next.set(k, v);
      else next.delete(k);
    show(`${path}${next.size ? `?${next}` : ''}`);
  };
  const query = new URLSearchParams();
  for (const k of FILTERS) if (get(k)) query.set(k, get(k));
  if (category) query.set('category', category);
  if (place) {
    query.set('lat', String(place.lat));
    query.set('lng', String(place.lng));
  } else {
    query.delete('radiusKm');
    if (NEEDS_PLACE.includes(get('sort'))) query.delete('sort');
  }
  if (!get('date')) query.delete('part');
  const onMap = get('view') === 'map';
  const areas = useAreas(onMap);
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<CategoryView[]>('/categories') });
  const q = useInfiniteQuery({
    queryKey: ['businesses', query.toString()],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(query);
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<ListingView>>(`/businesses?${p}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
    placeholderData: (p) => p,
  });
  const items = q.data?.pages.flatMap((p) => p.items);
  const active = FILTERS.filter((k) => k !== 'sort' && k !== 'q' && get(k)).length;
  const change = (k: string) => (e: { target: { value: string } }) => set({ [k]: e.target.value });

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 md:py-12">
      <form
        role="search"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: String(new FormData(e.currentTarget).get('q')).trim() });
        }}
      >
        <div className="min-w-0 flex-1 basis-64">
          <Field
            key={get('q')}
            name="q"
            type="search"
            label={t('searchLabel')}
            placeholder={t('searchPlaceholder')}
            defaultValue={get('q')}
          />
        </div>
        <PlacePicker className="min-h-12 max-w-full" />
        <Button type="submit" className="min-h-12">
          {t('search')}
        </Button>
      </form>
      <div className="mt-8 gap-10 md:flex">
        <div className="md:w-60 md:shrink-0">
          <Button
            variant="secondary"
            className="w-full md:hidden"
            aria-expanded={open}
            aria-controls="filters"
            onClick={() => setOpen(!open)}
          >
            <SlidersHorizontal aria-hidden className="size-4" /> {t('filters')} {active > 0 && `(${active})`}
          </Button>
          <div
            id="filters"
            role="group"
            aria-label={t('filters')}
            className={cn('space-y-4 pt-4 md:block md:pt-0', !open && 'hidden')}
          >
            {!category && (
              <Select label={t('category')} value={get('category')} onChange={change('category')}>
                <option value="">{t('allCategories')}</option>
                {cats.data?.map((c) => (
                  <option key={c.id} value={c.slug}>
                    {(lang === 'hi' && c.nameHi) || c.name}
                  </option>
                ))}
              </Select>
            )}
            <Check
              label={t('openNow')}
              checked={get('openNow') === 'true'}
              onChange={(e) => set({ openNow: e.target.checked ? 'true' : '' })}
            />
            <Check
              label={t('availableNow')}
              checked={get('availableNow') === 'true'}
              onChange={(e) => set({ availableNow: e.target.checked ? 'true' : '' })}
            />
            <Field
              type="date"
              label={t('freeOn')}
              value={get('date')}
              min={today}
              max={addDays(today, FAR)}
              onChange={(e) => set({ date: e.target.value, ...(!e.target.value && { part: '' }) })}
            />
            {get('date') && (
              <Select label={t('partOfDay')} value={get('part')} onChange={change('part')}>
                <option value="">{t('any')}</option>
                {Object.keys(DAY_PARTS).map((p) => (
                  <option key={p} value={p}>
                    {t(`part_${p as keyof typeof DAY_PARTS}`)}
                  </option>
                ))}
              </Select>
            )}
            {place && (
              <Select label={t('distance')} value={get('radiusKm') || '10'} onChange={change('radiusKm')}>
                {[2, 5, 10, 25, 50].map((n) => (
                  <option key={n} value={n}>
                    {n} km
                  </option>
                ))}
              </Select>
            )}
            <Select label={t('maxPrice')} value={get('maxPriceMinor')} onChange={change('maxPriceMinor')}>
              <option value="">{t('any')}</option>
              {[100, 200, 500, 1000, 2500].map((n) => (
                <option key={n} value={n * 100}>
                  {money(n * 100)}
                </option>
              ))}
            </Select>
            <Select label={t('minRating')} value={get('minRating')} onChange={change('minRating')}>
              <option value="">{t('any')}</option>
              {[3, 4, 4.5].map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </Select>
            <Select label={t('bookingWay')} value={get('mode')} onChange={change('mode')}>
              <option value="">{t('any')}</option>
              {BOOKING_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`mode_${m}`)}
                </option>
              ))}
            </Select>
            <Select label={t('access')} value={get('accessibility')} onChange={change('accessibility')}>
              <option value="">{t('any')}</option>
              {ACCESSIBILITY.map((a) => (
                <option key={a} value={a}>
                  {t(`access_${a}`)}
                </option>
              ))}
            </Select>
            {active > 0 && (
              <Button variant="ghost" className="px-2" onClick={() => show(path)}>
                {t('clearFilters')}
              </Button>
            )}
          </div>
        </div>
        <section aria-label={t('explore')} aria-busy={q.isFetching} className="mt-6 min-w-0 flex-1 md:mt-0">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p role="status" className="text-muted-strong">
              {items && t('shown', { n: items.length })}
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <div
                role="group"
                aria-label={t('showAs')}
                className="flex rounded-lg border border-control p-0.5"
              >
                {([false, true] as const).map((map) => {
                  const Icon = map ? MapIcon : List;
                  return (
                    <Button
                      key={String(map)}
                      variant="ghost"
                      className={cn('px-3', onMap === map && 'bg-brand-soft text-brand-dark')}
                      aria-pressed={onMap === map}
                      onClick={() => set({ view: map ? 'map' : '' })}
                    >
                      <Icon aria-hidden className="size-4" /> {t(map ? 'mapView' : 'listView')}
                    </Button>
                  );
                })}
              </div>
              <div className="w-52">
                <Select
                  label={t('sort')}
                  value={place || !NEEDS_PLACE.includes(get('sort')) ? get('sort') || 'best' : 'best'}
                  onChange={change('sort')}
                >
                  {SORTS.map((s) => (
                    <option key={s} value={s} disabled={NEEDS_PLACE.includes(s) && !place}>
                      {t(`sort_${s}`)}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          </div>
          {(!place || get('sort') === 'fastest') && (
            <p className="mt-2 text-sm text-muted-strong">{t(place ? 'fastestNote' : 'sortNeedsLocation')}</p>
          )}
          <div className="mt-4">
            {q.isPending ? (
              <Skeleton rows={4} />
            ) : q.isError && !items ? (
              <Failure error={q.error} retry={() => void q.refetch()} />
            ) : !items?.length ? (
              <div className="rounded-xl border border-line p-6">
                <h2 className="text-lg font-medium">{t('noResults')}</h2>
                <p className="mt-1 text-muted-strong">{t('noResultsBody')}</p>
              </div>
            ) : (
              <>
                <h2 className="sr-only">{t('explore')}</h2>
                {onMap && (
                  <div className="mb-6">
                    <SketchMap
                      label={t('mapOf')}
                      here={place}
                      areas={areas}
                      points={items.map((i, n) => ({
                        id: i.id,
                        lat: i.lat,
                        lng: i.lng,
                        n: n + 1,
                        label: i.name,
                        href: `/businesses/${i.id}`,
                      }))}
                    />
                  </div>
                )}
                <ul className="divide-y divide-line border-y border-line">
                  {items.map((i, n) => (
                    <li key={i.id}>
                      <ListingCard item={i} n={onMap ? n + 1 : undefined} />
                    </li>
                  ))}
                </ul>
                {q.isError && (
                  <div className="mt-4">
                    <Failure error={q.error} retry={() => void q.fetchNextPage()} />
                  </div>
                )}
                {q.hasNextPage && (
                  <Button
                    variant="secondary"
                    className="mt-6"
                    busy={q.isFetchingNextPage}
                    onClick={() => void q.fetchNextPage()}
                  >
                    {t('loadMore')}
                  </Button>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
