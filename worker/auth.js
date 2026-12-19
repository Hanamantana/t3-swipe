import { createRemoteJWKSet, jwtVerify } from 'jose';

let keys, issuer;
export async function bearer(request, secret) {
  if (!secret || secret.length < 16) return false;
  const hash = (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const [a, b] = await Promise.all([
    hash(request.headers.get('authorization') || ''),
    hash('Bearer ' + secret),
  ]);
  return new Uint8Array(a).reduce((diff, v, i) => diff | (v ^ new Uint8Array(b)[i]), 0) === 0;
}
export async function owner(req, env) {
  if (env.AUTH_MODE === 'passcode')
    return env.PASSCODE !== env.BRIDGE_TOKEN && bearer(req, env.PASSCODE);
  if (env.AUTH_MODE !== 'access' || !env.ACCESS_AUD || !env.OWNER_EMAIL || !env.ACCESS_TEAM_DOMAIN)
    return false;
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return false;
  try {
    const team = 'https://' + env.ACCESS_TEAM_DOMAIN;
    if (team !== issuer) {
      keys = createRemoteJWKSet(new URL(team + '/cdn-cgi/access/certs'));
      issuer = team;
    }
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'email'],
    });
    return payload.email.toLowerCase() === env.OWNER_EMAIL.toLowerCase();
  } catch {
    return false;
  }
}
