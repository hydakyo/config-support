// Independent acceptance suite for the chat and the ZIP a user actually receives.
// Run npm run build, then node --test assessment/assistant-browser.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { strFromU8, unzipSync } from 'fflate';
import { branchVerificationTranscript } from '../tests/fixtures/fortiBranchVerification.ts';
import { catalystBranchTopology, catalystBranchTranscript } from '../tests/fixtures/catalystBranchVerification.ts';
import { ipsecPairExample } from '../src/assistantIpsecPairIntent.ts';
import { ipsecTranscript } from '../tests/fixtures/fortiIpsecVerification.ts';
import { enhancedMdsChat, fosChatEvidence, fosChatRequest, mdsChatActive, mdsChatLicenses } from '../tests/fixtures/sanChat.ts';
import { panosHaChatStatus, panosHaEvidence, panosVmChatExample, vmHaChatCapture } from '../tests/fixtures/panosHaChat.ts';
import { mlagChatStatus, vpcChatStatus, vsxChatStatus } from '../tests/fixtures/switchPairChat.ts';
import { switchPairExamples } from '../src/assistantSwitchPairIntent.ts';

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
      const plan = Array.isArray(planner) ? planner[providerCalls - 1] : planner;
      return route.fulfill({
        contentType: 'application/json',
        status: plan ? 200 : 503,
        body: JSON.stringify(plan ? { plan } : { error: 'No hosted planner in this local assessment' }),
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

const switchPairs = [
  { id: 'C25', kind: 'nexus-vpc', label: 'vPC', host: 'NX-B', file: 'vpc-peer-b', member: /Ethernet1\/53/, data: /hsrp 20\s+priority \d+\s+ip 10\.20\.0\.1/,
    status: vpcChatStatus, result: /vPC Primary NX-A/, rejected: vpcChatStatus.replace('Po100', 'Po99') },
  { id: 'C26', kind: 'aruba-vsx', label: 'VSX', host: 'CX-B', file: 'vsx-secondary', member: /interface 1\/1\/51/, data: /active-gateway ip 10\.20\.0\.1 mac 02:00:00:00:20:01/,
    status: vsxChatStatus, result: /Hai peer VSX In-Sync/, rejected: vsxChatStatus.replace('Keepalive-Established', 'Keepalive-Failed') },
  { id: 'C27', kind: 'arista-mlag', label: 'MLAG', host: 'EOS-B', file: 'mlag-peer-b', member: /interface Ethernet49\/1/, data: /mlag 10/,
    status: mlagChatStatus, result: /Hai peer MLAG Active, Connected/, rejected: mlagChatStatus.replace('Ethernet49/1', 'Ethernet51/1') },
];

for (const pair of switchPairs) {
  test(`${pair.id} | ${pair.label} | Preview both peers and gate ZIP on the paired console readback`, async t => {
    const example = switchPairExamples[pair.kind];
    const evidence = example.split(/\.(?=\s|$)/).map(value => value.trim()).filter(Boolean);
    const hosted = pair.kind === 'aruba-vsx';
    const app = await session(t, hosted ? { message: 'Đã trích dữ kiện.', assumptions: [], clarifications: [], workspacePatch: {},
      topologyPlan: { kind: 'switch-pair', evidence } } : undefined);
    const { page } = app;
    const command = async text => {
      await page.getByLabel('Mô tả thiết kế mạng').fill(text);
      await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
    };
    const read = async text => {
      await command('Kiểm tra cặp switch');
      await page.getByLabel('Dán kết quả console').fill(text);
      await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
    };
    const message = pair.kind === 'nexus-vpc'
      ? example.replace('Ethernet1/51-52 hai đầu', 'A Ethernet1/51-52') : hosted ? `Tôi muốn ${evidence.join(' và ')}.` : example;
    if (pair.kind === 'nexus-vpc') {
      assert.match(await app.send(message), /Peer-link dùng cổng nào trên node B/);
      assert.match(await app.send('Ethernet1/53-54'), /CLI hai node đã có/);
    } else assert.match(await app.send(message), /CLI hai node đã có/);
    const setup = `02-${pair.file}-setup.cli`;
    const baseline = `04-${pair.file}-baseline.cli`;
    const network = `06-${pair.file}-network.cli`;
    await command('Xem CLI node B');
    const node = page.locator(`[data-cli-file="${setup}"]`);
    const nodeCli = await node.locator('pre').innerText();
    const nameCommand = pair.kind === 'nexus-vpc' ? 'switchname' : 'hostname';
    assert.match(nodeCli, new RegExp(`^${nameCommand} ${pair.host}$`, 'im'));
    assert.match(nodeCli, pair.member);
    assert.equal(await node.getByRole('button', { name: 'Sao chép CLI' }).isEnabled(), true);
    assert.equal(cliFiles(await app.currentZip()).length, 0);
    assert.match(await app.send('Xem đấu nối cặp switch'), new RegExp(pair.host));
    assert.match(await app.send('Xác nhận chuẩn bị cặp switch'), /Setup.*đã sẵn sàng/);
    const prepared = await app.currentZip();
    assert.ok(prepared[setup]);
    assert.equal(prepared[network], undefined);

    await read(pair.status);
    await page.locator('.assistant-message--assistant').filter({ hasText: pair.result }).waitFor();
    assert.equal((await app.currentZip())[network], undefined);
    assert.match(await app.send('Xác nhận đã đối chiếu cặp switch'), /Baseline và các tệp mạng/);
    const finished = await app.currentZip();
    assert.ok(finished[baseline]);
    assert.match(finished[network], pair.data);

    await read(pair.rejected);
    await page.getByRole('alert').waitFor();
    await page.reload();
    await page.locator(`[data-cli-file="${network}"] pre`).waitFor();
    assert.equal((await app.currentZip())[network], undefined);
    assert.equal(app.calls(), hosted ? 1 : 0);
  });
}

test('C23 | Palo Alto HA | Ground a hosted pair order, preview both nodes and release shared CLI for the observed Active', async t => {
  const evidence = panosHaEvidence.map(clause => clause.replace(' IP 198.51.100.5/30', ''));
  const app = await session(t, { message: 'Đã trích dữ kiện HA.', assumptions: [], clarifications: [], workspacePatch: {},
    topologyPlan: { kind: 'panos-ha', evidence } });
  const { page } = app;
  const command = async input => {
    await page.getByLabel('Mô tả thiết kế mạng').fill(input);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  };
  const read = async text => {
    await page.getByLabel('Dán kết quả console').fill(text);
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  };
  assert.match(await app.send('Tôi muốn ' + evidence.join(' và ') + '.'), /HA1 Backup cần IPv4 host/);
  assert.match(await app.send('198.51.100.5/30'), /CLI đã có trong khung xem trước/);
  const nodeB = page.locator('[data-cli-file="02-panos-ha-node-b.cli"]');
  assert.match(await nodeB.locator('pre').innerText(), /hostname PA-B[\s\S]*peer-ip-backup 198\.51\.100\.5/);
  assert.equal(await nodeB.getByRole('button', { name: 'Sao chép CLI' }).isEnabled(), true);
  assert.equal((await app.currentZip())['02-panos-ha-node-b.cli'], undefined);
  await command(panosHaChatStatus('a'));
  await page.getByRole('alert').filter({ hasText: 'Nhắn “Kiểm tra HA Palo Alto”' }).waitFor();
  assert.match(await app.send('Xem đấu nối Palo Alto'), /HA1 Backup.*ethernet1\/7.*198\.51\.100\.5\/30/);
  assert.match(await app.send('Xác nhận chuẩn bị HA Palo Alto'), /Hai candidate.*đã sẵn sàng/);
  assert.ok((await app.currentZip())['02-panos-ha-node-b.cli']);
  await command('Kiểm tra HA Palo Alto');
  assert.match(await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText(), /show high-availability all/);
  const pair = `${panosHaChatStatus('a')}\n\n${panosHaChatStatus('b')}`;
  await read(pair);
  await page.getByText(/Active đang là PA-B/).waitFor();
  assert.match(await app.send('Xác nhận Active PA-A'), /Bản đọc xác định Active là PA-B/);
  assert.match(await app.send('Xác nhận Active PA-B'), /Baseline theo vai trò/);
  let zip = await app.currentZip();
  assert.match(zip['03-panos-ha-active-baseline.cli'], /hostname PA-B/);
  assert.equal(zip['06-panos-ha-active-network.cli'], undefined);
  await app.send('Xác nhận cổng dữ liệu PA-B đã sẵn sàng');
  zip = await app.currentZip();
  assert.match(zip['06-panos-ha-active-network.cli'], /10\.20\.0\.1/);
  assert.match(zip['review-checklist.md'], /PA-B/);
  await command('Kiểm tra HA Palo Alto');
  await read(pair.replace('Running Configuration: synchronized', 'Running Configuration: not synchronized'));
  await page.getByRole('alert').filter({ hasText: 'Configuration Synchronization' }).waitFor();
  await page.getByRole('button', { name: 'Hủy dán console', exact: true }).click();
  assert.equal((await app.currentZip())['03-panos-ha-active-baseline.cli'], undefined);
  assert.equal(app.calls(), 1);
});

test('C24 | PAN-OS VM HA | Read vNIC and joined evidence one console at a time in chat', async t => {
  const app = await session(t);
  const { page } = app;
  const section = page.locator('[data-cli-file="console-readonly.txt"]');
  const command = async input => {
    await page.getByLabel('Mô tả thiết kế mạng').fill(input);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  };
  const read = async text => {
    await page.getByLabel('Dán kết quả console').fill(text);
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  };
  assert.match(await app.send(panosVmChatExample), /CLI đã có trong khung xem trước/);
  assert.match(await app.send('Xác nhận chuẩn bị HA Palo Alto'), /ánh xạ vNIC/);
  await command('Kiểm tra vNIC HA');
  await section.getByRole('heading', { name: /Node A · VM-A/ }).waitFor();
  await read(vmHaChatCapture('a'));
  await section.getByRole('heading', { name: /Node B · VM-B/ }).waitFor();
  assert.equal(await page.getByLabel('Dán kết quả console').inputValue(), '');
  await read(vmHaChatCapture('a'));
  await page.getByRole('alert').filter({ hasText: 'Serial' }).waitFor();
  await read(vmHaChatCapture('b'));
  await page.getByText(/Đã đọc hai VM cùng profile/).waitFor();
  await app.send('Xác nhận chuẩn bị HA Palo Alto');
  assert.match((await app.currentZip())['01-panos-ha-node-a.cli'], /ha1-backup port ethernet1\/5/);
  await command('Kiểm tra HA Palo Alto');
  assert.match(await section.locator('pre').innerText(), /show high-availability all/);
  await read(vmHaChatCapture('a', true));
  await section.getByRole('heading', { name: /Node B · VM-B/ }).waitFor();
  await read(vmHaChatCapture('b', true));
  await page.getByText(/Active đang là VM-B/).waitFor();
  await app.send('Xác nhận Active VM-B');
  assert.match((await app.currentZip())['03-panos-ha-active-baseline.cli'], /hostname VM-B/);
  assert.doesNotMatch(await page.locator('.assistant-message').allTextContents().then(messages => messages.join('\n')), /00790000000000|Running Configuration/);
  assert.equal(app.calls(), 0);
});

test('C21 | SAN MDS | Resume a missing VSAN and release each fabric by its own console evidence', async t => {
  const app = await session(t);
  const { page } = app;
  const command = async input => {
    await page.getByLabel('Mô tả thiết kế mạng').fill(input);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  };
  const paste = async output => {
    await page.getByLabel('Dán kết quả console').fill(output);
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  };
  assert.match(await app.send(enhancedMdsChat.replace(' VSAN 20', '')), /Fabric B dùng VSAN/);
  const id = await page.locator('#assistant-session').inputValue();
  await page.waitForFunction(() => document.querySelector('#assistant-session option:checked')?.textContent?.includes('zoning SAN'));
  await page.reload();
  await page.waitForFunction(expected => document.querySelector('#assistant-session')?.value === expected, id);
  assert.match(await app.send('20'), /CLI đã có trong khung xem trước/);
  await command('Xem zoning fabric B');
  const fabricB = page.locator('[data-cli-file="san-b-03-zoning.cli"]');
  assert.match(await fabricB.locator('pre').innerText(), /10:00:00:00:00:00:00:02/);
  assert.doesNotMatch(await fabricB.locator('pre').innerText(), /50:00:00:00:00:00:00:11/);
  assert.equal(await fabricB.getByRole('button', { name: 'Sao chép CLI' }).isEnabled(), true);
  assert.equal(await page.getByLabel('Fabric xem trước').inputValue(), 'B');
  await page.getByRole('heading', { name: 'Fabric B · MDS-B', exact: true }).waitFor();
  let zip = await app.currentZip();
  assert.ok(zip['00-preflight-readonly.txt']);
  assert.ok(zip['review-checklist.md']);
  assert.doesNotMatch(Object.keys(zip).join(' '), /04-activate|05-enable/);

  await command('Kiểm tra fabric A');
  assert.match(await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText(), /show inventory/);
  assert.match(await app.send('Xác nhận fabric A đã cô lập'), /MDS-A đang cô lập/);
  zip = await app.currentZip();
  assert.ok(zip['san-a-04b-zone-commit.cli']);
  assert.equal(zip['san-b-04-activate.cli'], undefined);
  assert.match(await app.send('Xác nhận fabric A đã đối chiếu cổng FC'), /Cần kết quả zoning/);

  await command('Kiểm tra zoning fabric A');
  assert.match(await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText(), /show zoneset active vsan 10/);
  await paste(mdsChatActive('MDS-B'));
  await page.getByRole('alert').filter({ hasText: 'hostname MDS-A' }).waitFor();
  await paste(mdsChatActive());
  await page.getByText(/Zoning active, WWPN và default deny khớp/).last().waitFor();
  await command('Kiểm tra giấy phép fabric A');
  await paste(mdsChatLicenses());
  await page.getByText(/Đã đối chiếu giấy phép cho 4 cổng/).waitFor();
  assert.match(await app.send('Xác nhận fabric A đã đối chiếu cổng FC'), /Khối mở cổng FC đã sẵn sàng/);
  zip = await app.currentZip();
  assert.match(zip['san-a-05-enable-ports.cli'], /no shutdown/);
  assert.equal(zip['san-b-05-enable-ports.cli'], undefined);
  assert.doesNotMatch(await page.locator('.assistant-message').allTextContents().then(messages => messages.join('\n')), /16777216|Full DB Copy size/);
  assert.equal(app.calls(), 0);
});

test('C22 | SAN Fabric OS | DeepSeek excerpts drive zoning without mixing the two fabrics', async t => {
  const app = await session(t, { message: 'Đã trích dữ kiện SAN.', assumptions: [], clarifications: [],
    workspacePatch: {}, topologyPlan: { kind: 'san-zoning', evidence: fosChatEvidence } });
  assert.match(await app.send(fosChatRequest), /Brocade G610.*Fabric A.*SAN-A.*Fabric B.*SAN-B/);
  const commands = side => app.page.locator(`[data-cli-file="san-${side}-03-zoning.cli"] pre`).innerText();
  assert.match(await commands('a'), /alicreate "HBA01",\s*"10:00:00:00:00:00:00:01"/);
  assert.match(await commands('b'), /cfgcreate "PROD_B"/);
  assert.doesNotMatch(await commands('b'), /10:00:00:00:00:00:00:01/);
  assert.match(await app.send('Xác nhận fabric B đã cô lập'), /SAN-B đang cô lập/);
  const zip = await app.currentZip();
  assert.match(zip['san-b-04-activate.cli'], /cfgenable "PROD_B"/);
  assert.equal(zip['san-a-04-activate.cli'], undefined);
  assert.equal(app.calls(), 1);
});

test('C20 | VPN postcheck | Both console captures report route and policy drift against the current design', async t => {
  const app = await session(t);
  await app.send(ipsecPairExample);
  await app.send('Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate');
  const design = await app.currentZip();
  const chat = app.page.locator('.assistant-message--assistant');
  const openRead = async host => {
    await app.page.getByLabel('Mô tả thiết kế mạng').fill('Kiểm tra VPN');
    await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
    await app.page.getByText('Lệnh đọc VPN HQ-BR · ' + host, { exact: true }).waitFor();
    const commands = (await app.page.locator('[data-cli-file="console-readonly.txt"] pre').innerText()).trim().split('\n');
    assert.doesNotMatch(commands.join('\n'), /phase1-interface|diagnose vpn tunnel list/);
    return commands;
  };
  const paste = async text => {
    await app.page.getByLabel('Dán kết quả console').fill(text);
    await app.page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  };
  const hq = ipsecTranscript(await openRead('FW-HQ'), 'FW-HQ');
  await paste(hq.replaceAll('FW-HQ #', 'FW-BR #'));
  await app.page.getByRole('alert').filter({ hasText: 'cùng console FW-HQ' }).waitFor();
  await paste(hq);
  await chat.getByText(/Đã đọc 1\/2 đầu của VPN/).waitFor();
  const id = await app.page.locator('#assistant-session').inputValue();
  await app.page.reload();
  await app.page.waitForFunction(value => document.querySelector('#assistant-session')?.value === value, id);
  await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).waitFor();
  const br = ipsecTranscript(await openRead('FW-BR'), 'FW-BR')
    .replace('* via HQ-BR tunnel 203.0.113.2 vrf 0, tun_id', '* directly connected, Null')
    .replace('distance 10, metric 0, best\n  * directly connected, Null', 'distance 254, metric 0, best\n  * directly connected, Null')
    .replace('set service "HTTPS"', 'set service "SSH"');
  await paste(br);
  await chat.getByText(/Hậu kiểm ghi nhận.*RIB chọn Null/s).waitFor();
  const report = await app.send('VPN đã lên chưa?');
  assert.match(report, /FW-BR.*Child SA 1\/1/s);
  assert.match(report, /RIB chọn Null cho 10\.20\.120\.0\/24/);
  assert.match(report, /firewall policy \/ 100.*cần "HTTPS"/);
  assert.match(await app.send('VPN HQ-BR đã lên chưa?'), /Hậu kiểm ghi nhận/);
  assert.doesNotMatch(await chat.allTextContents().then(messages => messages.join('\n')), /LOCAL-IPSEC-CAPTURE-MARKER|FG(?:200|100)FLAB/);
  assert.deepEqual(await app.currentZip(), design);
  await app.send('Chỉ cho phép DNS từ FW-BR tới FW-HQ');
  assert.match(await app.send('Xem kết quả VPN'), /Đã đọc 0\/2/);
  assert.equal(app.calls(), 0, 'postcheck transcripts and summaries stay local');
});

test('C19 | IKEv2 pair | A hosted request generates mirrored peers after gateway and port review', async t => {
  const evidence = ipsecPairExample.split('\n').map(clause => clause.replace(/\.$/, ''))
    .map(clause => clause.replace(' gateway 198.51.100.1', ''));
  const app = await session(t, { message: 'Đã đọc cặp VPN.', clarifications: [], assumptions: [],
    workspacePatch: {}, topologyPlan: { kind: 'ipsec-pair', evidence } });
  const providerRequests = [];
  app.page.on('request', request => {
    if (request.url().endsWith('/api/assistant/turn')) providerRequests.push(request.postDataJSON());
  });
  const request = 'Nhờ bạn ' + evidence.join(', ');
  assert.match(await app.send(request), /Gateway WAN của FW-BR wan1/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  const id = await app.page.locator('#assistant-session').inputValue();
  await app.page.reload();
  await app.page.waitForFunction(value => document.querySelector('#assistant-session')?.value === value, id);
  assert.match(await app.send('198.51.100.1'), /Đã có CLI xem trước.*cổng WAN và LAN/);
  const box = app.page.getByLabel('Mô tả thiết kế mạng');
  const submit = app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true });
  await box.fill('Xem Phase 1 FW-BR');
  await submit.click();
  const preview = app.page.locator('[data-cli-file="devices/FW-BR/03-phase1.md"] pre');
  assert.match(await preview.innerText(), /set remote-gw 203\.0\.113\.2/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  await box.fill('PSK: fixture-only-ipsec-key');
  await submit.click();
  await app.page.getByRole('alert').filter({ hasText: 'Khóa chia sẻ được nhập trực tiếp trên console.' }).waitFor();
  assert.doesNotMatch(await app.page.locator('.assistant-chat-scroll').innerText(), /fixture-only-ipsec-key/);
  assert.match(await app.send('Tôi đã đối chiếu cổng WAN/LAN của hai FortiGate'), /Đã tạo gói VPN HQ-BR cho FW-HQ và FW-BR/);
  const files = await app.currentZip();
  assert.match(files['devices/FW-BR/03-underlay.cli'], /set gateway 198\.51\.100\.1\s+set device "wan1"/);
  assert.match(files['devices/FW-BR/04-vpn.cli'], /set src-subnet 10\.30\.20\.0 255\.255\.255\.0[\s\S]*set dstintf "HQ-BR"[\s\S]*set service "HTTPS"\s+set nat disable/);
  assert.match(files['devices/FW-HQ/04-vpn.cli'], /set dst-subnet 10\.30\.20\.0 255\.255\.255\.0[\s\S]*set srcintf "HQ-BR"\s+set dstintf "APPS"/);
  assert.match(files['devices/FW-HQ/06-rollback-vpn.cli'], /delete "HQ-BR-P2"[\s\S]*delete "HQ-BR"[\s\S]*delete 21/);
  assert.doesNotMatch(JSON.stringify(files), /fixture-only-ipsec-key/);
  await app.send('Chỉ cho phép DNS từ FW-BR tới FW-HQ');
  const amended = await app.currentZip();
  assert.match(amended['devices/FW-HQ/04-vpn.cli'], /set service "DNS"/);
  assert.doesNotMatch(amended['devices/FW-HQ/04-vpn.cli'], /set service "HTTPS"/);
  assert.equal(app.calls(), 1);
  assert.equal(providerRequests[0].context.vpnPair, true);
  assert.deepEqual(providerRequests[0].messages, [{ role: 'user', content: request }]);
});

test('C18 | Diagram | Paste an image, review its reading and generate a topology ZIP through chat', async t => {
  const app = await session(t);
  const reading = { records: [
    { kind: 'Device', values: ['CORE-A', 'C9300-24T', '', '', ''] },
    { kind: 'Device', values: ['ACCESS-A', 'C1000-24T-4G-L', '15.2(7)E14', '', ''] },
    { kind: 'Link', values: ['LINK1', 'CORE-A', 'Po1', 'Gi1/0/1+Gi1/0/2', 'ACCESS-A', 'Port-channel5', 'Gi1/0/23+Gi1/0/24', 'trunk', '20,90,99', '90'] },
    { kind: 'VLAN', values: ['20', 'USERS'] }, { kind: 'VLAN', values: ['90', 'NATIVE'] },
    { kind: 'VLAN', values: ['99', 'MGMT'] }, { kind: 'Gateway', values: ['ACCESS-A', '99', '192.0.2.8/24'] },
    { kind: 'Access', values: ['ACCESS-A', 'Gi1/0/1-4', '20'] },
  ], unclear: ['Kiểm tra địa chỉ quản trị của ACCESS-A do nhãn nhỏ.'] };
  let imageRequests = 0;
  await app.page.route('**/api/assistant/diagram', route => {
    imageRequests++;
    const request = route.request();
    assert.equal(request.method(), 'POST');
    assert.equal(request.headers()['content-type'], 'image/jpeg');
    assert.equal(request.headers()['x-assistant-session'], 'a'.repeat(64));
    assert.equal(request.postDataBuffer().readUInt16BE(0), 0xffd8);
    return route.fulfill({ json: { reading } });
  });
  const box = app.page.getByLabel('Mô tả thiết kế mạng');
  await box.fill('Tạo topology từ ảnh');
  await box.evaluate(async textarea => {
    const canvas = document.createElement('canvas');
    canvas.width = 960; canvas.height = 360;
    const context = canvas.getContext('2d');
    context.fillStyle = '#f8fafc';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#17283f';
    context.font = 'bold 24px Arial';
    context.fillText('CORE-A  C9300-24T', 56, 76);
    context.fillText('ACCESS-A  C1000-24T-4G-L', 552, 76);
    context.font = '20px Arial';
    context.fillText('Po1  Gi1/0/1 + Gi1/0/2', 56, 112);
    context.fillText('Po5  Gi1/0/23 + Gi1/0/24', 552, 112);
    context.fillRect(245, 150, 440, 2);
    context.fillText('LINK1   Trunk 20,90,99   Native 90', 320, 185);
    context.fillText('VLAN 20 USERS · 90 NATIVE · 99 MGMT', 56, 270);
    context.fillText('ACCESS-A Vlan99 192.0.2.3/24 · Gi1/0/1-4 access 20', 56, 310);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([png], 'chi-nhanh.png', { type: 'image/png' }));
    textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const read = app.page.getByRole('button', { name: 'Đọc ảnh bằng DeepSeek' });
  await read.waitFor();
  assert.equal(imageRequests, 0, 'a pasted image must wait for the user to send it');
  await app.page.getByRole('button', { name: 'Xem ảnh sơ đồ' }).click();
  const fullImage = app.page.getByRole('dialog', { name: 'Ảnh sơ đồ đầy đủ' });
  await fullImage.waitFor();
  assert.equal(await fullImage.getByRole('img').evaluate(image => image.naturalWidth), 960);
  await app.page.keyboard.press('Escape');
  await read.click();
  await app.page.getByText('1 mục cần đối chiếu').waitFor();
  await app.page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await app.page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.ok(await app.page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).isVisible());
  await app.page.setViewportSize({ width: 1280, height: 800 });
  const source = await box.inputValue();
  assert.match(source, /192\.0\.2\.8\/24/);
  assert.doesNotMatch(source, /Tạo topology từ ảnh/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  assert.match(await app.send(source.replace('192.0.2.8/24', '192.0.2.3/24')), /CORE-A.*phiên bản nào/);
  const id = await app.page.locator('#assistant-session').inputValue();
  await app.page.reload();
  await app.page.waitForFunction(value => document.querySelector('#assistant-session')?.value === value, id);
  assert.equal(await app.page.locator('.assistant-diagram').count(), 0);
  await app.send('17.15.6');
  await app.send('Tôi đã đối chiếu điều kiện topology');
  const files = await app.currentZip();
  assert.match(files['devices/CORE-A/02-interfaces.cli'], /interface Port-channel1[\s\S]*switchport trunk allowed vlan 20,90,99/);
  assert.match(files['devices/ACCESS-A/02-interfaces.cli'], /interface Port-channel5[\s\S]*switchport trunk native vlan 90/);
  assert.match(files['devices/ACCESS-A/02-interfaces.cli'], /ip address 192\.0\.2\.3 255\.255\.255\.0/);
  assert.doesNotMatch(files['devices/ACCESS-A/02-interfaces.cli'], /192\.0\.2\.8/);
  assert.match(files['02-Cabling.md'], /LINK1[\s\S]*Gi1\/0\/1[\s\S]*Gi1\/0\/23/);
  assert.equal(imageRequests, 1);
  assert.equal(app.calls(), 0, 'the reviewed topology and answers are processed locally');
});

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

test('SD-WAN | Two ISP roles, short IP reply, preview and confirmed ZIP', async t => {
  const evidence = [
    'zone INTERNET', 'Đường dự phòng member 1 port19 gateway 192.0.2.1',
    'Đường chính member 2 port20 IP 198.51.100.2/30 gateway 198.51.100.1',
    'Đặt IP tĩnh cho các cổng WAN', 'Kiểm tra cả hai đường bằng ping 203.0.113.10 và 203.0.113.11',
    'Route mặc định 70 qua zone INTERNET',
  ];
  const app = await session(t, { message: 'Đã trích thông số hai ISP.', assumptions: [], clarifications: [], workspacePatch: {},
    routingPlan: { protocol: 'sdwan', evidence } });
  const initial = await app.send('Nhờ chuẩn bị SD-WAN FG-200F FortiOS 7.6.7 hostname EDGE-DUAL. ' + evidence.join('. '));
  assert.match(initial, /member 1 cần IP\/CIDR local/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  assert.match(await app.send('Member 1 IP local 192.0.2.2/30'), /Đã có CLI xem trước/);
  const preview = await app.page.locator('[data-cli-file="EDGE-DUAL-sdwan.cli"] pre').textContent();
  assert.match(preview, /set server "203\.0\.113\.10" "203\.0\.113\.11"/);
  assert.match(preview, /set priority-members 2 1/);
  assert.match(preview, /config router static\s+edit 70\s+set dst 0\.0\.0\.0 0\.0\.0\.0\s+set sdwan-zone "INTERNET"/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  await app.send('Xác nhận đây là thiết bị mới.');
  const zip = await app.currentZip();
  assert.equal(zip['EDGE-DUAL-sdwan.cli'].trim(), preview.trim());
  assert.match(zip['06-Rollback.md'], /delete 70[\s\S]*delete "WAN-PING"/);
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

async function checkFgcpBranch(t, useSdwan) {
  const traffic = 'trunk mang VLAN 20,90 native VLAN 90';
  const endpoints = [
    ['FW-A lấy port1-2 làm LACP FABRIC', 'CORE-A gom Gi1/0/1-2 vào port-channel 1'],
    ['FW-B lấy port1 và port2 làm LACP FABRIC', 'CORE-A gom Gi1/0/3-4 vào port-channel 2'],
  ];
  const links = endpoints.map(([a, b]) => ({ source: `Cho ${traffic} chạy từ phía ${a} sang bên ${b}`, a, b, traffic }));
  const evidence = [
    'Switch CORE-A là C1000-24T-4G-L 15.2(7)E14',
    'Firewall FW-A là FG-200F FortiOS 7.6.7', 'Firewall FW-B là FG-200F FortiOS 7.6.7',
    'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE',
    'Gateway VLAN 20 trên FW-A là 192.0.2.1/24', 'Gateway VLAN 90 trên FW-A là 198.51.100.1/24',
    'Ghép FW-A và FW-B thành HA A/P, group EDGE ID 42, heartbeat ha + port16, session pickup bật, priority 220/120',
    'Dùng baseline khuyến nghị cho FW-A',
    ...(useSdwan ? [] : [
      'WAN FW-A port19 IP 203.0.113.2/29', 'Route mặc định trên FW-A qua 203.0.113.1 cổng port19',
      'Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.18.1.20 qua port19 NAT bật policy 77',
    ]),
  ];
  const egress = useSdwan ? [
    { kind: 'wan', source: 'Cổng port19 trên FW-A dùng IP 203.0.113.2/29 cho WAN, gateway 203.0.113.1', device: 'trên FW-A',
      port: 'Cổng port19', address: 'IP 203.0.113.2/29', gateway: 'gateway 203.0.113.1' },
    { kind: 'wan', source: '198.18.1.2/29 làm IP của cổng port20 trên FW-A cho WAN, gateway 198.18.1.1', device: 'trên FW-A',
      port: 'cổng port20', address: '198.18.1.2/29 làm IP', gateway: 'gateway 198.18.1.1' },
    { kind: 'sdwan', source: 'Dự phòng port20 và port19 làm chính cho zone INTERNET của SD-WAN trên FW-A, ping 203.0.113.10 và 203.0.113.11, route mặc định 70',
      device: 'trên FW-A', backup: 'Dự phòng port20', primary: 'port19 làm chính', zone: 'zone INTERNET', probes: 'ping 203.0.113.10 và 203.0.113.11', defaultRoute: 'route mặc định 70' },
    { kind: 'policy', source: 'HTTPS tới 198.18.2.20 được cho phép từ VLAN 20 trên FW-A qua zone INTERNET, bật NAT, policy 77',
      device: 'trên FW-A', service: 'HTTPS', decision: 'cho phép', vlan: 'từ VLAN 20', destination: 'tới 198.18.2.20', port: 'qua zone INTERNET', nat: 'bật NAT', id: 'policy 77' },
  ] : [];
  const app = await session(t, { message: 'Đã trích yêu cầu FGCP và switch.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { evidence, links, ...(useSdwan && { egress: egress.toReversed() }) } });
  const { page } = app;
  const command = async text => {
    await page.getByLabel('Mô tả thiết kế mạng').fill(text);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  };
  const designed = await app.send('Nhờ chuẩn bị chi nhánh theo những ý dưới đây. ' + [...evidence, ...links.map(({ source }) => source), ...egress.map(({ source }) => source)].join('. '));
  assert.match(designed, /Chuẩn bị HA|FGCP|đọc HA/iu);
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
  const sharedPreview = await page.locator(`[data-cli-file="${cluster}02-interfaces.cli"] pre`).innerText();
  assert.match(sharedPreview, /set ip 203\.0\.113\.2 255\.255\.255\.248/);
  if (useSdwan) assert.match(sharedPreview, /edit "port20"[\s\S]*set ip 198\.18\.1\.2 255\.255\.255\.248/);
  assert.match(sharedPreview, /edit "FABRIC"[\s\S]*set member "port1" "port2"[\s\S]*set lacp-ha-secondary enable/);
  assert.match(sharedPreview, /edit "USERS"[\s\S]*set interface "FABRIC"\s+set vlanid 20/);
  await command('Xem CLI CORE-A');
  const switchPreview = await page.locator('[data-cli-file="devices/CORE-A/02-interfaces.cli"] pre').innerText();
  assert.match(switchPreview, /channel-group 1 mode active/);
  assert.match(switchPreview, /channel-group 2 mode active/);
  await app.send(useSdwan ? 'Đổi đích policy 77 trên FW-A thành 198.18.2.21' : 'Đổi gateway route 1 trên FW-A thành 203.0.113.3');
  await command(useSdwan ? 'Xem SD-WAN FW-B' : 'Xem policy FW-B');
  const serviceBlock = page.locator(`[data-cli-file="${cluster}service/FW-A-services.cli"]`);
  const policyPreview = await serviceBlock.locator('pre').innerText();
  if (useSdwan) {
    assert.match(policyPreview, /set interface "port19"[\s\S]*set interface "port20"[\s\S]*set server "203\.0\.113\.10" "203\.0\.113\.11"[\s\S]*set priority-members 1 2/);
    assert.match(policyPreview, /edit 70[\s\S]*set sdwan-zone "INTERNET"[\s\S]*set subnet 198\.18\.2\.21 255\.255\.255\.255[\s\S]*edit 77[\s\S]*set dstintf "INTERNET"[\s\S]*set nat enable/);
    await serviceBlock.getByRole('button', { name: 'Sao chép CLI', exact: true }).click();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n').trim(), policyPreview.trim());
    const flow = await app.send('Kiểm tra HTTPS từ VLAN USERS tới 198.18.2.21 qua FW-B');
    assert.match(flow, /qua FW-A\/FW-B[\s\S]*tagged trên FABRIC[\s\S]*default route 70[\s\S]*Cho phép theo policy 77/);
    assert.match(flow, /port19 qua 203\.0\.113\.1 · SNAT 203\.0\.113\.2[\s\S]*port20 qua 198\.18\.1\.1 · SNAT 198\.18\.1\.2/);
    assert.equal(await serviceBlock.locator('pre').innerText(), policyPreview);
  } else {
    assert.match(policyPreview, /set gateway 203\.0\.113\.3/);
    assert.match(policyPreview, /edit 77[\s\S]*set dstintf "port19"[\s\S]*set nat enable/);
  }
  assert.equal(cliFiles(await app.currentZip()).length, 0);

  await app.send('Tôi đã đối chiếu điều kiện topology');
  const preparation = await app.currentZip();
  assert.equal(preparation['devices/CORE-A/02-interfaces.cli'].trim(), switchPreview.trim());
  assert.match(preparation['devices/FW-B/02-ha-node-b.md'], /set hostname "FW-B"/);
  assert.ok(Object.keys(preparation).every(name => !name.includes('/primary-') && !name.includes('/service/')));
  assert.match(preparation['02-Cabling.md'], /FW-B \| port19 \| 203\.0\.113\.2\/29 \| TBD \| TBD \| IP dùng chung/);
  if (useSdwan) assert.match(preparation['02-Cabling.md'], /FW-B \| port20 \| 198\.18\.1\.2\/29 \| TBD \| TBD \| IP dùng chung/);
  assert.match(preparation['02-Cabling.md'], /L1\/2 \| FW-A \| port2 \| CORE-A \| Gi1\/0\/2/);
  assert.match(preparation['02-Cabling.md'], /L2\/1 \| FW-B \| port1 \| CORE-A \| Gi1\/0\/3/);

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
    ...['port1', 'port2', 'port3', 'port19', ...(useSdwan ? ['port20'] : [])].flatMap(port => [`edit "${port}"`, 'set type physical', 'next']),
    'edit "lan"', 'set type hard-switch', 'next', 'end',
    prompt + ' show system virtual-switch', 'config system virtual-switch', 'edit "lan"', 'set physical-switch "sw0"',
    'config port', 'edit "port1"', 'next', 'edit "port2"', 'next', 'edit "port3"', 'next', 'end', 'next', 'end',
    prompt + ' show system switch-interface', 'config system switch-interface', 'end',
    prompt + ' show system dhcp server', 'config system dhcp server', 'edit 7', 'set interface "lan"', 'next', 'end',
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
  const cleanup = finished[cluster + 'primary-FW-B/00-factory-cleanup.cli'];
  assert.match(cleanup, /delete "port1"\s+delete "port2"/);
  assert.doesNotMatch(cleanup, /delete "(?:port3|lan)"|config system dhcp server/);
  assert.match(finished[cluster + 'primary-FW-B/03-ha-cluster-baseline.cli'], /set admintimeout 5/);
  assert.equal(finished[cluster + 'primary-FW-B/service/FW-B-services.cli'].trim(), policyPreview.trim());
  assert.match(finished[cluster + 'primary-FW-B/service/06-Rollback.md'], useSdwan ? /delete 77[\s\S]*delete 70[\s\S]*delete "WAN-PING"[\s\S]*delete "INTERNET"/ : /delete 77[\s\S]*delete 1/);
  assert.match(finished['devices/CORE-A/02-interfaces.cli'], /switchport trunk native vlan 90/);
  assert.deepEqual(Object.keys(finished).filter(name => name.endsWith('-services.cli')), [cluster + 'primary-FW-B/service/FW-B-services.cli']);
  if (useSdwan) {
    await command('Đối chiếu sau triển khai FW-B');
    const commands = (await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText()).trim().split('\n');
    assert.deepEqual(commands.slice(0, 2), ['get system status', 'get system ha status']);
    const services = finished[cluster + 'primary-FW-B/service/FW-B-services.cli'];
    const fullTable = (table, status, extra = '') => {
      const body = services.match(new RegExp(`^config ${table}\\n[\\s\\S]*?^end$`, 'm'))[0];
      return status ? body.replace(/^(    edit [^\r\n]+)$/gm, `$1\n        set status ${status}${extra}`) : body;
    };
    const prefix = transcript.split('\n' + prompt + ' show system interface')[0];
    const capture = prefix + '\n' + branchVerificationTranscript(commands.slice(2), {
      'show full-configuration system interface': finished[cluster + 'primary-FW-B/02-interfaces.cli']
        .replace(/^(    edit [^\r\n]+)$/gm, '$1\n        set status up\n        set vrf 0'),
      'show full-configuration system sdwan': fullTable('system sdwan'),
      'show full-configuration router static': fullTable('router static', 'enable'),
      'show full-configuration firewall address': fullTable('firewall address'),
      'show full-configuration firewall policy': fullTable('firewall policy', 'enable', '\n        set ippool disable'),
    }, 'FW-B');
    const field = page.getByLabel('Dán kết quả console');
    await field.fill(capture.replaceAll('in-sync', 'out-of-sync'));
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
    assert.match(await page.locator('.assistant-capture-heading + [role="alert"]').innerText(), /đồng bộ|sync/i);
    await field.fill(capture);
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
    await page.locator('.assistant-message--assistant').last().filter({ hasText: /Đối chiếu sau triển khai · FW-B/ }).waitFor();
    assert.match(await page.locator('.assistant-message--assistant').last().innerText(), /Thiết kế [a-f\d]{12} · \d+ trường khớp\.[\s\S]*port19 alive, port20 alive/);
    assert.deepEqual(await app.currentZip(), finished);
    await command('Đối chiếu sau triển khai FW-B');
    await field.fill(capture.replace('set nat enable', 'set nat disable'));
    await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
    await page.locator('.assistant-message--assistant').last().filter({ hasText: /1 trường đủ dữ liệu/ }).waitFor();
    assert.match(await app.send('Tạo CLI sửa phần lệch trên FW-B'), /Gói sửa FW-B · 1 trường/);
    assert.equal((await page.locator('[data-cli-file="01-sua-lech.cli"] pre').innerText()).trim(), 'config firewall policy\n    edit 77\n        set nat enable\n    next\nend');
    await page.getByRole('button', { name: 'Xem gói thiết kế' }).click();
  }
  await paste('FW-B', transcript.replaceAll('in-sync', 'out-of-sync'));
  assert.deepEqual(await app.currentZip(), {});
  await command('Xuất ZIP');
  assert.match(await page.locator('.assistant-console-status').innerText(), /sync|đồng bộ|trạng thái/i);
  assert.doesNotMatch(await page.locator('.assistant-chat-scroll').innerText(), /FG2KFTLAB0000002.*in-sync/);
  assert.equal(app.calls(), 1);
}

test('C06 | FGCP branch | Preview separate LACP bundles, edit WAN routes and release shared CLI for the observed Primary through chat',
  t => checkFgcpBranch(t, false));

test('C09 | FGCP SD-WAN | Copy dual ISP and zone policy CLI before Primary evidence, then compare the exported ZIP',
  t => checkFgcpBranch(t, true));

const sdwanEditingPlanning = project => [
  'Topology', `Project ${project}`, 'Node CORE-A C9300-24T 17.15.6', 'Node FW-A FG-201G 7.6.7 3704',
  'VLAN 20 USERS', 'VLAN 90 NATIVE', 'Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20,90 90',
  'IP FW-A 20 192.0.2.1/24', 'IP FW-A 90 198.51.100.1/24',
  'WAN FW-A port19 203.0.113.2/29 gateway 203.0.113.1', 'WAN FW-A port20 198.18.1.2/29 gateway 198.18.1.1',
  'SD-WAN FW-A INTERNET port19,port20 203.0.113.10,203.0.113.11 70',
  'Egress FW-A 77 20 HTTPS 198.18.3.20/32 INTERNET accept on',
].join('\n');

test('C13 | Traffic inquiry | Ask about a live preview, resume clarification and retain export and editing', async t => {
  const app = await session(t);
  await app.send(sdwanEditingPlanning('LOCAL-TRAFFIC-C13'));
  const original = await app.currentZip();
  const name = 'devices/FW-A/service/FW-A-services.cli';
  assert.match(original[name], /set dstintf "INTERNET"/);
  assert.match(await app.send('HTTPS từ VLAN USERS đến 198.18.3.20 đi qua đâu?'), /zone INTERNET[\s\S]*Cho phép theo policy 77/);
  assert.match(await app.send('Kiểm tra đường đi từ VLAN 20 tới 198.18.3.20'), /dùng dịch vụ nào/);
  await app.page.reload();
  assert.match(await app.send('HTTP'), /implicit deny/);
  assert.deepEqual(await app.currentZip(), original);
  await app.send('Đổi đích policy 77 trên FW-A thành 198.18.3.21');
  assert.match(await app.send('Kiểm tra HTTPS từ VLAN 20 tới 198.18.3.20'), /implicit deny/);
  assert.match(await app.send('Kiểm tra HTTPS từ VLAN 20 tới 198.18.3.21'), /Cho phép theo policy 77/);
  assert.match((await app.currentZip())[name], /set subnet 198\.18\.3\.21 255\.255\.255\.255/);
  assert.equal(app.calls(), 0);
});

test('C14 | Conversational traffic | Interpret reordered wording, remember the flow and compare a failed WAN', async t => {
  const question = '198.18.3.20 có nhận HTTPS từ VLAN USERS qua FW-A được không?';
  const proposal = { kind: 'flow', source: 'từ VLAN USERS', destination: '198.18.3.20', service: 'HTTPS', firewall: 'qua FW-A' };
  const app = await session(t, [proposal, { ...proposal, destination: '198.18.3.29' }]);
  const requests = [];
  app.page.on('request', request => {
    if (request.url().endsWith('/api/assistant/turn')) requests.push(JSON.parse(request.postData()));
  });
  await app.send(sdwanEditingPlanning('LOCAL-CONVERSATIONAL-TRAFFIC'));
  const original = await app.currentZip();
  assert.match(await app.send(question), /zone INTERNET[\s\S]*Cho phép theo policy 77/);
  await app.page.reload();
  assert.match(await app.send('Nếu đường chính mất thì sao?'), /port19 mất khả dụng[\s\S]*Phiên mới · port20 qua 198\.18\.1\.1 · SNAT 198\.18\.1\.2/);
  assert.match(await app.send('DNS thì sao?'), /DNS · VLAN 20 USERS[\s\S]*port19 mất khả dụng[\s\S]*implicit deny/);
  assert.match(await app.send(question), /chưa khớp/);
  assert.deepEqual(await app.currentZip(), original);
  assert.deepEqual(requests, Array.from({ length: 2 }, () => ({ messages: [{ role: 'user', content: question }], context: { trafficQuery: true } })));
});

test('C15 | Branch postcheck | Read the correct console, retain evidence summary and keep the design ZIP intact', async t => {
  const app = await session(t);
  await app.send(sdwanEditingPlanning('LOCAL-POSTCHECK-C15'));
  const original = await app.currentZip();
  const page = app.page;
  await page.getByLabel('Mô tả thiết kế mạng').fill('Đối chiếu sau triển khai FW-A');
  await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  const preview = page.locator('[data-cli-file="console-readonly.txt"] pre');
  const commands = (await preview.innerText()).trim().split('\n');
  assert.equal(commands[0], 'get system status');
  assert.ok(commands.includes('show full-configuration firewall policy'));
  const consoleInput = page.getByLabel('Dán kết quả console');
  await consoleInput.fill(branchVerificationTranscript(commands, {}, 'FW-B'));
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  assert.match(await page.locator('.assistant-capture-heading + [role="alert"]').innerText(), /cùng console FW-A/);
  const evidence = branchVerificationTranscript(commands).replace('set nat enable', 'set nat disable')
    .replace('Seq(1 port19): state(alive)', 'Seq(1 port19): state(dead)');
  await consoleInput.fill(evidence);
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  const latest = page.locator('.assistant-message--assistant').last();
  await latest.filter({ hasText: /Đối chiếu sau triển khai · FW-A/ }).waitFor();
  assert.match(await latest.innerText(), /firewall policy \/ 77 · nat · Thiết kế enable · Đọc được disable[\s\S]*port19 dead, port20 alive/);
  assert.doesNotMatch(await page.locator('.assistant-chat-scroll').innerText(), /FG201GLAB|Temporary fixture comment|Seq\(1 port19\)/);
  assert.deepEqual(await app.currentZip(), original);
  await page.reload();
  await page.locator('.assistant-message--assistant').last().filter({ hasText: /port19 dead, port20 alive/ }).waitFor();
  assert.deepEqual(await app.currentZip(), original);
  assert.equal(app.calls(), 0);
});

test('C16 | Branch repair | Generate, preview and export the exact changes and inverse from a saved postcheck', async t => {
  const app = await session(t);
  await app.send(sdwanEditingPlanning('LOCAL-REPAIR-C16'));
  const original = await app.currentZip();
  const page = app.page;
  await page.getByLabel('Mô tả thiết kế mạng').fill('Đối chiếu sau triển khai FW-A');
  await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  const commands = (await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText()).trim().split('\n');
  const captured = branchVerificationTranscript(commands).replace('set gateway 203.0.113.1', 'set gateway 203.0.113.3')
    .replace('set nat enable', 'set nat disable').replace('set priority-members 1 2', 'set priority-members 2 1');
  await page.getByLabel('Dán kết quả console').fill(captured);
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  await page.locator('.assistant-message--assistant').last().filter({ hasText: /3 trường đủ dữ liệu/ }).waitFor();
  await page.reload();
  assert.match(await app.send('Tạo CLI sửa phần lệch vừa đọc'), /Gói sửa FW-A · 3 trường/);
  const apply = await page.locator('[data-cli-file="01-sua-lech.cli"] pre').innerText();
  assert.match(apply, /set gateway 203\.0\.113\.1[\s\S]*set priority-members 1 2[\s\S]*set nat enable/);
  await page.getByLabel('Phần cấu hình', { exact: true }).selectOption('02-rollback.cli');
  const rollback = await page.locator('[data-cli-file="02-rollback.cli"] pre').innerText();
  assert.match(rollback, /set nat disable[\s\S]*set priority-members 2 1[\s\S]*set gateway 203\.0\.113\.3/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải gói sửa ZIP', exact: true }).click();
  const received = await download;
  assert.equal(received.suggestedFilename(), 'FW-A-repair.zip');
  const zip = unzipSync(await readFile(await received.path()));
  assert.equal(strFromU8(zip['01-sua-lech.cli']).trim(), apply.trim());
  assert.equal(strFromU8(zip['02-rollback.cli']).trim(), rollback.trim());
  assert.equal(strFromU8(zip['00-doi-chieu-truoc-khi-nap.txt']).trim(), commands.join('\n'));
  assert.match(strFromU8(zip['review.md']), /serial FG201GLAB0000001/);
  await page.getByRole('button', { name: 'Xem gói thiết kế' }).click();
  assert.deepEqual(await app.currentZip(), original);
  await app.send('Đổi đích policy 77 trên FW-A thành 198.18.3.21');
  assert.match(await app.send('Tạo CLI sửa phần lệch vừa đọc'), /Đọc hậu kiểm/);
  assert.equal(await page.getByRole('button', { name: 'Tải gói sửa ZIP' }).count(), 0);
  assert.equal(app.calls(), 0);
});

test('C17 | Catalyst postcheck | Verify a C1000 branch and repair access and allowed VLANs on the correct logical port', async t => {
  const app = await session(t);
  await app.send(catalystBranchTopology);
  await app.send('Tôi đã đối chiếu điều kiện topology');
  const original = await app.currentZip();
  assert.match(original['devices/ACCESS-A/02-interfaces.cli'], /interface Port-channel5[\s\S]*switchport trunk allowed vlan 20,90,99/);
  const page = app.page;
  await page.getByLabel('Mô tả thiết kế mạng').fill('Đối chiếu sau triển khai ACCESS-A');
  await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  const commands = (await page.locator('[data-cli-file="console-readonly.txt"] pre').innerText()).trim().split('\n');
  assert.ok(commands.includes('show interfaces switchport'));
  assert.ok(commands.includes('show lacp internal'));
  const consoleInput = page.getByLabel('Dán kết quả console');
  const captured = catalystBranchTranscript(commands, 'ACCESS-A', { access: '30', allowed: '20,90' });
  await consoleInput.fill(captured.replaceAll('ACCESS-A#', 'OTHER-A#'));
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  assert.match(await page.locator('.assistant-capture-heading + [role="alert"]').innerText(), /đúng console ACCESS-A/);
  await consoleInput.fill(captured);
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  const report = page.locator('.assistant-message--assistant').last().filter({ hasText: /2 trường đủ dữ liệu/ });
  assert.match(await report.innerText(), /Port-channel5 · in use · 2\/2 member bundled/);
  await page.reload();
  assert.match(await app.send('Tạo CLI sửa phần lệch vừa đọc'), /Gói sửa ACCESS-A · 2 trường/);
  const expected = 'configure terminal\ninterface Gi1/0/1\n switchport access vlan 20\n exit\ninterface Port-channel5\n switchport trunk allowed vlan 20,90,99\n exit\nend';
  assert.equal((await page.locator('[data-cli-file="01-sua-lech.cli"] pre').innerText()).trim(), expected);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải gói sửa ZIP', exact: true }).click();
  const received = await download;
  assert.equal(received.suggestedFilename(), 'ACCESS-A-repair.zip');
  const zip = unzipSync(await readFile(await received.path()));
  assert.equal(strFromU8(zip['01-sua-lech.cli']).trim(), expected);
  assert.match(strFromU8(zip['02-rollback.cli']), /interface Port-channel5\n switchport trunk allowed vlan 20,90\n[\s\S]*interface Gi1\/0\/1\n switchport access vlan 30/);
  await page.getByRole('button', { name: 'Xem gói thiết kế' }).click();
  assert.deepEqual(await app.currentZip(), original);
  assert.equal(app.calls(), 0);
});

test('C10 | SD-WAN edits | Hosted interpretation and short replies update the selected WAN, probes and zone after reload', async t => {
  const evidence = ['Đổi gateway WAN dự phòng', 'Đổi đích ping SD-WAN', 'Đặt port20 làm đường chính SD-WAN', 'Đổi tên zone SD-WAN thành EDGE-INET'];
  const app = await session(t, { message: 'Đã trích yêu cầu sửa hai đường WAN.', clarifications: [], assumptions: [],
    workspacePatch: {}, topologyPlan: { evidence } });
  const requests = [];
  app.page.on('request', request => {
    if (request.url().endsWith('/api/assistant/turn')) requests.push(JSON.parse(request.postData()));
  });
  await app.send(sdwanEditingPlanning('LOCAL-SDWAN-C10'));
  const original = await app.currentZip();
  const name = 'devices/FW-A/service/FW-A-services.cli';
  assert.match(original[name], /set interface "port19"[\s\S]*set interface "port20"/);
  const opening = 'Nhờ bạn cập nhật bản nháp này theo các mục sau: ' + evidence.join('. ') + '.';
  assert.match(await app.send(opening), /next-hop IPv4 mới cho WAN port20 trên FW-A/);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests[0]), /LOCAL-SDWAN-C10|198\.18\.1\.2|203\.0\.113\.10/);
  assert.deepEqual(await app.currentZip(), {});
  const conversation = await app.page.locator('#assistant-session').inputValue();
  assert.match(await app.send('198.18.2.1'), /đích ping mới cho SD-WAN trên FW-A/);
  await app.page.reload();
  await app.page.waitForFunction(id => document.querySelector('#assistant-session')?.value === id, conversation);
  assert.match(await app.send('203.0.113.12 và 203.0.113.13'), /port20.*gateway cùng subnet[\s\S]*next-hop IPv4 mới cho WAN port20/);
  assert.deepEqual(await app.currentZip(), {});
  await app.send('198.18.1.3');
  const updated = await app.currentZip();
  const cli = updated[name];
  assert.match(cli, /edit 1\s+set interface "port20"\s+set zone "EDGE-INET"\s+set gateway 198\.18\.1\.3[\s\S]*edit 2\s+set interface "port19"/);
  assert.match(cli, /set server "203\.0\.113\.12" "203\.0\.113\.13"[\s\S]*set sdwan-zone "EDGE-INET"[\s\S]*edit 77[\s\S]*set dstintf "EDGE-INET"[\s\S]*set nat enable/);
  assert.match(updated['devices/FW-A/service/06-Rollback.md'], /delete 77[\s\S]*delete 70[\s\S]*delete "EDGE-INET"/);
  assert.equal(updated['devices/CORE-A/02-interfaces.cli'], original['devices/CORE-A/02-interfaces.cli']);
  assert.equal(updated['devices/FW-A/02-interfaces.cli'], original['devices/FW-A/02-interfaces.cli']);
  assert.equal(app.calls(), 1);
});

test('C11 | Edit word order | A bounded DeepSeek retry grounds WAN, failover and policy edits and exports one verified ZIP', async t => {
  const edits = [
    { source: 'Trên FW-A, gateway của WAN dự phòng đổi sang 198.18.1.3', action: 'đổi', field: 'gateway', object: 'WAN dự phòng', device: 'Trên FW-A', value: '198.18.1.3' },
    { source: 'Ở FW-A, cho port20 làm đường chính trong SD-WAN', action: 'cho', field: 'làm đường chính', object: 'SD-WAN', device: 'Ở FW-A', value: 'port20' },
    { source: 'Với policy 77, đích đổi thành 198.18.3.25', action: 'đổi', field: 'đích', object: 'policy 77', value: '198.18.3.25' },
  ];
  const plain = 'Đổi tên zone SD-WAN thành EDGE-INET';
  const evidence = [...edits.map(edit => edit.source), plain];
  const bare = { message: 'Đã đọc yêu cầu sửa.', clarifications: [], assumptions: [], workspacePatch: {} };
  const app = await session(t, [
    { ...bare, topologyPlan: { evidence } },
    { ...bare, topologyPlan: { evidence: [plain], edits: edits.toReversed() } },
  ]);
  const requests = [];
  app.page.on('request', request => {
    if (request.url().endsWith('/api/assistant/turn')) requests.push(JSON.parse(request.postData()));
  });
  await app.send(sdwanEditingPlanning('LOCAL-SDWAN-C11'));
  const before = await app.currentZip();
  const order = evidence.join('. ') + '.';
  await app.send(order);
  const after = await app.currentZip();
  const cli = after['devices/FW-A/service/FW-A-services.cli'];
  assert.match(cli, /edit 1\s+set interface "port20"\s+set zone "EDGE-INET"\s+set gateway 198\.18\.1\.3[\s\S]*edit 2\s+set interface "port19"/);
  assert.match(cli, /set sdwan-zone "EDGE-INET"[\s\S]*set subnet 198\.18\.3\.25 255\.255\.255\.255[\s\S]*edit 77[\s\S]*set dstintf "EDGE-INET"/);
  assert.equal(after['devices/CORE-A/02-interfaces.cli'], before['devices/CORE-A/02-interfaces.cli']);
  assert.equal(app.calls(), 2);
  assert.deepEqual(requests.map(request => request.context), [{ topologyContext: { amendment: true } }, { topologyContext: { amendment: true, retryEvidence: true } }]);
  assert.doesNotMatch(JSON.stringify(requests), /LOCAL-SDWAN-C11|203\.0\.113\.10|Gi1\/0\/1/);
});

test('C12 | Create word order | A free-form Arista and FortiGate design asks for NAT and releases the scoped branch ZIP after review', async t => {
  const evidence = [
    'Switch CORE-A là CCS-720XP-24Y6 4.34.9.2M', 'Firewall FW-A là FG-201G FortiOS 7.6.7',
    'VLAN 20 tên USERS', 'VLAN 90 tên NATIVE', 'Gateway VLAN 20 trên FW-A là 192.0.2.1/24', 'Gateway VLAN 90 trên FW-A là 198.51.100.1/24',
  ];
  const link = { source: 'Trunk mang VLAN 20,90 native VLAN 90 chạy từ phía FW-A dùng cổng port9 sang bên CORE-A lấy cổng Ethernet1',
    a: 'FW-A dùng cổng port9', b: 'CORE-A lấy cổng Ethernet1', traffic: 'Trunk mang VLAN 20,90 native VLAN 90' };
  const egress = [
    { kind: 'wan', source: 'Cổng port19 trên FW-A dùng IP 203.0.113.2/29 cho WAN', device: 'trên FW-A', port: 'Cổng port19', address: 'IP 203.0.113.2/29' },
    { kind: 'route', source: 'Qua cổng port19 và next-hop 203.0.113.1, FW-A dùng route mặc định 70',
      device: 'FW-A', port: 'Qua cổng port19', gateway: 'next-hop 203.0.113.1', route: 'route mặc định 70' },
    { kind: 'policy', source: 'HTTPS tới 198.18.3.20 được cho phép từ VLAN 20 trên FW-A qua cổng port19, policy 77',
      device: 'trên FW-A', port: 'qua cổng port19', decision: 'cho phép', vlan: 'từ VLAN 20', service: 'HTTPS', destination: 'tới 198.18.3.20', id: 'policy 77' },
  ];
  const app = await session(t, { message: 'Đã đọc cấu hình chi nhánh.', clarifications: [], assumptions: [], workspacePatch: {},
    topologyPlan: { evidence, links: [link], egress: egress.toReversed() } });
  assert.match(await app.send([...evidence, link.source, ...egress.map(item => item.source)].join('. ')), /FW-A policy 77.*Bật hay tắt NAT/);
  assert.deepEqual(await app.currentZip(), {});
  const id = await app.page.locator('#assistant-session').inputValue();
  await app.page.reload();
  await app.page.waitForFunction(value => document.querySelector('#assistant-session')?.value === value, id);
  await app.send('tắt');
  const service = 'devices/FW-A/service/FW-A-services.cli';
  assert.match(await app.page.locator(`[data-cli-file="${service}"] pre`).innerText(), /edit 70[\s\S]*set gateway 203\.0\.113\.1[\s\S]*edit 77[\s\S]*set nat disable/);
  assert.equal(cliFiles(await app.currentZip()).length, 0);
  await app.send('Tôi đã đối chiếu điều kiện topology');
  const files = await app.currentZip();
  assert.match(files['devices/CORE-A/02-interfaces.cli'], /interface Ethernet1[\s\S]*switchport trunk allowed vlan 20,90/);
  assert.match(files[service], /set srcintf "USERS"\s+set dstintf "port19"[\s\S]*set service "HTTPS"[\s\S]*set nat disable/);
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
