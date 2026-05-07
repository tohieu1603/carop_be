import { logger } from '../config/logger.js';
import { env } from '../config/env.js';

export interface SmsProvider {
  send(phone: string, message: string): Promise<void>;
}

class MockSmsProvider implements SmsProvider {
  async send(phone: string, message: string): Promise<void> {
    // Logger redact rules will mask anything tagged as `otp` in structured fields.
    // The `message` string itself is plaintext for dev visibility.
    logger.info({ provider: 'mock', phone, message }, 'sms_sent');
  }
}

let provider: SmsProvider;
switch (env.SMS_PROVIDER) {
  case 'mock':
  default:
    provider = new MockSmsProvider();
    break;
}

export const sms = provider;

export async function sendOtpSms(phone: string, code: string, scope: string): Promise<void> {
  await sms.send(phone, `[xengap] ${scope}: OTP của bạn là ${code}. Hết hạn sau ít phút.`);
}
