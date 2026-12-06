import { createAuthServer } from '@neon/auth/server';
import { IntakeError } from './errors.mjs';

export function visitorIdentity(config) {
  if (!config.mobileAuth) return null;
  const base = new URL(config.mobileAuth.baseUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
      !base.hostname.includes('.neonauth.')) throw new Error('Use the branch’s HTTPS Neon Auth URL.');
  return (req, res) => createAuthServer({
    baseUrl: base.href.replace(/\/$/, ''),
    cookieSecret: config.mobileAuth.secret,
    sameSite: 'strict',
    sessionDataTtl: 30,
    context: () => ({
      getCookies: () => req.get('Cookie') || '',
      getHeader: name => req.get(name) || null,
      getOrigin: () => config.publicUrl,
      getFramework: () => 'express',
      setCookie: (name, value, { maxAge, ...options }) => res.cookie(name, value, {
        ...options, path: '/', encode: String,
        ...(maxAge === undefined ? {} : { maxAge: maxAge * 1000 }),
      }),
    }),
  });
}

export function authResult(result, status, message) {
  if (result.error) throw new IntakeError(status, message);
  return result.data;
}
