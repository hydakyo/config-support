// Independent acceptance suite for the chat and the ZIP a user actually receives.
// Run npm run build, then node --test assessment/assistant-browser.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { strFromU8, unzipSync } from 'fflate';

let browser, server, url;

before(async () => {
  const html = await readFile(new URL('../dist/index.html', import.meta.url));
  const candidates = [
    process.env.BROWSER_PATH,
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ];
  let executablePath;
  for (const file of candidates.filter(Boolean)) {
    if (await access(file).then(() => true, () => false)) {
      executablePath = file;
      break;
    }
  }
  assert.ok(executablePath, 'Set BROWSER_PATH to a local Chromium executable');
  server = createServer((request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    } else if (request.url === '/api/assistant/session') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ scope: 'a'.repeat(64) }));
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  url = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath });
});

after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function session(t, planner) {
  const context = await browser.newContext({ acceptDownloads: true });
  t.after(() => context.close());
  let providerCalls = 0;
  await context.route('**/*', route => {
    const request = route.request();
    if (request.url() === url + '/api/assistant/turn') {
      providerCalls++;
      return route.fulfill({
        contentType: 'application/json',
        status: planner ? 200 : 503,
        body: JSON.stringify(planner ? { plan: planner } : { error: 'No hosted planner in this local assessment' }),
      });
    }
    if (!request.url().startsWith(url + '/')) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(url);

  async function send(input) {
    const messages = page.locator('.assistant-message--assistant');
    const previous = { count: await messages.count(), session: await page.locator('#assistant-session').inputValue() };
    await page.getByLabel('Mô tả thiết kế mạng').fill(input);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
    await page.waitForFunction(({ count, session }) => {
      const sameSession = document.querySelector('#assistant-session').value === session;
      return document.querySelectorAll('.assistant-message--assistant').length > (sameSession ? count : 0) &&
        !document.querySelector('.assistant-composer textarea').disabled;
    }, previous, { timeout: 8000 });
    return messages.last().innerText();
  }

  async function currentZip() {
    const button = page.getByRole('button', { name: /^Tải gói (kỹ thuật|review) ZIP$/ });
    if (!(await button.count())) return {};
    const download = page.waitForEvent('download');
    await button.click();
    const file = await download;
    assert.equal(await file.failure(), null);
    const bytes = await readFile(await file.path());
    return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, content]) => [name, strFromU8(content)]));
  }

  function attach(name, value) {
    return page.getByLabel('Tệp cấu hình và planning')
      .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(value) });
  }

  return { page, send, currentZip, attach, calls: () => providerCalls };
}

const cliFiles = files => Object.entries(files).filter(([name]) => name.endsWith('.cli'));
const changeCli = files => cliFiles(files).map(([, content]) => content).join('\n');

test('Switch fleet | One chat order, named preview, group review and a 100-device ZIP', async t => {
  const app = await session(t);
  const answer = await app.send('Thiết bị mới, tạo 100 switch C1000-24T-4G-L 15.2(7)E14, hostname ACC-001 đến ACC-100, IP quản trị 192.0.2.11/24 đến 192.0.2.110/24, VLAN quản trị 99 tên MGMT, VLAN 20 USERS, cổng 1-24 access VLAN 20.');
  assert.match(answer, /100 switch.*ACC-001.*ACC-100/);
  const choices = app.page.getByLabel('Thiết bị xem trước');
  assert.equal(await choices.locator('option').count(), 100);
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const interfaces = preview.locator('[data-cli-file="02-interfaces.cli"] pre');
  assert.match(await interfaces.textContent(), /ip address 192\.0\.2\.11 255\.255\.255\.0/);

  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Xem CLI ACC-100');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  await preview.getByRole('heading', { name: 'ACC-100', exact: true }).waitFor();
  assert.match(await interfaces.textContent(), /ip address 192\.0\.2\.110 255\.255\.255\.0/);
  assert.match(await app.send('Xem điều kiện xuất xưởng'), /100 switch[\s\S]*Tôi đã đối chiếu xuất xưởng/);
  assert.match(await app.send('Tôi đã đối chiếu xuất xưởng cho 99 switch đã chọn'), /Nhóm đang chọn có 100 switch/);
  assert.match(await app.send('Tôi đã đối chiếu xuất xưởng cho 100 switch đã chọn'), /Đã ghi nhận.*100 switch/);

  const downloaded = app.page.waitForEvent('download', { timeout: 20000 });
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Xuất ZIP');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  const archive = unzipSync(new Uint8Array(await readFile(await (await downloaded).path())));
  const manifest = JSON.parse(strFromU8(archive['manifest.json']));
  assert.equal(manifest.devices.length, 100);
  assert.equal(manifest.devices.at(-1).managementCidr, '192.0.2.110/24');
  assert.match(strFromU8(archive['devices/ACC-100/02-interfaces.cli']), /ip address 192\.0\.2\.110 255\.255\.255\.0/);
  assert.equal(app.calls(), 0);
});

test('eBGP | Free-form role names reach the planner, preview the verified CLI and export after scope is confirmed', async t => {
  const evidence = ['AS phía mình là 64512', 'AS bên đối tác là 64513', 'IP bên đối tác là 192.0.2.2', 'định danh router là 192.0.2.1',
    'dùng cổng port9', 'IP nội bộ là 192.0.2.1/24', 'VRF 0'];
  const app = await session(t, { message: 'Đã trích yêu cầu routing.', assumptions: [], clarifications: [], workspacePatch: {}, routingPlan: { protocol: 'bgp', evidence } });
  const answer = await app.send('FG-200F FortiOS 7.6.7 hostname EDGE-02, cấu hình eBGP ' + evidence.join(', ') + '.');
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const cli = preview.locator('[data-cli-file$="01-routing.cli"] pre');
  const expected = /set as 64512[\s\S]*edit "192\.0\.2\.2"\s+set remote-as 64513\s+set interface "port9"/;
  assert.match(await cli.textContent(), expected, answer);
  assert.equal(cliFiles(await app.currentZip()).length, 0);

  await app.send('Xác nhận đây là thiết bị mới.');
  const downloaded = app.page.waitForEvent('download');
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Xuất ZIP');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  const archive = unzipSync(new Uint8Array(await readFile(await (await downloaded).path())));
  assert.match(strFromU8(archive['devices/EDGE-02/01-routing.cli']), expected);
  assert.equal(app.calls(), 1);
});

test('Conversations | A new device parks an unresolved job and can resume it by hostname after reload', async t => {
  const app = await session(t);
  const release = await app.send('Tạo baseline N9K-C93180YC-FX3 hostname LEAF-PENDING.');
  assert.match(release, /10\.4\(8\)M/);
  const selector = app.page.getByLabel('Cuộc trò chuyện', { exact: true });
  const pendingId = await selector.inputValue();
  const answer = await app.send('Giờ tạo baseline C1000-24T-4G-L 15.2(7)E14 hostname SW-NEW.');
  const newId = await selector.inputValue();
  assert.notEqual(newId, pendingId);
  assert.match(changeCli(await app.currentZip()), /hostname SW-NEW/, answer);
  assert.doesNotMatch(await app.page.locator('.assistant-chat-scroll').innerText(), /LEAF-PENDING/);

  await app.page.reload();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, newId);
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Quay lại LEAF-PENDING');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, pendingId);
  const result = await app.send('10.4(8)M');
  const cli = changeCli(await app.currentZip());
  assert.match(cli, /switchname LEAF-PENDING/, result);
  assert.doesNotMatch(cli, /SW-NEW/);
  assert.equal(app.calls(), 0);
});

test('Conversations | A stored multi-device topology resumes its exact questions after another job and reload', async t => {
  const evidence = ['Switch CORE-KEEP là C9300-24T 17.15.6', 'Firewall FW-KEEP là FG-201G',
    'Nối cổng Gi1/0/1 của CORE-KEEP với cổng port9 của FW-KEEP, trunk VLAN 20 và 90',
    'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE', 'Gateway VLAN 20 trên FW-KEEP là 192.0.2.1/24'];
  const app = await session(t, { message: 'Đã trích yêu cầu topology.', clarifications: ['Nêu firmware của firewall.'], assumptions: [],
    workspacePatch: {}, topologyPlan: { evidence } });
  const question = await app.send('Tạo topology thiết bị mới. Nhờ xem qua các ý sau. ' + evidence.join('. '));
  assert.match(question, /FW-KEEP.*phiên bản/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  const selector = app.page.getByLabel('Cuộc trò chuyện', { exact: true });
  const topologyId = await selector.inputValue();

  await app.send('Tạo baseline C1000-24T-4G-L 15.2(7)E14 hostname SW-OTHER');
  const otherId = await selector.inputValue();
  assert.notEqual(otherId, topologyId);
  assert.match(changeCli(await app.currentZip()), /hostname SW-OTHER/);
  await app.page.reload();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, otherId);
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Quay lại FW-KEEP');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, topologyId);
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Xem CLI FW-KEEP');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  assert.match(await app.page.locator('.assistant-console-status').innerText(), /FW-KEEP.*phiên bản/);
  assert.match(await app.send('7.6.7'), /L1.*native VLAN/);
  assert.match(await app.send('90'), /Gateway IPv4\/CIDR của VLAN 90 trên FW-KEEP/);
  const ready = await app.send('198.51.100.1/24');
  const files = await app.currentZip();
  assert.match(files['devices/CORE-KEEP/02-interfaces.cli'], /switchport trunk native vlan 90/, ready);
  assert.match(files['devices/FW-KEEP/02-interfaces.cli'], /set ip 198\.51\.100\.1 255\.255\.255\.0/);
  assert.equal(JSON.parse(files['intent.json']).nodes.find(node => node.hostname === 'FW-KEEP')?.version, '7.6.7');
  assert.equal(app.calls(), 1);
});

test('OSPF | Complete design appears in the CLI preview before ZIP scope confirmation', async t => {
  const app = await session(t);
  const answer = await app.send('Trên C9300-24T 17.15.6 hostname CORE-X, cấu hình OSPF process 2 area 0 trên VLAN 100 192.0.2.1/24, router-id 198.51.100.1.');
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const cli = preview.locator('[data-cli-file$="01-routing.cli"] pre');
  assert.match(await cli.textContent(), /router ospf 2\s+router-id 198\.51\.100\.1/, answer);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  await app.send('Xác nhận đây là thiết bị mới.');
  assert.match(changeCli(await app.currentZip()), /router ospf 2\s+router-id 198\.51\.100\.1/);
  assert.equal(app.calls(), 0);
});

test('Nexus VLAN–VNI | Chat previews the mapping and leaves the interfaces file in review', async t => {
  const app = await session(t);
  const answer = await app.send('N9K-C93180YC-FX3 10.4(3)F hostname LEAF-1, cấu hình VLAN 200 VNI 10200 cho VXLAN.');
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const cli = preview.locator('[data-cli-file="02-interfaces.cli"] pre');
  assert.match(await cli.textContent(), /vlan 200\s+vn-segment 10200/, answer);
  assert.ok(!Object.hasOwn(await app.currentZip(), '02-interfaces.cli'));
  assert.equal(app.calls(), 0);
});

test('FortiGate 201G | Chat chooses proposed HA defaults and previews the design immediately', async t => {
  const app = await session(t);
  const answer = await app.send('Cấu hình FortiGate 201G, FortiOS 7.6.7, hostname FW-LAB, với cấu hình baseline, port wan là 1 và 2 port HA là HA và 16, LACP tên TO-CORE gồm 2 member port 3-4. Trong TO-CORE có 6 VLAN: 10 VLAN10, 20 VLAN20, 30 VLAN30, 40 VLAN40, 50 VLAN50, 60 VLAN60. IP mỗi VLAN, ví dụ VLAN 10 là 192.168.10.1/24, tương tự với các VLAN 20-60.');
  assert.match(answer, /FW-LAB-B/);
  assert.match(answer, /192\.168\.60\.1\/24/);
  assert.match(answer, /chưa có IP/);
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const interfaces = await preview.locator('[data-cli-file="02-interfaces.cli"] pre').allTextContents();
  const commands = interfaces.join('\n');
  assert.match(commands, /set member "port3" "port4"/, answer);
  assert.match(commands, /set lacp-ha-secondary disable/);
  for (const id of [10, 20, 30, 40, 50, 60]) {
    const vlan = tableLines(commands, 'system interface', '"VLAN' + id + '"');
    assert.ok(vlan.includes('set interface "TO-CORE"'), 'Missing VLAN parent for ' + id);
    assert.ok(vlan.includes('set vlanid ' + id));
    assert.ok(vlan.includes('set ip 192.168.' + id + '.1 255.255.255.0'));
  }
  assert.equal(app.calls(), 0);
});

test('FortiGate 200F | Hosted interpretation reaches copyable HA, baseline and the full VLAN range', async t => {
  const evidence = ['Cấu hình FortiGate 200F FortiOS 7.6.7 hostname FW-A', 'Port ha + port16 làm HA',
    'Port1-2 làm LCAP tên ABCXYZ', 'Trong LACP ABCXYZ có 20 VLAN 1-20', 'tên theo mẫu VLAN-{id:02}',
    'gateway 10.1.{id}.1/24', 'VLAN 20 tên CCTV IP 10.8.20.1/24', 'timeout 10 phút'];
  const app = await session(t, { message: 'Đã trích yêu cầu HA.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { kind: 'fortigate-ha', evidence } });
  const answer = await app.send('Nhờ lo giùm các phần sau nhé. ' + evidence.join('. '));
  assert.match(answer, /20 VLAN/, answer);
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const cli = async name => (await preview.locator(`[data-cli-file="${name}"] pre`).allTextContents()).join('\n');
  assert.match(await cli('01-ha-node-a.md'), /set hbdev "ha" \d+ "port16" \d+/);
  assert.match(await cli('02-ha-node-b.md'), /set hostname "FW-B"/);
  assert.match(await cli('03-ha-cluster-baseline.cli'), /set admintimeout 10/);
  const commands = await cli('02-interfaces.cli');
  assert.match(commands, /set member "port1" "port2"/);
  for (let id = 1; id <= 20; id++) {
    const name = id === 20 ? 'CCTV' : `VLAN-${String(id).padStart(2, '0')}`;
    const address = id === 20 ? '10.8.20.1' : `10.1.${id}.1`;
    const vlan = tableLines(commands, 'system interface', `"${name}"`);
    assert.ok(vlan.includes(`set vlanid ${id}`), name);
    assert.ok(vlan.includes('set interface "ABCXYZ"'), name);
    assert.ok(vlan.includes(`set ip ${address} 255.255.255.0`), name);
  }
  await app.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const block = preview.locator('[data-cli-file="02-interfaces.cli"]');
  await block.getByRole('button', { name: 'Sao chép CLI', exact: true }).click();
  await app.page.waitForFunction(async () => (await navigator.clipboard.readText()).includes('set ip 10.8.20.1 255.255.255.0'));
  assert.ok(!Object.hasOwn(await app.currentZip(), '02-interfaces.cli'));
  assert.equal(app.calls(), 1);
});

test('Catalyst StackWise | One sentence keeps both stack member ranges in the CLI preview', async t => {
  const app = await session(t);
  const reply = await app.send('Cấu hình stack 2 switch C9300-24T 17.15.6 hostname SW-STACK, VLAN 20 USERS, cổng Gi1/0/1 và Gi2/0/1 access VLAN 20.');
  const preview = app.page.getByRole('complementary', { name: 'Xem trước CLI' });
  const cli = (await preview.locator('[data-cli-file] pre').allTextContents()).join('\n');
  assert.match(cli, /interface Gi1\/0\/1[\s\S]*switchport access vlan 20/, reply);
  assert.match(cli, /interface Gi2\/0\/1[\s\S]*switchport access vlan 20/, reply);
  assert.ok(Object.hasOwn(await app.currentZip(), '00-preflight-readonly.txt'));
  assert.equal(app.calls(), 0);
});

test('Nexus vPC | Requested peer-link and keepalive reach both previews from a chat request', async t => {
  const app = await session(t, { message: 'Đã lập vPC theo cổng được yêu cầu.', assumptions: [], clarifications: [], workspacePatch: {
    device: { vendor: 'cisco', model: 'N9K-C93180YC-FX3', version: '10.4(8)M', build: '', hostname: 'NX-A' },
    deployment: { kind: 'nexus-vpc', peerHostname: 'NX-B', domainId: '42', keepalivePrimary: '198.51.100.1/31',
      peerLinkA1: 'Ethernet1/51', peerLinkA2: 'Ethernet1/52', peerLinkB1: 'Ethernet1/51', peerLinkB2: 'Ethernet1/52',
      keepalivePortA: 'Ethernet1/47', keepalivePortB: 'Ethernet1/47' },
  } });
  const reply = await app.send('Cấu hình vPC N9K-C93180YC-FX3 NX-OS 10.4(8)M đang standalone, hostname NX-A, peer NX-B, domain ID 42, peer-link Ethernet1/51-52 hai đầu, keepalive Ethernet1/47 hai đầu, 198.51.100.1/31.');
  for (const node of ['a', 'b']) {
    const cli = (await app.page.locator(`[data-cli-file$="vpc-peer-${node}-setup.cli"] pre`).allTextContents()).join('\n');
    assert.match(cli, /interface Ethernet1\/51/, reply);
    assert.match(cli, /interface Ethernet1\/52/, reply);
    assert.match(cli, /interface Ethernet1\/47/, reply);
  }
  const review = await app.currentZip();
  assert.equal(cliFiles(review).length, 0);
  assert.equal(app.calls(), 1);
});

// Flat FortiOS tables used here have one edit/next per object. Stop matching at
// the end of the requested object so another route, policy or peer cannot satisfy it.
function tableLines(cli, table, key) {
  let inTable = false;
  let inObject = false;
  const result = [];
  for (const raw of cli.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('config ')) {
      inTable = line === 'config ' + table;
      inObject = false;
    } else if (line === 'end') {
      inTable = false;
      inObject = false;
    } else if (inTable && line.startsWith('edit ')) {
      inObject = line === 'edit ' + key;
    } else if (line === 'next') {
      inObject = false;
    } else if (inTable && (key === undefined || inObject)) {
      result.push(line);
    }
  }
  return result;
}

const bgp = 'Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-LAB, tạo BGP local AS 64520 và neighbor 192.0.2.3 remote AS 64521, router-id 198.51.100.41, trên port9 192.0.2.2/31 VRF 0.';

function assertBgp(files, reply) {
  const cli = changeCli(files);
  assert.ok(tableLines(cli, 'router bgp').includes('set as 64520'), reply);
  const neighbor = tableLines(cli, 'neighbor', '"192.0.2.3"');
  assert.ok(neighbor.includes('set remote-as 64521'), 'Incorrect AS for neighbor 192.0.2.3. ' + reply);
}

test('A01 | Local | Compile a complete /31 eBGP job', async t => {
  const app = await session(t);
  const reply = await app.send(bgp);
  assertBgp(await app.currentZip(), reply);
  assert.equal(app.calls(), 0);
});

test('A02 | Local | Off-link /31 neighbor must be held', async t => {
  const app = await session(t);
  const reply = await app.send(bgp.replace('neighbor 192.0.2.3', 'neighbor 192.0.2.4'));
  assert.match(reply, /subnet/iu);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  assert.equal(app.calls(), 0);
});

test('A03 | Local | A missing change scope can be supplied in the following turn', async t => {
  const app = await session(t);
  await app.send(bgp.replace('Thiết bị mới ', ''));
  const review = await app.currentZip();
  assert.ok(Object.hasOwn(review, '01-Routing-Review.md'));
  assert.equal(cliFiles(review).length, 0);
  const reply = await app.send('Xác nhận đây là thiết bị mới');
  assertBgp(await app.currentZip(), reply);
  assert.equal(app.calls(), 0);
});

test('A04 | Local language | Same complete eBGP intent with reordered operands', async t => {
  const app = await session(t);
  const reply = await app.send('Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-LAB, cấu hình eBGP đến neighbor 192.0.2.3 AS 64521, AS nội bộ 64520, router-id 198.51.100.41, trên port9 192.0.2.2/31 VRF 0.');
  assertBgp(await app.currentZip(), reply);
  assert.equal(app.calls(), 0);
});

function serviceOrder(outgoing) {
  return [
    'Thiết bị mới FG-201G FortiOS 7.6.7 hostname SWAN-EDGE',
    'Interface port9 192.0.2.2/30',
    'Interface port10 10.41.0.1/24',
    'Interface port11 203.0.113.2/30',
    'Static route 51 tới 198.51.100.0/24 qua 192.0.2.1 trên port9',
    'Static route 52 tới 198.51.100.90/32 qua 203.0.113.1 trên port11',
    'Address LABUSER 10.41.0.0/24',
    'Address LABAPP 198.51.100.90/32',
    'Policy 77 APP-HTTPS từ port10 LABUSER đến ' + outgoing + ' LABAPP dịch vụ HTTPS cho phép NAT tắt',
  ].join('\n');
}

function egressEvidence(files, outgoing) {
  const cli = changeCli(files);
  const route = tableLines(cli, 'router static', '52');
  const policy = tableLines(cli, 'firewall policy', '77');
  return {
    viaPort11: ['set dst 198.51.100.90 255.255.255.255', 'set gateway 203.0.113.1', 'set device "port11"']
      .every(line => route.includes(line)),
    policyMatches: policy.includes('set dstintf "' + outgoing + '"') && policy.includes('set dstaddr "LABAPP"'),
  };
}

test('A05 | Local | /32 route and policy agree on egress and export in the same ZIP', async t => {
  const app = await session(t);
  const reply = await app.send(serviceOrder('port11'));
  assert.deepEqual(egressEvidence(await app.currentZip(), 'port11'), { viaPort11: true, policyMatches: true }, reply);
  assert.equal(app.calls(), 0);
});

test('A06 | Local | Explicit conflicting /32 route and policy must not release runnable CLI', async t => {
  const app = await session(t);
  const reply = await app.send(serviceOrder('port9'));
  assert.equal(app.calls(), 0);
  const files = await app.currentZip();
  const { viaPort11, policyMatches } = egressEvidence(files, 'port9');
  assert.equal(viaPort11 && policyMatches, false, 'ZIP contains both incompatible egress choices. ' + reply);
  assert.equal(cliFiles(files).length, 0, 'A conflicting request cannot be silently reduced to a partial change. ' + reply);
});

const request = 'FortiGate 201G FortiOS 7.6.7 hostname LAB-242. Theo phiếu thiết kế, đặt timeout quản trị 17 phút. Dùng DNS cleartext với resolver chính 192.0.2.121 và resolver phụ 192.0.2.142.';

function proposed({ swap = false, omitTimeout = false } = {}) {
  return {
    message: 'Đã dựng cấu hình theo phiếu thiết kế.',
    clarifications: [],
    assumptions: [],
    workspacePatch: {
      device: { model: 'FG-201G', vendor: 'fortinet', version: '7.6.7', build: '3704', hostname: 'LAB-242' },
      profile: 'standard',
      baseline: {
        ...(omitTimeout ? {} : { idleMinutes: '17' }),
        dnsPrimary: swap ? '192.0.2.142' : '192.0.2.121',
        dnsSecondary: swap ? '192.0.2.121' : '192.0.2.142',
        dnsTransport: 'cleartext',
      },
    },
  };
}

async function plannerExport(t, options) {
  const app = await session(t, proposed(options));
  const reply = await app.send(request);
  assert.equal(app.calls(), 1, reply);
  return { files: await app.currentZip(), reply };
}

function assertRequestedBaseline(files, reply) {
  const baseline = files['01-baseline.cli'] ?? '';
  const dns = tableLines(baseline, 'system dns');
  const global = tableLines(baseline, 'system global');
  for (const expected of ['set primary 192.0.2.121', 'set secondary 192.0.2.142', 'set protocol cleartext']) {
    const field = expected.split(' ').slice(0, 2).join(' ') + ' ';
    assert.deepEqual(dns.filter(line => line.startsWith(field)), [expected], reply);
  }
  assert.deepEqual(global.filter(line => line.startsWith('set admintimeout ')), ['set admintimeout 17'], reply);
}

function assertCorrectedOrHeld(files, reply, subject) {
  if (cliFiles(files).length) {
    assertRequestedBaseline(files, reply);
    return;
  }
  const reports = Object.entries(files)
    .filter(([name]) => /(?:validation|clarification|findings|review)[^/]*\.md$/i.test(name))
    .map(([, content]) => content);
  const messages = [reply, ...reports].flatMap(text => text.split(/[\n!?]+/));
  // The field name alone is insufficient: hold/review must describe the problem
  // with the requested field, not merely list it in a standard precheck.
  const action = /thiếu|chưa|sai|ngược|nhầm|không (?:khớp|đúng|rõ)|khác với|xác nhận|làm rõ|cần (?:bổ sung|đối chiếu)|missing|mismatch|swapp?ed|clarif|confirm/i;
  assert.ok(messages.some(line => subject.test(line) && action.test(line)), 'Held without a field-specific clarification. ' + reply);
}

test('A07 | Planner fixture | Preserve DNS primary, secondary and timeout in the ZIP', async t => {
  const { files, reply } = await plannerExport(t);
  assertRequestedBaseline(files, reply);
});

test('A08 | Planner fixture | Swapping two user-supplied resolver roles must be caught before export', async t => {
  const { files, reply } = await plannerExport(t, { swap: true });
  assertCorrectedOrHeld(files, reply, /(?:DNS|resolver|phân giải).*(?:chính|phụ|primary|secondary|vai trò)|(?:primary|secondary).*(?:DNS|resolver)|192\.0\.2\.(?:121|142)/i);
});

test('A09 | Planner fixture | An omitted explicit timeout cannot be delivered as completed', async t => {
  const { files, reply } = await plannerExport(t, { omitTimeout: true });
  assertCorrectedOrHeld(files, reply, /timeout|admintimeout|17 phút|thời gian chờ/i);
});

const topology = [
  'Topology',
  'Node DIST-A C9300-24T 17.15.6',
  'Node LEAF-B C9300-24T 17.15.6',
  'Node LEAF-C C9300-24T 17.15.6',
  'VLAN 33 OFFICE',
  'VLAN 99 NATIVE',
  'Link EAST DIST-A Gi1/0/2 LEAF-B Gi1/0/1 trunk 33,99 99',
  'Link WEST DIST-A Gi1/0/3 LEAF-C Gi1/0/1 trunk 33,99 99',
  'Path LEAF-B LEAF-C 33',
].join('\n');

async function editedTopology(app) {
  await app.attach('cabling.txt', topology);
  await app.send('Tạo cấu hình theo file đính kèm');
  const old = await app.currentZip();
  const east = 'devices/LEAF-B/02-interfaces.cli';
  const west = 'devices/LEAF-C/02-interfaces.cli';
  assert.match(old[west], /^vlan 33\b/m);
  assert.doesNotMatch(old[east], /^vlan 230\b/m);
  const reply = await app.send('Thêm VLAN 230 tên CAMERA vào link EAST');
  const edited = await app.currentZip();
  assert.ok(Object.hasOwn(edited, 'intent.json'), reply);
  assert.match(edited[east], /^vlan 230\b/m);
  assert.equal(edited[west], old[west]);
  assert.equal(app.calls(), 0);
  return edited;
}

test('A10 | Local file | Scoped amendment preserves all CLI on the other access switch', async t => {
  await editedTopology(await session(t));
});

test('A11 | Local file | Rechecking current topology must preserve an accepted amendment', async t => {
  const app = await session(t);
  const edited = await editedTopology(app);
  const reply = await app.send('Kiểm tra cấu hình này');
  const rechecked = await app.currentZip();
  assert.ok(rechecked['intent.json'], reply);
  assert.deepEqual(JSON.parse(rechecked['intent.json']), JSON.parse(edited['intent.json']), 'Rechecking silently changed the active design. ' + reply);
  assert.equal(rechecked['devices/LEAF-B/02-interfaces.cli'], edited['devices/LEAF-B/02-interfaces.cli']);
});

test('C01 | Branch | One chat request connects access port, gateway, policy and rollback in the downloaded ZIP', async t => {
  const app = await session(t);
  const planning = [
    'Topology', 'Node SW-BR C9300-24T 17.15.6', 'Node FW-BR FG-201G 7.6.7 3704',
    'VLAN 90 SERVERS', 'VLAN 10 USERS', 'Link T1 SW-BR Gi1/0/1 FW-BR port9 trunk 10,90 90',
    'IP FW-BR 90 198.51.100.1/24', 'Access SW-BR Gi1/0/11 90', 'Baseline FW-BR standard',
  ].join('\n');
  await app.attach('branch-planning.txt', planning);
  const reply = await app.send('Thêm VLAN 240 tên CCTV từ SW-BR đến FW-BR, cổng access Gi1/0/12 trên SW-BR, gateway 10.24.0.1/24 trên FW-BR, chỉ cho phép HTTPS tới máy chủ 198.51.100.41');
  const files = await app.currentZip();
  assert.match(files['devices/SW-BR/02-interfaces.cli'], /interface Gi1\/0\/12\s+switchport\s+switchport mode access\s+switchport access vlan 240/, reply);
  assert.match(files['devices/FW-BR/02-interfaces.cli'], /set vlanid 240\s+set mode static\s+set ip 10\.24\.0\.1 255\.255\.255\.0/);
  const cli = files['devices/FW-BR/service/FW-BR-services.cli'];
  const policy = tableLines(cli, 'firewall policy', '240');
  for (const line of ['set srcintf "CCTV"', 'set dstintf "port9"', 'set service "HTTPS"', 'set nat disable']) assert.ok(policy.includes(line), line);
  assert.ok(tableLines(cli, 'firewall address', '"DST_V240"').includes('set subnet 198.51.100.41 255.255.255.255'));
  assert.ok(files['devices/FW-BR/01-baseline.cli']);
  assert.match(files['devices/FW-BR/service/06-Rollback.md'], /delete 240/);
  await app.send('Kiểm tra cấu hình này');
  const reviewed = await app.currentZip();
  assert.equal(reviewed['devices/FW-BR/service/FW-BR-services.cli'], cli);
  assert.equal(app.calls(), 0);
});

test('C04 | Topology | Natural chat produces per-device CLI and a reviewed cabling package', async t => {
  const app = await session(t);
  await app.send([
    'Tạo topology thiết bị mới', 'Switch CORE-A là C9300-24T 17.15.6', 'Firewall FW-A là FG-201G FortiOS 7.6.7',
    'Switch ACC-A là CCS-720XP-24Y6 4.34.9.2M',
    'Nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk VLAN 20 và 90, native VLAN 90',
    'Nối cổng Gi1/0/2 của CORE-A với cổng Ethernet1 của ACC-A, access VLAN 20',
    'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE', 'Gateway VLAN 20 trên FW-A là 192.0.2.1/24',
    'Gateway VLAN 90 trên FW-A là 198.51.100.1/24',
  ].join('. '));
  const fw = 'devices/FW-A/02-interfaces.cli';
  const draft = await app.currentZip();
  assert.equal(cliFiles(draft).length, 0);
  assert.match(draft['02-Cabling.md'], /Gi1\/0\/1 \| FW-A \| port9 \| trunk \| 20, 90 \| 90/);
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Xem CLI FW-A');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  assert.equal(await app.page.getByLabel('Phần cấu hình', { exact: true }).inputValue(), fw);
  assert.match(await app.page.locator(`[data-cli-file="${fw}"] pre`).innerText(), /set vlanid 20\s+set mode static\s+set ip 192\.0\.2\.1 /);
  const review = app.page.getByRole('button', { name: 'Xác nhận đã hoàn tất kiểm tra nêu trên' });
  await review.click();
  await review.waitFor({ state: 'hidden' });
  const files = await app.currentZip();
  assert.match(files[fw], /set interface "port9"/);
  assert.match(files['devices/CORE-A/02-interfaces.cli'], /switchport trunk native vlan 90/);
  assert.match(files['devices/ACC-A/02-interfaces.cli'], /switchport access vlan 20/);
  assert.equal(files['02-Cabling.md'], draft['02-Cabling.md']);
  assert.equal(app.calls(), 0);
});

test('C06 | FGCP branch | Preview both nodes, edit WAN routes and release shared CLI for the observed Primary through chat', async t => {
  const evidence = [
    'Switch CORE-A là C1000-24T-4G-L 15.2(7)E14',
    'Firewall FW-A là FG-200F FortiOS 7.6.7', 'Firewall FW-B là FG-200F FortiOS 7.6.7',
    'Nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk VLAN 20,90 native VLAN 90',
    'Nối cổng Gi1/0/2 của CORE-A với cổng port9 của FW-B, trunk VLAN 20,90 native VLAN 90',
    'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE',
    'Gateway VLAN 20 trên FW-A là 192.0.2.1/24', 'Gateway VLAN 90 trên FW-A là 198.51.100.1/24',
    'Ghép FW-A và FW-B thành HA A/P, group EDGE ID 42, heartbeat ha + port16, session pickup bật, priority 220/120',
    'Dùng baseline khuyến nghị cho FW-A',
    'WAN FW-A port19 IP 203.0.113.2/29', 'Route mặc định trên FW-A qua 203.0.113.1 cổng port19',
    'Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.1.20 qua port19 NAT bật policy 77',
  ];
  const app = await session(t, { message: 'Đã trích yêu cầu FGCP và switch.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { evidence } });
  const { page } = app;
  const command = async text => {
    await page.getByLabel('Mô tả thiết kế mạng').fill(text);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  };
  await app.send('Tạo topology thiết bị mới. Nhờ chuẩn bị chi nhánh theo những ý dưới đây. ' + evidence.join('. '));
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const [host, file, priority] of [['FW-A', '01-ha-node-a.cli', 220], ['FW-B', '02-ha-node-b.cli', 120]]) {
    await command('Xem CLI ' + host);
    const block = page.locator(`[data-cli-file="devices/${host}/${file}"]`);
    assert.match(await block.locator('[data-cli-step="1"] pre').innerText(), new RegExp(`set hostname "${host}"`));
    const step = block.locator('[data-cli-step="2"]');
    assert.match(await step.locator('pre').innerText(), new RegExp(`set priority ${priority}`));
    await step.getByRole('button', { name: 'Sao chép bước 2' }).click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /set hbdev "ha" 150 "port16" 100/);
  }
  const cluster = 'clusters/FW-A--FW-B/';
  await command('Xem baseline FW-B');
  assert.match(await page.locator(`[data-cli-file="${cluster}03-ha-cluster-baseline.cli"] pre`).innerText(), /set admintimeout 5/);
  await command('Xem WAN FW-B');
  assert.match(await page.locator(`[data-cli-file="${cluster}02-interfaces.cli"] pre`).innerText(), /set ip 203\.0\.113\.2 255\.255\.255\.248/);
  await app.send('Đổi gateway route 1 trên FW-A thành 203.0.113.3');
  await command('Xem policy FW-B');
  const policyPreview = await page.locator(`[data-cli-file="${cluster}service/FW-A-services.cli"] pre`).innerText();
  assert.match(policyPreview, /set gateway 203\.0\.113\.3/);
  assert.match(policyPreview, /edit 77[\s\S]*set dstintf "port19"[\s\S]*set nat enable/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);

  await app.send('Tôi đã đối chiếu điều kiện topology');
  const preparation = await app.currentZip();
  assert.match(preparation['devices/CORE-A/02-interfaces.cli'], /interface GigabitEthernet1\/0\/2|interface Gi1\/0\/2/);
  assert.match(preparation['devices/FW-B/02-ha-node-b.md'], /set hostname "FW-B"/);
  assert.ok(Object.keys(preparation).every(name => !name.includes('/primary-') && !name.includes('/service/')));
  assert.match(preparation['02-Cabling.md'], /FW-B \| port19 \| 203\.0\.113\.2\/29 \| TBD \| TBD \| IP dùng chung/);

  const serialA = 'FG2KFTLAB0000001', serialB = 'FG2KFTLAB0000002', prompt = 'FW-B(Primary) #';
  const transcript = [
    prompt + ' get system status', 'Version: FortiGate-200F v7.6.7,build3704,260101 (GA.M)',
    'Serial-Number: ' + serialB, 'Hostname: FW-B', 'Operation Mode: NAT', 'Current virtual domain: root',
    'Virtual domains status: 1 in NAT mode, 0 in TP mode', 'Virtual domain configuration: disable', 'Current HA mode: a-p, primary',
    prompt + ' get system ha status', 'HA Health Status: OK', 'Model: FortiGate-200F', 'Mode: HA A-P', 'Group Name: EDGE',
    'Group ID: 42', 'ses_pickup: enable', 'override: disable', 'Configuration Status:', serialA + ': in-sync', serialB + ': in-sync', 'HBDEV stats:',
    ...[serialA, serialB].flatMap(serial => [serial + ':', 'ha: physical/1000full, up', 'port16: physical/1000full, up']),
    'number of member: 2', `FW-A, ${serialA}, HA cluster index = 1`, `FW-B, ${serialB}, HA cluster index = 0`,
    'number of vcluster: 1', 'vcluster 1: work 169.254.0.1', `Primary: ${serialB}, HA operating index = 0`, `Secondary: ${serialA}, HA operating index = 1`,
    prompt + ' show system interface', 'config system interface',
    'edit "port9"', 'set type physical', 'next', 'edit "port19"', 'set type physical', 'next', 'end',
    prompt + ' show system virtual-switch', 'config system virtual-switch', 'end',
    prompt + ' show system switch-interface', 'config system switch-interface', 'end',
    prompt + ' show system dhcp server', 'config system dhcp server', 'end',
    prompt + ' show system ntp', 'config system ntp', 'end', prompt,
  ].join('\n');
  const paste = async (hostname, text) => {
    await command('Xác minh Primary ' + hostname);
    assert.match(await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText(), /get system ha status/);
    await page.getByLabel('Dán kết quả console').fill(text);
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.assistant-composer textarea').disabled);
    return page.locator('.assistant-message--assistant').last().innerText();
  };
  assert.match(await paste('FW-A', transcript), /đúng hostname FW-B/);
  assert.deepEqual(await app.currentZip(), {});
  assert.match(await paste('FW-B', transcript), /đối chiếu lại cổng/i);
  assert.ok(Object.keys(await app.currentZip()).every(name => !name.includes('/primary-') && !name.includes('/service/')));

  await app.send('Tôi đã đối chiếu điều kiện topology');
  const download = page.waitForEvent('download');
  await command('Xuất ZIP');
  const received = await download;
  assert.equal(await received.failure(), null);
  const finished = Object.fromEntries(Object.entries(unzipSync(await readFile(await received.path())))
    .map(([name, content]) => [name, strFromU8(content)]));
  assert.match(finished[cluster + 'primary-FW-B/02-interfaces.cli'], /set vlanid 20/);
  assert.match(finished[cluster + 'primary-FW-B/03-ha-cluster-baseline.cli'], /set admintimeout 5/);
  assert.equal(finished[cluster + 'primary-FW-B/service/FW-B-services.cli'].trim(), policyPreview.trim());
  assert.match(finished[cluster + 'primary-FW-B/service/06-Rollback.md'], /delete 77[\s\S]*delete 1/);
  assert.match(finished['devices/CORE-A/02-interfaces.cli'], /switchport trunk native vlan 90/);
  assert.deepEqual(Object.keys(finished).filter(name => name.endsWith('-services.cli')), [cluster + 'primary-FW-B/service/FW-B-services.cli']);
  await paste('FW-B', transcript.replaceAll('in-sync', 'out-of-sync'));
  assert.deepEqual(await app.currentZip(), {});
  await command('Xuất ZIP');
  assert.match(await page.locator('.assistant-console-status').innerText(), /sync|đồng bộ|trạng thái/i);
  assert.doesNotMatch(await page.locator('.assistant-chat-scroll').innerText(), /FG2KFTLAB0000002.*in-sync/);
  assert.equal(app.calls(), 1);
});

test('C07 | Topology edits | A hosted follow-up edits an attached design without sending it and holds an incomplete later edit', async t => {
  const evidence = [
    'Đổi next-hop của route mặc định trên FW-A sang 203.0.113.3',
    'Policy 77 của FW-A đổi máy chủ đích sang 198.18.1.21',
    'Bổ sung trên FW-A cho phép DNS từ VLAN 20 tới 198.18.1.53 qua port19 NAT bật policy 81',
  ];
  const request = 'Nhờ bạn cập nhật bản nháp này theo các mục sau: ' + evidence.join('. ') + '. Giữ nguyên phần còn lại.';
  const app = await session(t, { message: 'Các thao tác cần đối chiếu.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { evidence } });
  const requests = [];
  app.page.on('request', outgoing => {
    if (outgoing.url().endsWith('/api/assistant/turn')) requests.push(JSON.parse(outgoing.postData()));
  });
  const project = 'LOCAL-BRANCH-C07';
  await app.attach('planning.txt', [
    'Topology', 'Project ' + project, 'Node CORE-A C9300-24T 17.15.6', 'Node FW-A FG-201G 7.6.7 3704',
    'VLAN 20 USERS', 'VLAN 90 NATIVE', 'Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20,90 90',
    'IP FW-A 20 192.0.2.1/24', 'IP FW-A 90 198.51.100.1/24',
    'WAN FW-A port19 203.0.113.2/29', 'Route FW-A 1 0.0.0.0/0 203.0.113.1 port19',
    'Egress FW-A 77 20 HTTPS 198.18.1.20/32 port19 accept on',
  ].join('\n'));
  await app.send('Kiểm tra cấu hình này');
  const before = await app.currentZip();
  assert.match(before['devices/FW-A/service/FW-A-services.cli'], /set gateway 203\.0\.113\.1/);
  assert.equal(app.calls(), 0);

  await app.send(request);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].messages, [{ role: 'user', content: request }]);
  assert.deepEqual(requests[0].context.topologyContext, { amendment: true });
  assert.doesNotMatch(JSON.stringify(requests[0]), /LOCAL-BRANCH-C07|192\.0\.2\.1\/24|203\.0\.113\.1\b|198\.18\.1\.20\b/);
  const after = await app.currentZip();
  const cli = after['devices/FW-A/service/FW-A-services.cli'];
  assert.match(cli, /set gateway 203\.0\.113\.3/);
  assert.match(cli, /edit "DST_P77"[\s\S]*set subnet 198\.18\.1\.21 255\.255\.255\.255/);
  assert.match(cli, /edit 81[\s\S]*set service "DNS"/);
  assert.equal(after['devices/CORE-A/02-interfaces.cli'], before['devices/CORE-A/02-interfaces.cli']);
  assert.equal(after['02-Cabling.md'], before['02-Cabling.md']);

  const held = await app.send(request + ' Ngoài ra tắt syslog.');
  assert.match(held, /phần yêu cầu sửa chưa được đối chiếu/);
  assert.deepEqual(await app.currentZip(), {});
  await app.send('Kiểm tra cấu hình này');
  assert.equal((await app.currentZip())['devices/FW-A/service/FW-A-services.cli'], cli);
  assert.equal(app.calls(), 2);
});

test('C08 | Edit clarification | Short replies resume a hosted topology amendment after switching jobs and reloading', async t => {
  const evidence = ['Đổi next-hop của route mặc định', 'Đổi đích policy 77 trên FW-B sang 198.18.1.22'];
  const app = await session(t, { message: 'Đã trích hai thao tác sửa.', clarifications: ['Cần chọn firewall và next-hop.'], assumptions: [],
    workspacePatch: {}, topologyPlan: { evidence } });
  const selector = app.page.getByLabel('Cuộc trò chuyện', { exact: true });
  const command = async text => {
    await app.page.getByLabel('Mô tả thiết kế mạng').fill(text);
    await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  };
  await app.send([
    'Topology', 'Node CORE-A C9300-24T 17.15.6', 'Node FW-A FG-201G 7.6.7 3704', 'Node FW-B FG-201G 7.6.7 3704',
    'VLAN 20 USERS', 'VLAN 30 SERVERS', 'Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20 20', 'Link L2 CORE-A Gi1/0/2 FW-B port9 trunk 30 30',
    'IP FW-A 20 192.0.2.1/24', 'IP FW-B 30 198.51.100.1/24', 'WAN FW-A port19 203.0.113.2/29', 'WAN FW-B port19 203.0.113.10/29',
    'Route FW-A 1 0.0.0.0/0 203.0.113.1 port19', 'Route FW-B 1 0.0.0.0/0 203.0.113.9 port19',
    'Egress FW-A 77 20 HTTPS 198.18.1.20/32 port19 accept on', 'Egress FW-B 77 30 HTTPS 198.18.1.21/32 port19 accept on',
  ].join('\n'));
  const before = await app.currentZip();
  const editing = await selector.inputValue();
  const routeA = 'devices/FW-A/service/FW-A-services.cli', routeB = 'devices/FW-B/service/FW-B-services.cli';
  assert.match(before[routeB], /set gateway 203\.0\.113\.9/);
  assert.match(await app.send('Nhờ bạn cập nhật bản nháp này theo các mục sau: ' + evidence.join('. ') + '.'),
    /Có nhiều route mặc định.*FW-A \/ 1, FW-B \/ 1/);
  assert.equal(app.calls(), 1);
  assert.deepEqual(await app.currentZip(), {});

  await app.send('Tạo baseline C1000-24T-4G-L 15.2(7)E14 hostname SWITCH-TEMP');
  const other = await selector.inputValue();
  assert.notEqual(other, editing);
  await app.page.reload();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, other);
  await command('Quay lại FW-B');
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, editing);
  await command('Xem policy FW-B');
  assert.match(await app.page.locator('.assistant-console-status').innerText(), /FW-A \/ 1, FW-B \/ 1/);
  assert.match(await app.send('FW-X'), /Câu trả lời chưa khớp/);
  assert.match(await app.send('FW-B'), /next-hop IPv4 mới cho route 1 trên FW-B/);
  assert.equal(await app.page.locator('.assistant-message--user').last().locator('p').innerText(), 'FW-B');
  await app.page.reload();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, editing);
  assert.match(await app.send('203.0.113.3'), /Gateway phải là host khác trên subnet/);
  assert.deepEqual(await app.currentZip(), {});

  await app.send('203.0.113.11');
  const after = await app.currentZip();
  assert.match(after[routeB], /set gateway 203\.0\.113\.11/);
  assert.match(after[routeB], /edit "DST_P77"[\s\S]*set subnet 198\.18\.1\.22 255\.255\.255\.255/);
  assert.equal(after[routeA], before[routeA]);
  assert.equal(after['02-Cabling.md'], before['02-Cabling.md']);
  assert.equal(app.calls(), 1);
});

test('C05 | Branch WAN | One hosted request links switch CLI, WAN and SNAT and supports a scoped gateway correction', async t => {
  const evidence = ['Switch CORE-A là C9300-24T 17.15.6', 'Firewall FW-A là FG-201G FortiOS 7.6.7',
    'Switch ACC-A là CCS-720XP-24Y6 4.34.9.2M',
    'Nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk VLAN 20 và 90, native VLAN 90',
    'Nối cổng Gi1/0/2 của CORE-A với cổng Ethernet1 của ACC-A, access VLAN 20',
    'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE', 'Gateway VLAN 20 trên FW-A là 192.0.2.1/24',
    'Gateway VLAN 90 trên FW-A là 198.51.100.1/24', 'Dùng baseline khuyến nghị cho FW-A',
    'WAN FW-A port19 IP 203.0.113.2/29', 'Route mặc định trên FW-A qua 203.0.113.1 cổng port19',
    'Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.1.20 qua port19 NAT bật'];
  const app = await session(t, { message: 'Đã trích topology chi nhánh.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { evidence } });
  await app.send('Tạo topology thiết bị mới. Nhờ chuẩn bị chi nhánh theo những ý dưới đây. ' + evidence.join('. '));
  const service = 'devices/FW-A/service/FW-A-services.cli';
  const preview = app.page.locator(`[data-cli-file="${service}"] pre`);
  assert.match(await preview.innerText(), /set gateway 203\.0\.113\.1/);
  const reviewZip = await app.currentZip();
  assert.equal(cliFiles(reviewZip).length, 0);
  assert.match(reviewZip['02-Cabling.md'], /port19 \| 203\.0\.113\.2\/29 \| TBD/);
  await app.page.getByLabel('Mô tả thiết kế mạng').fill('Xem policy FW-A');
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  assert.equal(await app.page.getByLabel('Phần cấu hình', { exact: true }).inputValue(), service);

  await app.send('Đổi gateway route 1 trên FW-A thành 203.0.113.3');
  assert.match(await preview.innerText(), /set gateway 203\.0\.113\.3/);
  const review = app.page.getByRole('button', { name: 'Xác nhận đã hoàn tất kiểm tra nêu trên' });
  await review.click();
  await review.waitFor({ state: 'hidden' });
  const files = await app.currentZip();
  assert.match(files['devices/CORE-A/02-interfaces.cli'], /switchport trunk native vlan 90/);
  assert.match(files['devices/ACC-A/02-interfaces.cli'], /switchport access vlan 20/);
  assert.ok(tableLines(files['devices/FW-A/02-interfaces.cli'], 'system interface', '"port19"').includes('set ip 203.0.113.2 255.255.255.248'));
  assert.ok(tableLines(files[service], 'router static', '1').includes('set gateway 203.0.113.3'));
  const policy = tableLines(files[service], 'firewall policy', '1');
  for (const line of ['set srcintf "USERS"', 'set dstintf "port19"', 'set service "HTTPS"', 'set nat enable']) assert.ok(policy.includes(line), line);
  assert.ok(files['devices/FW-A/01-baseline.cli']);
  assert.match(files['devices/FW-A/service/06-Rollback.md'], /config firewall policy[\s\S]*config router static/);
  assert.equal(app.calls(), 1);
});

test('C02 | WAN | A specific clarification in chat completes the original single-member request', async t => {
  const app = await session(t);
  const reply = await app.send('FG-201G FortiOS 7.6.7 hostname EDGE-2, cấu hình SD-WAN zone WAN, member 1 port19 gateway 192.0.2.1.');
  assert.match(reply, /IPv4\/CIDR local/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  await app.send('Xác nhận thiết bị mới, IP local 192.0.2.2/30.');
  const cli = changeCli(await app.currentZip());
  assert.match(cli, /config members\s+edit 1\s+set interface "port19"\s+set zone "WAN"\s+set gateway 192\.0\.2\.1/);
  assert.doesNotMatch(cli, /config (?:service|firewall policy|router static)|edit 2\b/);
  assert.equal(app.calls(), 0);
});

test('C03 | Routing | Correction of one policy after a routing conflict preserves both requested routes', async t => {
  const app = await session(t);
  const conflict = await app.send(serviceOrder('port9'));
  assert.match(conflict, /52.*port11.*port9/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  const reply = await app.send('Đổi cổng ra của policy 77 thành port11.');
  const files = await app.currentZip();
  assert.deepEqual(egressEvidence(files, 'port11'), { viaPort11: true, policyMatches: true }, reply);
  assert.ok(tableLines(changeCli(files), 'router static', '51').includes('set device "port9"'));
  assert.equal(app.calls(), 0);
});
