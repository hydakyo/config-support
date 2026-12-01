import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { chromium } from 'playwright-core';

const candidates = [
  process.env.BROWSER_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
let executablePath;
for (const path of candidates) if (await access(path).then(() => true, () => false)) { executablePath = path; break; }
if (!executablePath) throw new Error('Set BROWSER_PATH to a local Chrome, Edge or Chromium executable.');

const indexHtml = await readFile(resolve('dist/index.html'));
let submitted;
const server = createServer(async (request, response) => {
  if (request.url === '/api/assistant/turn' && request.method === 'POST') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    submitted = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    if (submitted.messages.at(-1).content.includes('hai switch')) {
      response.end(JSON.stringify({ plan: {
        message: 'Đã lập mẫu Access.', clarifications: [], assumptions: [], workspacePatch: {},
        switchBatchPatch: { template: { name: 'Access', managementVlanId: '20',
          device: { vendor: 'cisco', model: 'C1000-24T-4G-L', version: '15.2(7)E14' },
          platform: { vlans: '20,USERS', ports: '1-12,access,20' } },
          devices: [{ hostname: 'SW-01', managementCidr: '192.0.2.11/24' }, { hostname: 'SW-02', managementCidr: '192.0.2.12/24' }] },
      } }));
      return;
    }
    response.end(JSON.stringify({ plan: {
      message: 'Đã dựng thiết kế FortiGate HA theo catalog.', clarifications: [], assumptions: [],
      workspacePatch: {
        device: { vendor: 'fortinet', model: 'FG-200F', version: '7.6.7', build: '3704', hostname: 'FW-A' },
        profile: 'standard',
        deployment: { kind: 'fortigate-ha', peerHostname: 'FW-B', groupName: 'DC-HA', groupId: '10',
          heartbeat1: 'ha', heartbeat2: 'port16', lacpSecondary: 'enable' },
        aggregates: [{ name: 'ABCXYZ', members: ['port1', 'port2'], mode: 'active', alias: '', cidr: '' }],
        vlans: [{ name: 'USERS', parent: 'ABCXYZ', vlanId: '20', alias: 'Users', cidr: '10.1.1.1/24' }],
      },
    } }));
    return;
  }
  if (request.url === '/' || request.url === '/index.html') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(indexHtml);
    return;
  }
  response.writeHead(404).end();
});

await new Promise((resolveListen, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolveListen);
});
const address = server.address();
const url = `http://127.0.0.1:${address.port}/`;
const browser = await chromium.launch({ executablePath });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const requests = [];
  page.on('request', (item) => { if (/^https?:/.test(item.url())) requests.push(item.url()); });
  await page.goto(url);
  await page.getByRole('heading', { name: 'Thiết kế mạng, nhận CLI ngay', exact: true }).waitFor();
  async function send(text) {
    await page.getByLabel('Mô tả thiết kế mạng').fill(text);
    await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.assistant-composer textarea').disabled);
  }
  assert.equal(await page.locator('.cli-filename').count(), 0);
  assert.equal(await page.getByText('FortiGate 201G', { exact: false }).count(), 0, 'a blank conversation has no default identity');
  const design = 'FortiGate 200F, FortiOS 7.6.7 build 3704, hostname FW-A. HA Active/Passive, peer FW-B, group DC-HA ID 10, heartbeat ha và port16. LACP ABCXYZ dùng port1+port2. VLAN20 USERS IP 10.1.1.1/24, baseline khuyến nghị.';
  await page.getByLabel('Mô tả thiết kế mạng').fill(design);
  await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  await page.getByText('Đã dựng thiết kế FortiGate HA theo catalog.', { exact: true }).waitFor();

  const files = await page.locator('.cli-filename').allTextContents();
  for (const name of ['01-ha-node-a.md', '02-ha-node-b.md', '02-interfaces.cli']) assert.ok(files.includes(name), name);
  const nodeA = page.locator('.cli-commands').filter({ hasText: '01-ha-node-a.md' });
  const interfaces = page.locator('.cli-commands').filter({ hasText: '02-interfaces.cli' });
  assert.equal(await nodeA.getByRole('button', { name: /Sao chép/u }).first().isEnabled(), true);
  assert.equal(await interfaces.getByRole('button', { name: /Sao chép/u }).first().isEnabled(), true);
  assert.match(await interfaces.locator('pre').innerText(), /ABCXYZ[\s\S]*10\.1\.1\.1/);
  assert.ok(!requests.some((request) => new URL(request).hostname !== '127.0.0.1'), 'the UI makes no external request in this mocked run');
  assert.equal(submitted.messages.at(-1).content, design);
  assert.ok(submitted.context.catalogCandidates.some((entry) => entry.model === 'FG-200F'));

  await page.waitForTimeout(650);
  await page.reload();
  await page.getByText(design, { exact: true }).waitFor();
  await page.getByText('Đã dựng thiết kế FortiGate HA theo catalog.', { exact: true }).waitFor();
  assert.ok((await page.locator('.cli-filename').allTextContents()).includes('02-interfaces.cli'), 'the design and preview survive reload');
  const haDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải gói review ZIP' }).click();
  const archive = unzipSync(await readFile(await (await haDownload).path()));
  assert.ok(!Object.hasOwn(archive, '02-interfaces.cli'), 'HA shared output remains review-gated');
  await send('Tạo hai switch C1000-24T-4G-L 15.2(7)E14, VLAN 20 USERS, cổng 1-12 access VLAN 20. SW-01 192.0.2.11/24, SW-02 192.0.2.12/24.');
  await page.getByLabel('Thiết bị xem trước').selectOption({ label: 'SW-02 · 192.0.2.12/24' });
  assert.match(await page.locator('.assistant-preview pre').allTextContents().then(parts => parts.join('\n')), /192\.0\.2\.12/);
  const lastOnline = submitted;
  await send('Tạo baseline FortiGate 201G, FortiOS 7.6.7, hostname FW-BACK.');
  assert.equal(await page.getByLabel('Thiết bị xem trước').count(), 0);
  assert.match(await page.locator('.assistant-preview pre').first().innerText(), /FW-BACK/);
  assert.equal(submitted, lastOnline, 'recognized baseline handled locally after a batch');
  await send('Chuyển sang FG-9999X, tạo cụm HA.');
  assert.equal(await page.locator('.cli-filename').count(), 0, 'prior CLI is hidden when a new target is rejected');
  assert.match(await page.locator('.assistant-message').last().innerText(), /SKU|catalog/i);
  await page.getByRole('button', { name: 'Cuộc trò chuyện mới', exact: true }).click();
  await page.goto(new URL('../dist/index.html', import.meta.url).href);
  const beforeOffline = requests.length;
  await send('Tạo baseline FortiGate 201G, múi giờ Việt Nam, timeout 10 phút, NTP 192.0.2.10.');
  assert.match(await page.locator('.assistant-message').last().innerText(), /phiên bản nào/);
  await page.reload();
  await page.getByText(/đang chạy phiên bản nào/).waitFor();
  await send('7.6.7');
  assert.match(await page.locator('.assistant-message').last().innerText(), /hostname nào/);
  await send('FW-LAB');
  const baselineCli = page.locator('[data-cli-file="01-baseline.cli"] pre').first();
  assert.match(await baselineCli.innerText(), /set admintimeout 10/);
  assert.match(await baselineCli.innerText(), /192\.0\.2\.10/);
  await send('Thêm VLAN 20 tên USERS trên port19, IP 192.0.2.1/24.');
  await send('Đổi timeout 15 phút');
  assert.match(await baselineCli.innerText(), /set admintimeout 15/);
  assert.match(await page.locator('[data-cli-file="02-interfaces.cli"] pre').innerText(), /USERS/);
  const baselineDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải gói review ZIP' }).click();
  const baselineArchive = unzipSync(await readFile(await (await baselineDownload).path()));
  assert.match(strFromU8(baselineArchive['01-baseline.cli']), /set admintimeout 15/);
  const snippet = ['config system global', 'set admintimeout 9', 'end'].join('\n');
  await send(snippet);
  assert.match(await baselineCli.innerText(), /set admintimeout 9/);
  assert.ok(!(await page.locator('.assistant-message').allTextContents()).some(message => message.includes('config system global')));
  await page.getByLabel('Mô tả thiết kế mạng').fill('config system global\nset unknown-option unrecorded-value\nend');
  await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  await page.getByRole('alert').waitFor();
  assert.match(await baselineCli.innerText(), /set admintimeout 9/);
  await page.getByRole('button', { name: 'Cuộc trò chuyện mới', exact: true }).click();
  await send('Tạo baseline C1000-24T-4G-L, 15.2(7)E14, hostname SW-LAB');
  assert.match(await page.locator('[data-cli-file="01-baseline.cli"] pre').innerText(), /hostname SW-LAB/i);
  assert.equal(requests.length, beforeOffline, 'file mode makes zero HTTP requests');
  await context.close();
  console.log('Assistant E2E passed: local offline multi-turn baseline, VLAN and ZIP, persistence, single/batch routing, HA gates and wrong-target handling.');
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
