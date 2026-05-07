import { VnpayProvider } from './vnpay.js';

// `mock` shares the VNPay sandbox shape (HMAC + JSON body) with provider
// name 'mock'. Reusing the same parser/signer keeps the test surface small.
export class MockProvider extends VnpayProvider {
  override readonly name: string = 'mock';
}
