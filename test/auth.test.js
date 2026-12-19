import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { owner } from '../worker/auth.js';

test('Access requires a signed unexpired assertion for this team, app and owner', async (t) => {
  const cfg = {
    AUTH_MODE: 'access',
    ACCESS_TEAM_DOMAIN: 'example.org',
    ACCESS_AUD: crypto.randomUUID(),
    OWNER_EMAIL: 'owner',
  };
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), 'https://example.org/cdn-cgi/access/certs');
    return Response.json({ keys: [jwk] });
  });
  const verify = async (overrides = {}) => {
    const token = await new SignJWT({
      iss: 'https://example.org',
      aud: cfg.ACCESS_AUD,
      email: cfg.OWNER_EMAIL,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256' })
      .sign(privateKey);
    return owner(
      new Request('https://example.org', { headers: { 'cf-access-jwt-assertion': token } }),
      cfg,
    );
  };
  assert.equal(await verify(), true);
  for (const claims of [{ iss: 'unknown' }, { aud: 'unknown' }, { email: 'unknown' }, { exp: 1 }])
    assert.equal(await verify(claims), false);
  assert.equal(
    await owner(
      new Request('https://example.org', {
        headers: { 'cf-access-authenticated-user-email': cfg.OWNER_EMAIL },
      }),
      cfg,
    ),
    false,
  );
});
