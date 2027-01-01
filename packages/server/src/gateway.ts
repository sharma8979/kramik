import type { Redis } from 'ioredis';
import { createHmac } from 'node:crypto';
import type { Config } from './config';
import { randomToken, safeEqual } from './crypto';
import { AppError } from './errors';

/** One thing a payment company says happened. Only ever built from a signed message or from asking it directly. */
export interface GatewayEvent {
  id: string;
  type: 'payment.captured' | 'payment.failed' | 'refund.processed' | 'refund.failed';
  orderRef: string | null;
  paymentRef: string | null;
  refundRef: string | null;
  amountMinor: number;
  currency: string;
  /** In words a person at the shop can use, without personal data. */
  reason: string | null;
}
export interface Gateway {
  name: string;
  simulated: boolean;
  createOrder(o: { receipt: string; amountMinor: number; currency: string }): Promise<{ ref: string }>;
  /** Null when the signature is not genuine. Works on the exact bytes that arrived. */
  readWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): GatewayEvent | null;
  /** Everything that happened to an order, for messages that never arrived. */
  eventsOf(orderRef: string): Promise<GatewayEvent[]>;
  /** The same key never gives money back twice. */
  refund(o: { key: string; paymentRef: string; amountMinor: number }): Promise<{ ref: string }>;
  /** Null while the refund is still on its way. */
  refundResult(refundRef: string): Promise<GatewayEvent | null>;
}

export const SIGNATURE_HEADER = 'x-gateway-signature';
export const sign = (secret: string, raw: string | Buffer) =>
  createHmac('sha256', secret).update(raw).digest('hex');

interface SimOrder {
  amountMinor: number;
  currency: string;
  payments: { ref: string; state: 'captured' | 'failed'; amountMinor: number }[];
}
interface SimRefund {
  paymentRef: string;
  amountMinor: number;
  state: 'processing' | 'processed' | 'failed';
}
const DAY = 86_400;

/**
 * Stands in for a payment company. No money moves and no card data exists. It keeps its own books in Redis and signs
 * its messages the way a real one does, so the code that receives them is the code that will run later.
 */
export class SimulatedGateway implements Gateway {
  readonly name = 'simulator';
  readonly simulated = true;
  constructor(
    private readonly redis: Redis,
    private readonly secret: string,
  ) {}

  async createOrder(o: { receipt: string; amountMinor: number; currency: string }) {
    const ref = `sim_order_${randomToken().slice(0, 16)}`;
    await this.save(`order:${ref}`, {
      amountMinor: o.amountMinor,
      currency: o.currency,
      payments: [],
    } satisfies SimOrder);
    return { ref };
  }
  readWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const given = headers[SIGNATURE_HEADER];
    if (typeof given !== 'string' || !safeEqual(given, sign(this.secret, raw))) return null;
    return JSON.parse(raw.toString('utf8')) as GatewayEvent;
  }
  async eventsOf(orderRef: string) {
    const o = await this.load<SimOrder>(`order:${orderRef}`);
    return (o?.payments ?? []).map((p) => this.paymentEvent(orderRef, o!.currency, p));
  }
  async refund(o: { key: string; paymentRef: string; amountMinor: number }) {
    const ref = `sim_refund_${o.key}`;
    // Asked again with the same key: the first answer stands.
    await this.redis.set(
      `sim:pay:refund:${ref}`,
      JSON.stringify({
        paymentRef: o.paymentRef,
        amountMinor: o.amountMinor,
        state: 'processing',
      } satisfies SimRefund),
      'EX',
      30 * DAY,
      'NX',
    );
    return { ref };
  }
  async refundResult(ref: string): Promise<GatewayEvent | null> {
    const r = await this.load<SimRefund>(`refund:${ref}`);
    if (!r) return null;
    // Real refunds take days. This one is done the second time anyone asks.
    if (r.state === 'processing') {
      await this.save(`refund:${ref}`, { ...r, state: 'processed' } satisfies SimRefund);
      return null;
    }
    return {
      id: `${ref}:${r.state}`,
      type: r.state === 'processed' ? 'refund.processed' : 'refund.failed',
      orderRef: null,
      paymentRef: r.paymentRef,
      refundRef: ref,
      amountMinor: r.amountMinor,
      currency: 'INR',
      reason: r.state === 'failed' ? 'The bank refused the refund' : null,
    };
  }

  /** The test page's buttons: what the customer did, and the signed message about it. */
  async act(orderRef: string, result: 'captured' | 'failed') {
    const o = await this.load<SimOrder>(`order:${orderRef}`);
    if (!o) return null;
    const p = { ref: `sim_pay_${randomToken().slice(0, 16)}`, state: result, amountMinor: o.amountMinor };
    await this.save(`order:${orderRef}`, { ...o, payments: [...o.payments, p] });
    return this.signed(this.paymentEvent(orderRef, o.currency, p));
  }
  /** Makes the next refund of this payment fail, to try out what happens then. */
  async failRefund(refundRef: string) {
    const r = await this.load<SimRefund>(`refund:${refundRef}`);
    if (r) await this.save(`refund:${refundRef}`, { ...r, state: 'failed' });
  }
  signed(event: GatewayEvent) {
    const raw = Buffer.from(JSON.stringify(event));
    return { raw, headers: { [SIGNATURE_HEADER]: sign(this.secret, raw) } };
  }
  private paymentEvent(orderRef: string, currency: string, p: SimOrder['payments'][number]): GatewayEvent {
    return {
      id: `${p.ref}:${p.state}`,
      type: p.state === 'captured' ? 'payment.captured' : 'payment.failed',
      orderRef,
      paymentRef: p.ref,
      refundRef: null,
      amountMinor: p.amountMinor,
      currency,
      reason: p.state === 'failed' ? 'The test payment was refused' : null,
    };
  }
  private save = (key: string, v: object) =>
    this.redis.set(`sim:pay:${key}`, JSON.stringify(v), 'EX', 30 * DAY);
  private async load<T>(key: string): Promise<T | null> {
    const v = await this.redis.get(`sim:pay:${key}`);
    return v ? (JSON.parse(v) as T) : null;
  }
}

/** For a Kramik without online payment: it accepts no order and believes no message. */
const noGateway: Gateway = {
  name: 'none',
  simulated: false,
  createOrder: () => Promise.reject(new AppError('UNAVAILABLE', 'Online payment is not available')),
  readWebhook: () => null,
  eventsOf: () => Promise.resolve([]),
  refund: () => Promise.reject(new AppError('UNAVAILABLE', 'Online payment is not available')),
  refundResult: () => Promise.resolve(null),
};
export function createGateway(config: Config, redis: Redis): Gateway {
  if (config.PAYMENT_ADAPTER === 'none') return noGateway;
  if (config.deployed) throw new Error('No production payment provider is integrated yet');
  return new SimulatedGateway(redis, config.PAYMENT_WEBHOOK_SECRET);
}
