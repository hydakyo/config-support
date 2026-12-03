import assert from 'node:assert/strict';
import { test } from 'node:test';
import assistantWorker from '../src/assistantWorker.ts';
import { readAssistantPlan } from '../src/assistantPlanValidation.ts';
import { applyAssistantWorkspacePatch } from '../src/assistantPatch.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { assistantResponseSchema, assistantTrafficResponseSchema } from '../src/assistantContract.ts';
import { encodeAssistantTurn, assistantTurnLimits } from '../src/assistantTurn.ts';
import { diagramImageBytes, diagramSchema, diagramUrl } from '../src/assistantDiagram.ts';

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

test('Pages assistant checks method, origin and authentication before processing API requests', async () => {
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

  const pagesDev = await assistantWorker.fetch(new Request('https://network-baseline-config.pages.dev/'), {
    ASSETS: { fetch: async () => new Response('asset') }, ASSISTANT_APP_ORIGIN: 'https://config.test',
  });
  assert.equal(pagesDev.status, 404, 'the Pages hostname must not bypass the canonical Access-protected domain');
});

test('Pages never serves a static file without its canonical host and valid Access identity', async () => {
  const blockedAssets = { fetch: async () => assert.fail('A denied request reached static assets') };
  const env = { ASSETS: blockedAssets, ASSISTANT_APP_ORIGIN: 'https://config.test',
    ACCESS_TEAM_DOMAIN: 'asset-tests.cloudflareaccess.com', ACCESS_AUD: 'pages-audience' };
  for (const path of ['/', '/index.html', '/assets/config.js']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await assistantWorker.fetch(new Request(`https://config.test${path}`, { method }), env);
      assert.equal(response.status, 401);
    }
  }
  for (const origin of [undefined, '', 'https://config.test/nested']) {
    const response = await assistantWorker.fetch(new Request('https://config.test/'), { ...env, ASSISTANT_APP_ORIGIN: origin });
    assert.ok(response.status >= 400);
  }
});

test('only an authorized Access user receives a private, non-cacheable Pages asset', async (t) => {
  const issuer = 'https://asset-tests.cloudflareaccess.com';
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const kid = 'asset-key';
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  t.mock.method(globalThis, 'fetch', async (address: string) => {
    assert.equal(address, issuer + '/cdn-cgi/access/certs');
    return Response.json({ keys: [{ ...jwk, kid, use: 'sig', alg: 'RS256' }] });
  });
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuer, aud: ['pages-audience'], exp: now + 600, sub: 'staff-id', email: 'staff@example.com' };
  const env = {
    ASSETS: { fetch: async () => new Response('private application', { headers: {
      'content-type': 'text/html', 'cache-control': 'public, max-age=600', 'cdn-cache-control': 'public',
    } }) },
    ASSISTANT_APP_ORIGIN: 'https://config.test', ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: 'pages-audience',
    ACCESS_ALLOWED_EMAILS: 'staff@example.com',
  };
  const request = (host: string, token: string) => new Request(`https://${host}/index.html`, {
    headers: { 'cf-access-jwt-assertion': token },
  });
  const token = await accessToken(kid, claims, pair.privateKey);
  const sessionRequest = (assertion: string) => new Request('https://config.test/api/assistant/session', {
    headers: { 'cf-access-jwt-assertion': assertion },
  });
  const session = await assistantWorker.fetch(sessionRequest(token), env);
  assert.equal(session.status, 200);
  assert.match(session.headers.get('cache-control') ?? '', /no-store/);
  const identity = await session.json() as { scope: string };
  assert.deepEqual(Object.keys(identity), ['scope']);
  assert.match(identity.scope, /^[a-f0-9]{64}$/);
  const renewed = await accessToken(kid, { ...claims, exp: now + 800 }, pair.privateKey);
  assert.deepEqual(await (await assistantWorker.fetch(sessionRequest(renewed), env)).json(), identity);
  const secondUser = await accessToken(kid, { ...claims, sub: 'staff-two' }, pair.privateKey);
  assert.notDeepEqual(await (await assistantWorker.fetch(sessionRequest(secondUser), env)).json(), identity);
  assert.equal((await assistantWorker.fetch(sessionRequest(''), env)).status, 401);
  const staleTurn = new Request('https://config.test/api/assistant/turn', {
    method: 'POST', headers: { origin: 'https://config.test', 'cf-access-jwt-assertion': secondUser,
      'x-assistant-session': identity.scope }, body: '{}',
  });
  assert.equal((await assistantWorker.fetch(staleTurn, env)).status, 401);
  const authorized = await assistantWorker.fetch(request('config.test', token), env);
  assert.equal(authorized.status, 200);
  assert.equal(await authorized.text(), 'private application');
  assert.equal(authorized.headers.get('content-type'), 'text/html');
  assert.match(authorized.headers.get('cache-control') ?? '', /private/);
  assert.match(authorized.headers.get('cache-control') ?? '', /no-store/);
  assert.doesNotMatch(authorized.headers.get('cdn-cache-control') ?? '', /public/);

  const blocked = { ...env, ASSETS: { fetch: async () => assert.fail('A denied request reached static assets') } };
  for (const overrides of [{ aud: ['another-app'] }, { email: 'other@example.com' }, { exp: now - 1 }]) {
    const rejected = await accessToken(kid, { ...claims, ...overrides }, pair.privateKey);
    assert.equal((await assistantWorker.fetch(request('config.test', rejected), blocked)).status, 401);
  }
  assert.equal((await assistantWorker.fetch(request('project.pages.dev', token), blocked)).status, 404);
  assert.equal((await assistantWorker.fetch(request('config.test', token), { ...blocked, ACCESS_AUD: undefined })).status, 401);
});

test('authorized assistant turn validates Cloudflare Access JWT and uses stateless DeepSeek Flash structured output', async t => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const kid = 'test-access-key';
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const now = Math.floor(Date.now() / 1000);
  const token = await accessToken(kid, { iss: 'https://example.cloudflareaccess.com', aud: ['app-aud'],
    exp: now + 300, iat: now, sub: 'user-123', email: 'network@example.com' }, pair.privateKey);
  const originalFetch = globalThis.fetch;
  let providerBody: Record<string, unknown> | undefined;
  const validPlan = { message: 'Đã tạo bản thiết kế.', clarifications: [], assumptions: [],
    workspacePatch: { device: { hostname: 'SW-LAB' } } };
  const message = (text: string) => ({ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text }] });
  let providerResponse: unknown = { status: 'completed', output: [message(JSON.stringify(validPlan))] };
  let providerSequence: unknown[] = [];
  let providerCalls = 0;
  let providerStatus = 200;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input);
    if (address.endsWith('/cdn-cgi/access/certs')) {
      return Response.json({ keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }] },
        { headers: { 'cache-control': 'max-age=300' } });
    }
    assert.equal(address, 'https://api.deepseek.com/responses');
    providerBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    providerCalls++;
    return Response.json(providerSequence.shift() ?? providerResponse, { status: providerStatus });
  }) as typeof fetch;

  const env = {
    ASSETS: { fetch: async () => new Response('asset') }, ASSISTANT_APP_ORIGIN: 'https://config.test',
    ACCESS_TEAM_DOMAIN: 'https://example.cloudflareaccess.com',
    ACCESS_AUD: 'app-aud', ACCESS_ALLOWED_EMAILS: 'network@example.com', DEEPSEEK_API_KEY: 'test-secret',
    ASSISTANT_LIMIT_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ allowed: 1 }) }) }) },
  };
  const send = (content: string, context: Record<string, unknown> = { target: 'device' },
    history: { role: 'user' | 'assistant'; content: string }[] = []) => assistantWorker.fetch(new Request('https://config.test/api/assistant/turn', {
    method: 'POST', headers: { origin: 'https://config.test', 'content-type': 'application/json',
      'cf-access-jwt-assertion': token },
    body: encodeAssistantTurn([...history, { role: 'user', content }], context),
  }), env);
  try {
    const response = await send('FortiGate 200F');
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { plan: { message: string } }).plan.message, 'Đã tạo bản thiết kế.');
    assert.equal(providerBody?.model, 'deepseek-flash');
    assert.equal(providerBody?.store, false);
    assert.deepEqual(providerBody?.reasoning, { effort: 'none' });
    assert.equal(providerBody?.temperature, 0.2);
    assert.equal(providerBody?.instructions && String(providerBody.instructions).includes('cổng'), true);
    assert.deepEqual(providerBody?.text, { format: { type: 'json_schema', name: 'network_config_assistant_plan', schema: assistantResponseSchema } });
    const input = providerBody?.input as Array<{ role: string; content: string }>;
    assert.equal(input[0].role, 'user');
    assert.match(input[0].content, /"target":"device"/);
    assert.deepEqual(input.slice(1), [{ role: 'user', content: 'FortiGate 200F' }]);
    assert.ok(!String(providerBody?.instructions).includes('"target":"device"'));
    assert.deepEqual((providerBody?.tools as { type: string; name: string }[]).map(({ type, name }) => ({ type, name })),
      [{ type: 'function', name: 'lookup_device_catalog' }]);

    const link = { source: 'Trunk VLAN 20 chạy từ FW-A cổng port9 sang CORE-A cổng Gi1/0/1',
      a: 'FW-A cổng port9', b: 'CORE-A cổng Gi1/0/1', traffic: 'Trunk VLAN 20' };
    const topology = { ...validPlan, workspacePatch: {}, topologyPlan: { evidence: [], links: [link] } };
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify(topology))] }];
    const groundedLink = await send(link.source, { target: 'device', topologyContext: { retryEvidence: true } });
    assert.equal(groundedLink.status, 200);
    assert.deepEqual(await groundedLink.json(), { plan: topology });
    assert.match(JSON.stringify(providerBody?.input), /retryEvidence/);

    const egress = { kind: 'policy', source: 'HTTPS tới 198.18.3.20 được cho phép từ VLAN 20 trên FW-A qua cổng port19',
      device: 'trên FW-A', service: 'HTTPS', destination: 'tới 198.18.3.20', decision: 'cho phép', vlan: 'từ VLAN 20', port: 'qua cổng port19' };
    const declaration = { ...validPlan, workspacePatch: {}, topologyPlan: { evidence: [], links: [link], egress: [egress] } };
    const declarationOutput = { status: 'completed', output: [message(JSON.stringify(declaration))] };
    providerSequence = [declarationOutput];
    const groundedCreation = await send(link.source + '. ' + egress.source);
    assert.equal(groundedCreation.status, 200);
    assert.deepEqual(await groundedCreation.json(), { plan: declaration });
    providerSequence = [declarationOutput];
    assert.equal((await send(egress.source, { topologyContext: { amendment: true } })).status, 502);

    const beforeAmendment = providerCalls;
    const privateContext = { topologyContext: { amendment: true }, currentDesign: { hostname: 'LOCAL-DRAFT-ONLY' } };
    const amendment = 'Đổi next-hop của route mặc định trên FW-A sang 203.0.113.3';
    assert.equal((await send(amendment + '\nconfig firewall policy', privateContext)).status, 400);
    assert.equal(providerCalls, beforeAmendment);
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify({
      message: 'Đối chiếu lại next-hop.', clarifications: [], assumptions: [], workspacePatch: {}, topologyPlan: { evidence: [amendment] },
    }))] }];
    assert.equal((await send(amendment, privateContext, [{ role: 'user', content: 'LOCAL-HISTORY-ONLY' }])).status, 200);
    const amendmentInput = providerBody?.input as { role: string; content: string }[];
    assert.match(amendmentInput[0].content, /"amendment":true/);
    assert.doesNotMatch(JSON.stringify(amendmentInput), /LOCAL-DRAFT-ONLY|LOCAL-HISTORY-ONLY/);
    assert.deepEqual(amendmentInput.slice(1), [{ role: 'user', content: amendment }]);
    assert.deepEqual(providerBody?.tools, []);

    const sanRequest = 'Tạo zoning SAN cho Brocade G610 9.2.2c1';
    const sanContext = { sanZoning: true, currentDesign: { hostname: 'LOCAL-SAN-DRAFT' } };
    const beforeSan = providerCalls;
    assert.equal((await send(sanRequest + '\nSAN-A:admin> cfgactvshow', sanContext)).status, 400);
    assert.equal(providerCalls, beforeSan);
    const sanPlan = { ...validPlan, workspacePatch: {}, topologyPlan: { kind: 'san-zoning', evidence: [sanRequest] } };
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify(sanPlan))] }];
    const sanResponse = await send(sanRequest, sanContext, [{ role: 'user', content: 'LOCAL-SAN-HISTORY' }]);
    assert.equal(sanResponse.status, 200);
    assert.deepEqual(await sanResponse.json(), { plan: sanPlan });
    const sanInput = providerBody?.input as { role: string; content: string }[];
    assert.deepEqual(JSON.parse(sanInput[0].content.split('\n')[1]), { sanZoning: true });
    assert.deepEqual(sanInput.slice(1), [{ role: 'user', content: sanRequest }]);
    assert.deepEqual(providerBody?.tools, []);
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify(validPlan))] }];
    assert.equal((await send(sanRequest, sanContext)).status, 502, 'SAN mode only accepts literal extraction');

    const panosRequest = 'Cấu hình HA Palo Alto PA-440 PAN-OS 11.2.16-h2';
    const panosContext = { panosHa: true, currentDesign: { hostname: 'PRIVATE-PANOS-DRAFT' } };
    const beforePanos = providerCalls;
    assert.equal((await send(panosRequest + '\nadmin@PA-A(active)> show high-availability all', panosContext)).status, 400);
    assert.equal(providerCalls, beforePanos);
    const panosPlan = { ...validPlan, workspacePatch: {}, topologyPlan: { kind: 'panos-ha', evidence: [panosRequest] } };
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify(panosPlan))] }];
    const panosResponse = await send(panosRequest, panosContext, [{ role: 'user', content: 'LOCAL-PANOS-HISTORY' }]);
    assert.equal(panosResponse.status, 200);
    assert.deepEqual(await panosResponse.json(), { plan: panosPlan });
    const panosInput = providerBody?.input as { role: string; content: string }[];
    assert.deepEqual(JSON.parse(panosInput[0].content.split('\n')[1]), { panosHa: true });
    assert.deepEqual(panosInput.slice(1), [{ role: 'user', content: panosRequest }]);
    assert.deepEqual(providerBody?.tools, []);
    assert.equal(providerBody?.tool_choice, 'none');

    const pairRequest = 'Dựng cặp vPC N9K-C93180YC-FX3 NX-OS 10.4(8)M';
    const pairContext = { switchPair: 'nexus-vpc', currentDesign: { hostname: 'PRIVATE-SWITCH-DRAFT' } };
    const beforePair = providerCalls;
    assert.equal((await send(pairRequest + '\nNX-A# show vpc brief', pairContext)).status, 400);
    assert.equal(providerCalls, beforePair);
    const pairPlan = { ...validPlan, workspacePatch: {}, topologyPlan: { kind: 'switch-pair', evidence: [pairRequest] } };
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify(pairPlan))] }];
    const pairResponse = await send(pairRequest, pairContext, [{ role: 'user', content: 'LOCAL-SWITCH-HISTORY' }]);
    assert.equal(pairResponse.status, 200);
    assert.deepEqual(await pairResponse.json(), { plan: pairPlan });
    const pairInput = providerBody?.input as { role: string; content: string }[];
    assert.deepEqual(JSON.parse(pairInput[0].content.split('\n')[1]), { switchPair: 'nexus-vpc' });
    assert.deepEqual(pairInput.slice(1), [{ role: 'user', content: pairRequest }]);
    assert.deepEqual(providerBody?.tools, []);

    const edit = { source: 'Trên FW-B, gateway của WAN dự phòng đổi sang 198.18.1.3', device: 'Trên FW-B',
      field: 'gateway', object: 'WAN dự phòng', action: 'đổi', value: '198.18.1.3' };
    const editPlan = { ...validPlan, workspacePatch: {}, topologyPlan: { evidence: [], edits: [edit] } };
    const editOutput = { status: 'completed', output: [message(JSON.stringify(editPlan))] };
    providerSequence = [editOutput];
    const groundedEdit = await send(edit.source, { ...privateContext,
      topologyContext: { amendment: true, retryEvidence: true, draft: 'LOCAL-DRAFT-ONLY' } },
      [{ role: 'user', content: 'LOCAL-HISTORY-ONLY' }]);
    assert.equal(groundedEdit.status, 200);
    assert.deepEqual(await groundedEdit.json(), { plan: editPlan });
    const retryInput = providerBody?.input as { role: string; content: string }[];
    assert.deepEqual(JSON.parse(retryInput[0].content.split('\n')[1]), { topologyContext: { amendment: true, retryEvidence: true } });
    assert.deepEqual(retryInput.slice(1), [{ role: 'user', content: edit.source }]);
    providerSequence = [editOutput];
    assert.equal((await send(edit.source)).status, 502, 'edit quotes require an existing topology amendment');

    const trafficQuestion = '198.18.3.20 có nhận HTTPS từ VLAN USERS qua FW-B được không?';
    const trafficPlan = { kind: 'flow', source: 'từ VLAN USERS', destination: '198.18.3.20', service: 'HTTPS', firewall: 'qua FW-B' };
    const trafficContext = { trafficQuery: true, topologyContext: { draft: 'LOCAL-TRAFFIC-DRAFT' }, currentCli: 'LOCAL-CLI' };
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify(trafficPlan))] }];
    const traffic = await send(trafficQuestion, trafficContext, [{ role: 'user', content: 'LOCAL-TRAFFIC-HISTORY' }]);
    assert.equal(traffic.status, 200);
    assert.deepEqual(await traffic.json(), { plan: trafficPlan });
    assert.deepEqual(providerBody?.input, [{ role: 'user', content: trafficQuestion }]);
    assert.equal(providerBody?.model, 'deepseek-flash');
    assert.equal(providerBody?.store, false);
    assert.deepEqual(providerBody?.tools, []);
    assert.equal(providerBody?.tool_choice, 'none');
    assert.deepEqual(providerBody?.text, { format: { type: 'json_schema', name: 'network_traffic_query', schema: assistantTrafficResponseSchema } });
    providerSequence = [{ status: 'completed', output: [message(JSON.stringify({ ...trafficPlan, workspacePatch: {} }))] }];
    assert.equal((await send(trafficQuestion, trafficContext)).status, 502);
    const beforePrivateTraffic = providerCalls;
    assert.equal((await send('Kiểm tra luồng, api-key: test-traffic-secret', trafficContext)).status, 400);
    assert.equal(providerCalls, beforePrivateTraffic);

    const catalogCall = (call_id: string, name = 'lookup_device_catalog') => ({ type: 'function_call', status: 'completed', call_id, name,
      arguments: { model: 'N9K-C93180YC-FX3', version: '10.4(8)M', topology: 'nexus-vpc', port: 'Ethernet1/49' } });
    const outputWithCall = (id: string, name?: string) => ({ status: 'completed', output: [catalogCall(id, name)] });
    const beforeCatalog = providerCalls;
    providerSequence = [{ status: 'completed', output: [{ type: 'reasoning', content: [{ type: 'reasoning_text', text: 'internal fixture' }] }, catalogCall('lookup-1')] }];
    const lookedUp = await send('Nexus N9K-C93180YC-FX3 10.4(8)M vPC dùng Ethernet1/49');
    assert.equal(lookedUp.status, 200);
    assert.deepEqual(await lookedUp.json(), { plan: validPlan });
    assert.equal(providerCalls, beforeCatalog + 2);
    const continuation = providerBody?.input as { type?: string; call_id?: string; output?: string }[];
    const toolReply = continuation.find(item => item.type === 'function_call_output');
    assert.equal(toolReply?.call_id, 'lookup-1');
    const found = JSON.parse(toolReply?.output ?? '{}');
    assert.equal(found.release.version, '10.4(8)M');
    assert.equal(found.status, 'exact-release');
    assert.equal(found.ports[0].name, 'Ethernet1/49');
    assert.ok(found.topologyFields[0].fields.includes('peerLinkA1'));
    assert.ok(found.topologyFields[0].hardware.peerLinkCandidates.includes('Ethernet1/49'));
    assert.ok(continuation.some(item => item.type === 'reasoning'));

    providerSequence = [outputWithCall('other', 'execute_network_command')];
    const beforeUnknownTool = providerCalls;
    assert.equal((await send('Cấu hình vPC')).status, 502);
    assert.equal(providerCalls, beforeUnknownTool + 1);
    providerSequence = [outputWithCall('repeat'), outputWithCall('repeat')];
    const beforeDuplicate = providerCalls;
    assert.equal((await send('Cấu hình vPC')).status, 502);
    assert.equal(providerCalls, beforeDuplicate + 2);
    providerSequence = [outputWithCall('one'), outputWithCall('two'), outputWithCall('three')];
    const beforeLimit = providerCalls;
    assert.equal((await send('Cấu hình vPC')).status, 502);
    assert.equal(providerCalls, beforeLimit + 3);
    assert.equal(providerBody?.tool_choice, 'none');

    const cisco = { vendor: 'cisco', model: 'C1000-24T-4G-L', version: '15.2(7)E14', build: '', hostname: 'SW-LAB' };
    const switchRows = [
      { type: 'vlan', id: '20', name: 'USERS', portsA: '', portsB: '', lacp: '' },
      { type: 'port', id: '', name: '', portsA: '1', portsB: '', lacp: '',
        membership: { mode: 'access', vlanId: '20', taggedIds: [], tagNative: false } },
    ];
    const switchPlan = { ...validPlan, workspacePatch: { device: cisco, values: { 'switch-rows': switchRows } } };
    providerResponse = { status: 'completed', output: [message(JSON.stringify(switchPlan))] };
    const proposed = await send('C1000-24T-4G-L, IOS 15.2(7)E14, hostname SW-LAB, VLAN 20 USERS, cổng 1 access VLAN 20');
    assert.equal(proposed.status, 200, 'provider switch rows must not require local editor keys');
    const parsed = readAssistantPlan((await proposed.json() as { plan: unknown }).plan);
    assert.ok(parsed);
    const applied = applyAssistantWorkspacePatch({
      project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: '' },
        profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {},
    }, parsed.workspacePatch);
    assert.equal(applied.rejected, false);
    const cli = evaluateWorkspace(applied.workspace).result.previewBlocks.find(({ file }) => file === '02-interfaces.cli')?.cli;
    assert.match(cli ?? '', /vlan 20[\s\S]*?name USERS/);
    assert.match(cli ?? '', /interface Gi1\/0\/1[\s\S]*?switchport access vlan 20/);

    const question = { message: 'Cần biết phiên bản đang chạy.', clarifications: ['Thiết bị đang chạy firmware nào?'],
      assumptions: [], workspacePatch: {} };
    providerResponse = { status: 'completed', output: [message(JSON.stringify(question))] };
    const clarification = await send('Cấu hình baseline FortiGate 201G');
    assert.equal(clarification.status, 200);
    assert.deepEqual(readAssistantPlan((await clarification.json() as { plan: unknown }).plan), question);

    for (const bad of [
      { status: 'incomplete', output: [message(JSON.stringify(validPlan))] },
      { status: 'completed', output: [{ ...message(JSON.stringify(validPlan)), status: 'incomplete' }] },
      { status: 'completed', output: [{ type: 'reasoning', content: [ { type: 'output_text', text: JSON.stringify(validPlan) } ] }] },
      { status: 'completed', output: [message('{"message":')] },
      { status: 'completed', output: [message(JSON.stringify({ ...validPlan, workspacePatch: { vlans: { id: '10' } } }))] },
      { status: 'completed', output: [message(JSON.stringify({ ...validPlan, workspacePatch: { values: { 'switch-rows': [{}] } } }))] },
      { status: 'completed', output: [message(JSON.stringify({ ...validPlan, workspacePatch: { madeUpField: '10' } }))] },
      { status: 'completed', output: [message(JSON.stringify({ ...validPlan, message: 'set password sample-fixture' }))] },
      { status: 'completed', output: [message(JSON.stringify({ ...validPlan, workspacePatch: { platform: { alias: 'set password sample-fixture' } } }))] },
      { status: 'completed', output: [message(' '.repeat(140_000) + JSON.stringify(validPlan))] },
    ]) {
      providerResponse = bad;
      const invalid = await send('Đổi hostname SW-LAB');
      assert.equal(invalid.status, 502);
      assert.equal((await invalid.json() as { plan?: unknown }).plan, undefined);
    }

    providerResponse = { status: 'completed', output: [message(JSON.stringify(question))] };
    Object.assign(env, { ASSISTANT_COMPLEX_MODEL: 'deepseek-v4-pro' });
    assert.equal((await send('Thiết kế HA cho FG-201G')).status, 200);
    assert.equal(providerBody?.model, 'deepseek-v4-pro');
    assert.deepEqual(providerBody?.reasoning, { effort: 'high' });
    assert.equal((await send('Đổi hostname')).status, 200);
    assert.equal(providerBody?.model, 'deepseek-flash');

    await t.test('read a diagram through Access with a bounded image-only DeepSeek request', async () => {
      // A two-pixel JPEG generated for this request fixture.
      const jpeg = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/' +
        '2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/' +
        '8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/' +
        '8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==';
      const payload = Uint8Array.from(atob(jpeg), byte => byte.charCodeAt(0));
      const reading = { records: [{ kind: 'Device', values: ['SW-A', 'C9300-24T', '', '', ''] }],
        unclear: ['Chưa thấy số cổng đối diện.'] };
      const requestImage = (body = payload, origin = 'https://config.test', assertion = token, type = 'image/jpeg',
        bindings: Parameters<typeof assistantWorker.fetch>[1] = env) =>
        assistantWorker.fetch(new Request('https://config.test' + diagramUrl, {
          method: 'POST', headers: { origin, 'cf-access-jwt-assertion': assertion, 'content-type': type }, body,
        }), bindings);
      const before = providerCalls;
      assert.equal((await requestImage(payload, 'https://elsewhere.test')).status, 403);
      assert.equal((await requestImage(payload, 'https://config.test', '')).status, 401);
      assert.equal((await requestImage(payload, undefined, undefined, 'image/svg+xml')).status, 415);
      assert.equal((await requestImage(new Uint8Array(8))).status, 400);
      assert.equal((await requestImage(new Uint8Array(diagramImageBytes + 1))).status, 413);
      const limited = { ...env, ASSISTANT_LIMIT_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
      assert.equal((await requestImage(payload, undefined, undefined, undefined, limited)).status, 429);
      assert.equal(providerCalls, before);
      providerResponse = { status: 'completed', output: [message(JSON.stringify(reading))] };
      const response = await requestImage();
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      assert.deepEqual(await response.json(), { reading });
      assert.equal(providerCalls, before + 1);
      assert.equal(providerBody?.model, 'deepseek-flash');
      assert.equal(providerBody?.tool_choice, 'none');
      assert.equal(providerBody?.tools, undefined);
      assert.deepEqual(providerBody?.text, { format: { type: 'json_schema', name: 'network_diagram_reading', schema: diagramSchema } });
      assert.deepEqual(providerBody?.input, [{ role: 'user', content: [
        { type: 'input_text', text: 'Đọc các nhãn và dữ kiện đấu nối nhìn thấy trong ảnh.' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,' + jpeg, detail: 'high' },
      ] }]);
      for (const output of [
        [message(JSON.stringify({ ...reading, records: [{ kind: 'Device', values: ['SW-A\nset hostname HIDDEN', 'C9300-24T', '', '', ''] }] }))],
        [message(JSON.stringify({ ...reading, unclear: ['api-key: test-diagram-secret'] }))],
        [message(JSON.stringify(reading)), { type: 'function_call', name: 'lookup_device_catalog', call_id: 'unexpected' }],
      ]) {
        providerResponse = { status: 'completed', output };
        assert.equal((await requestImage()).status, 502);
      }
    });

    providerResponse = { error: { message: 'private upstream diagnostics' } };
    for (const [status, description] of [
      [401, /khóa API/], [402, /số dư/], [422, /tham số/], [429, /giới hạn/], [503, /DeepSeek/],
    ] as const) {
      providerStatus = status;
      const failure = await send('Đổi hostname');
      assert.equal(failure.status, status === 429 ? 429 : 502);
      const { error } = await failure.json() as { error: string };
      assert.match(error, description);
      assert.ok(error.includes(`DeepSeek HTTP ${status}`));
      assert.doesNotMatch(error, /private upstream diagnostics/);
    }
    providerStatus = 200;
    const before = providerCalls;
    assert.equal((await send('set password sample-fixture')).status, 400);
    assert.equal((await send('Đổi hostname', { currentDesign: { platform: { alias: 'set password sample-fixture' } } })).status, 400);
    assert.equal((await send('Đổi hostname', { catalogCandidates: [{ nested: { psk: 'example' } }] })).status, 400);
    assert.equal((await send('PSK: EXAMPLE')).status, 400);
    assert.equal(providerCalls, before);

    for (const [binding, status] of [
      [undefined, 503],
      [{ prepare: () => { throw new Error('D1 unavailable'); } }, 503],
      [{ prepare: () => ({ bind: () => ({ first: async () => null }) }) }, 429],
    ] as const) {
      Object.assign(env, { ASSISTANT_LIMIT_DB: binding });
      assert.equal((await send('Đổi hostname')).status, status);
      assert.equal(providerCalls, before);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chat packing respects worker UTF-8 budgets and retains the newest user turn intact', () => {
  const messages = Array.from({ length: 22 }, (_, i) => ({
    role: (i % 2 ? 'user' : 'assistant') as 'user' | 'assistant', content: `${i} ${'ệ'.repeat(3_200)}`,
  }));
  const context = { descriptions: 'ả'.repeat(9_000) };
  const encoded = encodeAssistantTurn(messages, context);
  const parsed = JSON.parse(encoded);
  assert.ok(Buffer.byteLength(encoded) <= assistantTurnLimits.bodyBytes);
  assert.ok(parsed.messages.length < 20);
  assert.equal(parsed.messages[0].role, 'user');
  assert.deepEqual(parsed.messages, messages.slice(-parsed.messages.length));
  assert.deepEqual(parsed.context, context);
  assert.throws(() => encodeAssistantTurn([{ role: 'user', content: 'x'.repeat(8_001) }], {}), /8.000/);
  assert.throws(() => encodeAssistantTurn([{ role: 'user', content: 'ệ'.repeat(8_000) }], { rows: 'ệ'.repeat(15_000) }), /dung lượng/);
});
