import { env } from '../../config/env.js';
import { AppError } from '../app-error.js';
import { MockProvider } from './mock.js';
import type { PaymentProvider } from './provider.js';
import { VnpayProvider } from './vnpay.js';

const PROVIDERS: Record<string, PaymentProvider> = {
  vnpay: new VnpayProvider(env.PAYMENT_HMAC_SECRET),
  mock: new MockProvider(env.PAYMENT_HMAC_SECRET),
};

// `vnpay_sandbox` and `zalopay_sandbox` (future) all share the VNPay-style
// HMAC envelope for now — they map to the same provider key 'vnpay' until a
// dedicated adapter ships.
function envProviderKey(): string {
  switch (env.PAYMENT_PROVIDER) {
    case 'mock':
      return 'mock';
    case 'vnpay_sandbox':
    case 'zalopay_sandbox':
    default:
      return 'vnpay';
  }
}

export function defaultProvider(): PaymentProvider {
  const key = envProviderKey();
  const p = PROVIDERS[key];
  if (!p) throw AppError.internal('payment_provider_unconfigured');
  return p;
}

export function providerByName(name: string): PaymentProvider {
  const p = PROVIDERS[name];
  if (!p) throw AppError.notFound('unknown_payment_provider');
  return p;
}

export type { PaymentProvider } from './provider.js';
