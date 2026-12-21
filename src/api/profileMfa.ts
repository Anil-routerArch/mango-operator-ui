import { axiosSec } from './client';
import { getProfileSession, refreshProfile } from './profile';

export type MfaMethod = 'authenticator' | 'email' | 'sms';

type MfaSettings =
  | { method: 'authenticator' | 'email' | '' }
  | { method: 'sms'; phone: string };

export async function startAuthenticatorEnrollment() {
  getProfileSession();
  const { data } = await axiosSec.get<Blob>('totp', {
    params: { reset: true },
    responseType: 'blob',
  });
  if (!data.size || data.type.split(';')[0] !== 'image/svg+xml') {
    throw new Error('OWSEC did not return an authenticator QR code.');
  }
  return data;
}

export async function verifyAuthenticatorCode(index: number, code: string) {
  getProfileSession();
  const { data } = await axiosSec.put<{ nextIndex: number; moreCodes: boolean }>(
    'totp', {}, { params: { index, value: code } },
  );
  if (typeof data?.moreCodes !== 'boolean' ||
      (data.moreCodes && (!Number.isInteger(data.nextIndex) || data.nextIndex <= index))) {
    throw new Error('OWSEC returned an invalid authenticator verification response.');
  }
  return data;
}

export async function sendPhoneVerificationCode(phone: string) {
  getProfileSession();
  await axiosSec.post('sms', { to: phone }, { params: { validateNumber: true } });
}

export async function verifyPhoneCode(phone: string, code: string) {
  getProfileSession();
  await axiosSec.post('sms', { to: phone }, { params: { completeValidation: true, validationCode: code } });
}

export async function updateOwnMfa(settings: MfaSettings) {
  const session = getProfileSession();
  await axiosSec.put(`user/${encodeURIComponent(session.id)}`, {
    userTypeProprietaryInfo: {
      mfa: { enabled: settings.method !== '', method: settings.method },
      ...(settings.method === 'sms' ? { mobiles: [{ number: settings.phone }] } : {}),
    },
  });
  return refreshProfile(session);
}
