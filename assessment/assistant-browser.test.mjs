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
    const count = await messages.count();
    await page.getByLabel('Mô tả thiết kế mạng').fill(input);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
    await messages.nth(count).waitFor();
    await page.waitForFunction(() => !document.querySelector('.assistant-composer textarea').disabled);
    return messages.nth(count).innerText();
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
