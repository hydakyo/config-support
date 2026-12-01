import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
  await context.close();
  console.log('Assistant E2E passed: chat patch, copyable HA preview, local persistence, and no external browser request.');
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
