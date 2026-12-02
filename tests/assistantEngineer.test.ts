import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { containsConfigurationText } from '../src/assistantPlanValidation.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import type { WorkspaceDraft } from '../src/draft.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const workspace: WorkspaceDraft = { project: { device: { vendor: 'fortinet', model: 'FG-201G', version: '7.6.7', build: '3704', hostname: 'FW-LAB' },
  profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
const turn = (text: string, bound = false) => ({
  text, turns: [text], requestMessages: [{ role: 'user' as const, id: 't', content: text, createdAt: 0 }], workspace, batch: emptySwitchBatch(),
  target: 'device' as const, progress: { deviceIdentified: bound }, hold: 't', localOnly: false, offline: true,
});
const offline = async () => { throw Error('Unexpected provider call'); };

test('online turn distinguishes edge errors, Worker messages and failures before an HTTP response', async (t) => {
  const input = { ...turn('Tạo hai switch C1000-24T-4G-L, VLAN 20 cho SW-01 và SW-02.'), offline: false };
  const ray = 'abcd1234abcd1234-SIN';
  const mock = t.mock.method(globalThis, 'fetch');
  for (const type of ['application/json', 'application/problem+json']) {
    mock.mock.mockImplementation(async () => Response.json({ cloudflare_error: true, error_code: 1102,
      ray_id: 'abcd1234abcd1234', detail: 'private diagnostics' }, {
      status: 503, headers: { 'content-type': type, 'cf-ray': ray },
    }));
    await assert.rejects(runAssistantDesignTurn(input), (error: Error) =>
      error.message.includes('Cloudflare 1102') && error.message.includes('HTTP 503') &&
      error.message.includes(ray) && !error.message.includes('private diagnostics'));
  }
  mock.mock.mockImplementation(async () => new Response('<html>private diagnostics</html>', { status: 502 }));
  await assert.rejects(runAssistantDesignTurn(input), /HTTP 502/);
  mock.mock.mockImplementation(async () => Response.json({ error: 'Tạm thời chưa kiểm tra được giới hạn lượt dùng.' }, { status: 503 }));
  await assert.rejects(runAssistantDesignTurn(input), /chưa kiểm tra được giới hạn lượt dùng/);
  mock.mock.mockImplementation(async () => Promise.reject('private diagnostics'));
  await assert.rejects(runAssistantDesignTurn(input), /Không nhận được phản hồi HTTP/);
});

test('single-device engineer compiles a fully specified access and trunk request locally and preserves both on a later edit', async () => {
  const request = 'Cấu hình C1000-24T-4G-L 15.2(7)E14, hostname SW-A, VLAN 20 USERS, VLAN 30 VOICE, cổng 1-2 access VLAN 20, cổng 3 trunk native VLAN 20 tagged VLAN 30';
  const first = await runAssistantDesignTurn(turn(request), offline);
  assert.equal(first.progress.pendingFrom, undefined, first.message);
  const cli = evaluateWorkspace(first.workspace).result.previewBlocks.map(block => block.cli).join('\n');
  assert.match(cli, /name USERS/); assert.match(cli, /switchport access vlan 20/); assert.match(cli, /switchport trunk native vlan 20/);
  const edit = await runAssistantDesignTurn({ ...turn('Thêm VLAN 40 tên CAM'), workspace: first.workspace, progress: first.progress }, offline);
  assert.equal(edit.progress.pendingFrom, undefined, edit.message);
  const updated = evaluateWorkspace(edit.workspace).result.previewBlocks.map(block => block.cli).join('\n');
  assert.match(updated, /name CAM/); assert.match(updated, /switchport trunk native vlan 20/);
});

test('creating a second device on the same release does not inherit the first device network', async () => {
  const first = await runAssistantDesignTurn(turn('Cấu hình C1000-24T-4G-L 15.2(7)E14, hostname SW-OLD, VLAN 20 CAMERAS, cổng 1 access VLAN 20.'), offline);
  const newDevice = await runAssistantDesignTurn({ ...turn('Giờ tạo baseline C1000-24T-4G-L 15.2(7)E14 hostname SW-NEW.'),
    workspace: first.workspace, progress: first.progress }, offline);
  assert.equal(newDevice.progress.pendingFrom, undefined, newDevice.message);
  assert.equal(newDevice.workspace.project.device.hostname, 'SW-NEW');
  const files = evaluateWorkspace(newDevice.workspace).result;
  assert.ok(files.files.some(file => file.name.endsWith('.cli') && file.text.includes('SW-NEW')));
  assert.ok(!files.previewBlocks.some(block => /CAMERAS|switchport access vlan 20/.test(block.cli)));
  assert.ok(evaluateWorkspace(first.workspace).result.previewBlocks.some(block => /CAMERAS/.test(block.cli)));
  const renamed = await runAssistantDesignTurn({ ...turn('Đổi hostname SW-RENAMED.'), workspace: first.workspace, progress: first.progress }, offline);
  assert.equal(renamed.workspace.project.device.hostname, 'SW-RENAMED');
  assert.ok(evaluateWorkspace(renamed.workspace).result.previewBlocks.some(block => /CAMERAS/.test(block.cli)));
});

test('a fresh hosted job receives neither a different pending topology nor the previous device design', async () => {
  const earlier = 'Cấu hình vPC N9K-C93180YC-FX3 10.4(8)M hostname LEAF-OLD, peer LEAF-PEER.';
  const request = 'Tạo cấu hình N9K-C93180YC-FX3 10.4(8)M hostname LEAF-NEW, dùng DNS 192.0.2.53.';
  const active = await runAssistantDesignTurn(turn('Tạo baseline N9K-C93180YC-FX3 10.4(8)M hostname LEAF-CURRENT.'), offline);
  active.workspace.project.platform = { dns: '198.51.100.53' };
  const oldMessages = [{ id: 'vpc', role: 'user' as const, content: earlier, createdAt: 0 },
    { id: 'question', role: 'assistant' as const, content: 'Chọn cổng peer-link.', createdAt: 1 }];
  const input = { ...turn(request, true), offline: false, turns: [earlier, request],
    workspace: active.workspace, requestMessages: [...oldMessages, ...turn(request).requestMessages], hold: 'vpc' };
  const result = await runAssistantDesignTurn(input, async (messages, context) => {
    assert.deepEqual(messages.map(({ content }) => content), [request]);
    assert.equal(context.currentDesign, undefined);
    assert.equal(context.currentCatalogDevice, undefined);
    assert.doesNotMatch(JSON.stringify(context), /LEAF-OLD|LEAF-CURRENT|198\.51\.100\.53/);
    return { message: 'Đã tạo cấu hình DNS.', assumptions: [], clarifications: [], workspacePatch: { platform: { dns: '192.0.2.53' },
      device: { model: 'N9K-C93180YC-FX3' } } };
  });
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.workspace.project.device.hostname, 'LEAF-NEW');
  assert.equal(result.workspace.project.platform?.dns, '192.0.2.53');
  const missing = await runAssistantDesignTurn(input, async () => ({ message: '', assumptions: [], workspacePatch: {}, clarifications: ['Chọn DNS phụ.'] }));
  assert.equal(missing.progress.pendingFrom, 't');
  assert.equal(missing.workspace, active.workspace);
});

test('an explicit request for a supported subset reuses the pending device without reintroducing discarded features', async () => {
  const original = 'Tạo cấu hình C1000-24T-4G-L 15.2(7)E14 hostname SW-SUBSET, VLAN 20 USERS và DHCP snooping.';
  const held = await runAssistantDesignTurn(turn(original), offline);
  assert.match(held.message, /DHCP snooping/);
  const text = 'Chỉ VLAN 20 tên USERS, cổng 1 access VLAN 20.';
  const followup = turn(text);
  const result = await runAssistantDesignTurn({ ...followup, turns: [original, text], hold: 'root',
    requestMessages: [{ ...turn(original).requestMessages[0], id: 'root' }, ...followup.requestMessages] }, offline);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.equal(result.workspace.project.device.hostname, 'SW-SUBSET');
  const cli = evaluateWorkspace(result.workspace).result.previewBlocks.map(block => block.cli).join('\n');
  assert.match(cli, /switchport access vlan 20/);
  assert.doesNotMatch(cli, /snooping/i);
});

test('a new switch batch can start while a different topology is waiting for clarification', async () => {
  const pending = 'Cấu hình HA FG-201G 7.6.7 hostname FGT-WAIT.';
  const order = 'Tạo hai switch C1000-24T-4G-L 15.2(7)E14 cho ACC-01 và ACC-02, dùng VLAN 20.';
  const input = turn(order);
  const result = await runAssistantDesignTurn({ ...input, offline: false, turns: [pending, order], hold: 'pending',
    requestMessages: [{ ...turn(pending).requestMessages[0], id: 'pending' }, ...input.requestMessages] }, async (messages, context) => {
    assert.deepEqual(messages.map(({ content }) => content), [order]);
    assert.equal(context.target, 'switch-batch');
    return { message: '', assumptions: [], workspacePatch: {}, clarifications: ['Nhập IP/CIDR quản trị của hai switch.'] };
  });
  assert.equal(result.progress.pendingFrom, 't');
  assert.match(result.message, /IP\/CIDR/);
});

test('LACP requires explicit members, mode and VLAN membership, and hands unsupported text back intact', async () => {
  const text = 'C1000-24T-4G-L 15.2(7)E14, hostname SW-LAB, VLAN 20 USERS, LACP 1 active cổng 1-2 access VLAN 20';
  const result = await runAssistantDesignTurn(turn(text), offline);
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.match(evaluateWorkspace(result.workspace).result.previewBlocks.map(block => block.cli).join('\n'), /channel-group 1 mode active/);
  for (const suffix of [', tắt tất cả uplink', ', cấp thêm địa chỉ bên ngoài', ', cấu hình OSPF']) {
    const incomplete = await runAssistantDesignTurn(turn(text + suffix), offline);
    assert.equal(incomplete.progress.pendingFrom, 't');
    assert.equal(incomplete.workspace, workspace);
  }
});

test('capability discovery reports model-specific fields and sources without creating a design', async () => {
  const result = await runAssistantDesignTurn(turn('C1000-24T-4G-L 15.2(7)E14 hỗ trợ những gì?'), offline);
  assert.match(result.message, /C1000-24T-4G-L/); assert.match(result.message, /VLAN/); assert.match(result.message, /https:\/\//);
  assert.equal(result.workspace, workspace); assert.equal(result.progress.deviceIdentified, false);
  assert.deepEqual(result.steps, ['identify_device', 'get_capabilities']);
});

test('catalog spelling and supplied netmask are repaired in one bounded validation cycle; unknown ports are never guessed', async () => {
  const text = 'Gán dữ liệu cho PORT19 với 10.1.1.1 mask 255.255.255.0';
  const input = { ...turn(text, true), offline: false };
  const planner = (port: string) => async () => ({ message: 'Đã soạn thiết kế', clarifications: [], assumptions: [],
    workspacePatch: { physical: [{ port, cidr: '10.1.1.1 255.255.255.0', alias: '' }] } });
  const result = await runAssistantDesignTurn(input, planner('PORT19'));
  assert.equal(result.progress.pendingFrom, undefined, result.message);
  assert.deepEqual(result.workspace.project.physical, [{ port: 'port19', cidr: '10.1.1.1/24', alias: '' }]);
  assert.equal(result.steps.filter(step => step === 'normalize_representation').length, 1);
  const blocked = await runAssistantDesignTurn(input, planner('PORT999'));
  assert.equal(blocked.workspace, workspace); assert.equal(blocked.progress.pendingFrom, 't');
});

test('complex requests never transmit local attachments, stored local chat messages or credentials', async () => {
  const input = { ...turn('Phân tích thiết kế trong cuộc trò chuyện', true), offline: false };
  const old = { role: 'user' as const, content: 'Dữ liệu nguồn chỉ lưu tại máy', id: 'local', createdAt: 0, localOnly: true as const };
  let proposed = false;
  await runAssistantDesignTurn({ ...input, requestMessages: [old, ...input.requestMessages], turns: [old.content, input.text] }, async (messages, context) => {
    proposed = true;
    assert.equal(messages.length, 1); assert.ok(!JSON.stringify(context).includes(old.content));
    return { workspacePatch: {}, message: '', assumptions: [], clarifications: ['Bạn cho biết yêu cầu cần thực hiện.'] };
  });
  assert.ok(proposed);
  for (const text of ['PSK=not-a-real-key', 'pre-shared-key EXAMPLE', 'mật khẩu: EXAMPLE', 'client_secret EXAMPLE']) {
    const blocked = await runAssistantDesignTurn({ ...turn(text), offline: false }, offline);
    assert.match(blocked.message, /nhạy cảm/);
  }
  assert.equal(containsConfigurationText({ unrelated: [{ api_key: 'EXAMPLE' }] }), true);
});

test('provider output cannot invent a valid but unrequested switch port, silently drop a tagged VLAN or claim an empty change', async () => {
  const text = 'C1000-24T-4G-L 15.2(7)E14 hostname SW-A. Theo yêu cầu nghiệp vụ, dùng VLAN 20 USERS, cổng 1 access VLAN 20.';
  const input = { ...turn(text), offline: false };
  const rows = [
    { type: 'vlan', id: '20', name: 'USERS', portsA: '', portsB: '', lacp: '' },
    { type: 'port', id: '', name: '', portsA: '2', portsB: '', lacp: '',
      membership: { mode: 'access', vlanId: '20', taggedIds: [], tagNative: false } },
  ];
  const plan = { message: 'Đã biên dịch xong CLI.', assumptions: [], clarifications: [], workspacePatch: { device: { model: 'C1000-24T-4G-L', hostname: 'SW-A' }, values: { 'switch-rows': rows } } };
  const result = await runAssistantDesignTurn(input, async () => plan);
  assert.equal(result.workspace, workspace);
  assert.match(result.message, /dải cổng/);
  const empty = await runAssistantDesignTurn(input, async () => ({ ...plan, workspacePatch: {} }));
  assert.equal(empty.progress.pendingFrom, 't');
  assert.doesNotMatch(empty.message, /biên dịch xong/);
});

test('a design imported locally can still receive a provider interpretation without disclosing prior drafts', async () => {
  const text = 'Đề nghị điều chỉnh thời gian chờ quản trị giúp tôi';
  const input = { ...turn(text, true), offline: false, progress: { deviceIdentified: true, localDesign: true } };
  await runAssistantDesignTurn(input, async (_messages, context) => {
    assert.equal(context.currentDesign, undefined);
    assert.equal(context.currentCatalogDevice, undefined);
    assert.ok(context.contextOmissions.includes('currentDesign'));
    return { message: '', workspacePatch: {}, clarifications: ['Bao nhiêu phút?'], assumptions: [] };
  });
});

test('compiled VLAN coverage and per-VLAN parent evidence distinguish port roles from incidental numbers', async () => {
  const request = 'VLAN 19 tên USERS trên port7, địa chỉ 192.0.2.1/24. Cổng port19 cũng dành cho lớp mạng khác.';
  const input = { ...turn(request, true), offline: false };
  const reply = { message: 'Đã dựng thiết kế.', assumptions: [], clarifications: [] };
  const missing = await runAssistantDesignTurn(input, async () => ({ ...reply, workspacePatch: { physical: [{ port: 'port19', alias: '19', cidr: '' }] } }));
  assert.match(missing.message, /chưa ánh xạ VLAN 19/); assert.equal(missing.workspace, workspace);
  const wrongParent = await runAssistantDesignTurn(input, async () => ({ ...reply,
    workspacePatch: { vlans: [{ name: 'USERS', parent: 'port19', vlanId: '19', alias: '', cidr: '192.0.2.1/24' }] } }));
  assert.match(wrongParent.message, /Cổng cha/); assert.equal(wrongParent.workspace, workspace);
  for (const term of ['thêm tuyến', 'mở cổng TCP', 'cho phép truy cập', 'static routing', 'security policy', 'NAT']) {
    const request = 'Thêm VLAN 20 rồi ' + term + ' cho ứng dụng';
    const blocked = await runAssistantDesignTurn({ ...turn(request, true), offline: false }, offline);
    assert.match(blocked.message, /chưa thể biên dịch/); assert.equal(blocked.workspace, workspace);
  }
});
