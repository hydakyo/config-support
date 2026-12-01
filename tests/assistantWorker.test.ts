import assert from 'node:assert/strict';
import { test } from 'node:test';
import assistantWorker from '../src/assistantWorker.ts';

function urlsafe(bytes: Uint8Array) {
  return btoa(Array.from(bytes, (value) => String.fromCharCode(value)).join(''))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function jsonPart(value: unknown) {
  return urlsafe(new TextEncoder().encode(JSON.stringify(value)));
}

async function accessToken(kid: string, claims: Record<string, unknown>, privateKey: CryptoKey) {
  const header = jsonPart({ alg: 'RS256', kid });
  const payload = jsonPart(claims);
  const bytes = new TextEncoder().encode(`${header}.${payload}`);
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, bytes));
  return `${header}.${payload}.${urlsafe(signature)}`;
}

test('Pages assistant protects its API and forwards non-API requests to static assets', async () => {
  const api = await assistantWorker.fetch(new Request('https://config.test/api/assistant/turn', { method: 'GET' }), {
    ASSETS: { fetch: async () => new Response('asset') },
  });
  assert.equal(api.status, 405);

  const denied = await assistantWorker.fetch(new Request('https://config.test/api/assistant/turn', {
    method: 'POST', headers: { origin: 'https://config.test', 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'FortiGate HA' }], context: {} }),
  }), { ASSETS: { fetch: async () => new Response('asset') }, ASSISTANT_APP_ORIGIN: 'https://config.test' });
  assert.equal(denied.status, 401);

  const wrongOrigin = await assistantWorker.fetch(new Request('https://config.test/api/assistant/turn', {
    method: 'POST', headers: { origin: 'https://attacker.test' }, body: '{}',
  }), { ASSETS: { fetch: async () => new Response('asset') }, ASSISTANT_APP_ORIGIN: 'https://config.test' });
  assert.equal(wrongOrigin.status, 403);

  const assets = await assistantWorker.fetch(new Request('https://config.test/'), {
    ASSETS: { fetch: async () => new Response('static app') },
  });
  assert.equal(await assets.text(), 'static app');

  const pagesDev = await assistantWorker.fetch(new Request('https://network-baseline-config.pages.dev/'), {
    ASSETS: { fetch: async () => new Response('asset') }, ASSISTANT_APP_ORIGIN: 'https://config.test',
  });
  assert.equal(pagesDev.status, 404, 'the Pages hostname must not bypass the canonical Access-protected domain');
});

test('authorized assistant turn validates Cloudflare Access JWT and uses stateless DeepSeek Flash structured output', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const kid = 'test-access-key';
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const now = Math.floor(Date.now() / 1000);
  const token = await accessToken(kid, { iss: 'https://example.cloudflareaccess.com', aud: ['app-aud'],
    exp: now + 300, iat: now, sub: 'user-123', email: 'network@example.com' }, pair.privateKey);
  const originalFetch = globalThis.fetch;
  let providerBody: Record<string, unknown> | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input);
    if (address.endsWith('/cdn-cgi/access/certs')) {
      return Response.json({ keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }] },
        { headers: { 'cache-control': 'max-age=300' } });
    }
    assert.equal(address, 'https://api.deepseek.com/responses');
    providerBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
      message: 'Đã tạo bản thiết kế.', clarifications: [], assumptions: [], workspacePatch: {},
    }) }] }] });
  }) as typeof fetch;

  try {
    const response = await assistantWorker.fetch(new Request('https://config.test/api/assistant/turn', {
      method: 'POST', headers: { origin: 'https://config.test', 'content-type': 'application/json',
        'cf-access-jwt-assertion': token },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'FortiGate 200F' }], context: { target: 'device' } }),
    }), {
      ASSETS: { fetch: async () => new Response('asset') }, ASSISTANT_APP_ORIGIN: 'https://config.test',
      ACCESS_TEAM_DOMAIN: 'https://example.cloudflareaccess.com',
      ACCESS_AUD: 'app-aud', ACCESS_ALLOWED_EMAILS: 'network@example.com', DEEPSEEK_API_KEY: 'test-secret',
      ASSISTANT_RATE_LIMITER: { limit: async () => ({ success: true }) },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { plan: { message: string } }).plan.message, 'Đã tạo bản thiết kế.');
    assert.equal(providerBody?.model, 'deepseek-flash');
    assert.equal(providerBody?.store, false);
    assert.deepEqual(providerBody?.reasoning, { effort: 'none' });
    assert.equal(providerBody?.temperature, 0.2);
    assert.equal(providerBody?.instructions && String(providerBody.instructions).includes('cổng'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
