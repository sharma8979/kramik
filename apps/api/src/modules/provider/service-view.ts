import type { Pricing, ServiceView } from '@kramik/shared';

interface VersionRow {
  id: string;
  version: number;
  pricingMode: 'FIXED' | 'RANGE' | 'QUOTE';
  priceMinor: number;
  minPriceMinor: number | null;
  maxPriceMinor: number | null;
  durationMin: number;
  durationLowMin: number;
  durationHighMin: number;
  requiredResourceTypes: ServiceView['requiredResourceTypes'];
}
interface ServiceRow {
  id: string;
  name: string;
  nameHi: string | null;
  description: string | null;
  status: ServiceView['status'];
  serviceVersions: VersionRow[];
}
const pricingOf = (v: VersionRow): Pricing =>
  v.pricingMode === 'RANGE'
    ? { mode: 'RANGE', minPriceMinor: v.minPriceMinor!, maxPriceMinor: v.maxPriceMinor! }
    : v.pricingMode === 'QUOTE'
      ? { mode: 'QUOTE' }
      : { mode: 'FIXED', priceMinor: v.priceMinor };

/** Expects each service with only its active version loaded. */
export const serviceViews = (rows: ServiceRow[]): ServiceView[] =>
  rows.flatMap((s) => {
    const v = s.serviceVersions[0];
    if (!v) return [];
    return {
      id: s.id,
      versionId: v.id,
      version: v.version,
      name: s.name,
      nameHi: s.nameHi,
      description: s.description,
      status: s.status,
      pricing: pricingOf(v),
      durationMin: v.durationMin,
      durationLowMin: v.durationLowMin,
      durationHighMin: v.durationHighMin,
      requiredResourceTypes: v.requiredResourceTypes,
    };
  });
/** Database columns for a price. For a range, `price_minor` holds the lowest price. */
export const pricingColumns = (p: Pricing) => ({
  pricingMode: p.mode,
  priceMinor: p.mode === 'FIXED' ? p.priceMinor : p.mode === 'RANGE' ? p.minPriceMinor : 0,
  minPriceMinor: p.mode === 'RANGE' ? p.minPriceMinor : null,
  maxPriceMinor: p.mode === 'RANGE' ? p.maxPriceMinor : null,
});
