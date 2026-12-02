import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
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
const serialA = 'FG2KFTLAB0000001';
const serialB = 'FG2KFTLAB0000002';
const fgcpCapture = [
  'FW-A (Primary) # get system status', 'Version: FortiGate-200F v7.6.7,build3704,260101 (GA.M)',
  `Serial-Number: ${serialA}`, 'Hostname: FW-A', 'Operation Mode: NAT', 'Current virtual domain: root',
  'Virtual domains status: 1 in NAT mode, 0 in TP mode', 'Virtual domain configuration: disable', 'Current HA mode: a-p, primary',
  'FW-A (Primary) # get system ha status', 'HA Health Status: OK', 'Model: FortiGate-200F', 'Mode: HA A-P',
  'Group Name: DC-HA', 'Group ID: 10', 'ses_pickup: enable', 'override: disable', 'Configuration Status:',
  `  ${serialA}(updated 1 second ago): in-sync`, `  ${serialB}(updated 1 second ago): in-sync`, 'HBDEV stats:',
  ...[serialA, serialB].flatMap(serial => [`  ${serial}(updated 1 second ago):`, '    ha: physical/1000full, up', '    port16: physical/1000full, up']),
  'number of member: 2', `FW-A, ${serialA}, HA cluster index = 0`, `FW-B, ${serialB}, HA cluster index = 1`,
  'number of vcluster: 1', 'vcluster 1: work 169.254.0.1', `Primary: ${serialA}, HA operating index = 0`,
  `Secondary: ${serialB}, HA operating index = 1`, 'FW-A (Primary) #',
].join('\n');
let submitted;
let accountScope = 'a'.repeat(64);
let expiredSession = false;
let signedOut = false;
let loginPosts = 0;
const server = createServer(async (request, response) => {
  if (request.url === '/api/assistant/session') {
    if (signedOut) {
      response.writeHead(401).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ scope: accountScope }));
    return;
  }
  if (request.url === '/mock-login' && request.method === 'POST') {
    loginPosts++;
    response.writeHead(401).end();
    return;
  }
  if (request.url === '/api/assistant/turn' && request.method === 'POST') {
    if (expiredSession) {
      response.writeHead(307, { location: '/mock-login' }).end();
      return;
    }
    assert.equal(request.headers['x-assistant-session'], accountScope);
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
  assert.equal(await page.getByRole('link', { name: 'Đăng xuất', exact: true }).getAttribute('href'), '/cdn-cgi/access/logout');
  await page.getByRole('heading', { name: /^Thiết kế mạng, nhận CLI ngay/ }).waitFor();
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
  const firstAccount = accountScope;
  accountScope = 'b'.repeat(64);
  const otherTab = await context.newPage();
  await otherTab.goto(url);
  await otherTab.getByRole('button', { name: 'Cuộc trò chuyện mới' }).waitFor();
  await otherTab.waitForFunction(() => !document.querySelector('#assistant-session').disabled);
  assert.equal(await otherTab.getByText(design, { exact: true }).count(), 0);
  await page.getByRole('heading', { name: 'Đăng nhập Network Config Assistant' }).waitFor();
  await otherTab.close();
  accountScope = firstAccount;
  await page.reload();
  await page.getByText(design, { exact: true }).waitFor();
  const haDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải gói review ZIP' }).click();
  const archive = unzipSync(await readFile(await (await haDownload).path()));
  assert.ok(!Object.hasOwn(archive, '02-interfaces.cli'), 'HA shared output remains review-gated');
  const callsBeforeReview = requests.filter(item => item.endsWith('/api/assistant/turn')).length;
  await send('xem CLI node B');
  await page.locator('[data-cli-file="02-ha-node-b.md"]').waitFor();
  await send('xác minh Primary');
  const embedded = page.getByRole('region', { name: 'Biểu mẫu rà soát' });
  await embedded.getByLabel('Kết quả trạng thái FGCP', { exact: true }).waitFor();
  await embedded.locator('form').filter({ has: page.getByLabel('Kết quả trạng thái FGCP', { exact: true }) })
    .getByRole('button', { name: 'Dán kết quả qua chat', exact: true }).click();
  const composer = page.getByLabel('Dán kết quả console', { exact: true });
  await composer.fill(fgcpCapture.replace('Group ID: 10', 'Group ID: 99'));
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  await page.locator('.assistant-composer [role=alert]').waitFor();
  await composer.fill(fgcpCapture);
  await page.getByRole('button', { name: 'Đọc kết quả', exact: true }).click();
  await page.getByText('Đã đối chiếu kết quả console trên máy.', { exact: true }).waitFor();
  await embedded.getByText('Primary FW-A', { exact: true }).waitFor();
  assert.equal(requests.filter(item => item.endsWith('/api/assistant/turn')).length, callsBeforeReview, 'review sample and view commands stay local');
  assert.equal(await page.locator('.assistant-message').filter({ hasText: serialA }).count(), 0, 'serial is absent from chat history');
  const reviewedDownload = page.waitForEvent('download');
  await send('xuất gói ZIP');
  const reviewed = unzipSync(await readFile(await (await reviewedDownload).path()));
  assert.ok(Object.hasOwn(reviewed, '03-ha-cluster-baseline.cli'), 'verified Primary unlocks the shared HA baseline');
  await send('Tạo hai switch C1000-24T-4G-L 15.2(7)E14, VLAN 20 USERS, cổng 1-12 access VLAN 20. SW-01 192.0.2.11/24, SW-02 192.0.2.12/24.');
  await page.getByLabel('Thiết bị xem trước').selectOption({ label: 'SW-02 · 192.0.2.12/24' });
  assert.match(await page.locator('.assistant-preview pre').allTextContents().then(parts => parts.join('\n')), /192\.0\.2\.12/);
  await page.getByRole('button', { name: 'Rà soát', exact: true }).click();
  const factory = embedded.getByLabel('Xác nhận cổng Catalyst 1000', { exact: true });
  await factory.selectOption('yes');
  await page.getByRole('button', { name: 'CLI', exact: true }).click();
  await page.getByLabel('Thiết bị xem trước').selectOption({ label: 'SW-01 · 192.0.2.11/24' });
  await page.getByRole('button', { name: 'Rà soát', exact: true }).click();
  assert.notEqual(await factory.inputValue(), 'yes', 'confirming SW-02 does not also confirm SW-01');
  await page.getByRole('button', { name: 'CLI', exact: true }).click();
  await page.getByLabel('Thiết bị xem trước').selectOption({ label: 'SW-02 · 192.0.2.12/24' });
  await page.getByRole('button', { name: 'Rà soát', exact: true }).click();
  assert.equal(await factory.inputValue(), 'yes', 'SW-02 keeps its own confirmation');
  const lastOnline = submitted;
  await send('Tạo baseline FortiGate 201G, FortiOS 7.6.7, hostname FW-BACK.');
  assert.equal(await page.getByLabel('Thiết bị xem trước').count(), 0);
  assert.match(await page.locator('.assistant-preview pre').first().innerText(), /FW-BACK/);
  assert.equal(submitted, lastOnline, 'recognized baseline handled locally after a batch');
  await send('Chuyển sang FG-9999X, tạo cụm HA.');
  assert.equal(await page.locator('.cli-filename').count(), 0, 'prior CLI is hidden when a new target is rejected');
  assert.match(await page.locator('.assistant-message').last().innerText(), /SKU|catalog/i);
  await page.getByRole('button', { name: 'Cuộc trò chuyện mới', exact: true }).click();
  expiredSession = true;
  await page.getByLabel('Mô tả thiết kế mạng').fill(design);
  await page.getByRole('button', { name: 'Tạo / cập nhật CLI', exact: true }).click();
  await page.getByText(/Tải lại trang để đăng nhập lại/).waitFor();
  await page.getByRole('heading', { name: 'Đăng nhập Network Config Assistant' }).waitFor();
  assert.equal(await page.getByLabel('Mô tả thiết kế mạng').count(), 0, 'an expired session must lock the previous workspace');
  assert.equal(loginPosts, 0, 'an Access redirect must never receive the conversation POST body');
  signedOut = true;
  await page.reload();
  await page.getByRole('alert').filter({ hasText: /đăng nhập lại/ }).waitFor();
  assert.equal(await page.getByLabel('Mô tả thiết kế mạng').count(), 0, 'the hosted UI stays locked on a 401');
  await page.goto(new URL('../dist/index.html', import.meta.url).href);
  assert.equal(await page.getByRole('link', { name: 'Đăng xuất' }).count(), 0);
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
  // Work orders run locally from the same chat entry, including when served online.
  signedOut = false;
  expiredSession = false;
  await page.goto(url);
  await page.getByRole('button', {name:'Cuộc trò chuyện mới',exact:true}).click();
  const lastHosted = submitted;
  const fileInput = page.getByLabel('Tệp cấu hình và planning');
  const archiveFromDelivery = async () => {
    const completed = page.waitForEvent('download');
    await page.getByRole('button',{name:'Tải gói kỹ thuật ZIP'}).click();
    return unzipSync(await readFile(await (await completed).path()));
  };
  await fileInput.setInputFiles({name:'running-config.cfg',mimeType:'text/plain',
    buffer:Buffer.from('config system global\nset hostname "FW-HQ"\nset admintimeout 5\nend')});
  await send('Đổi timeout 10 phút cho FortiGate 201G chạy FortiOS 7.6.7 theo running-config đính kèm');
  const change = await archiveFromDelivery();
  assert.match(strFromU8(change['01-FW-HQ-delta.cli']), /set admintimeout 10/);
  assert.match(strFromU8(change['06-FW-HQ-rollback.cli']), /set admintimeout 5/);
  await send('Đổi timeout 12 phút');
  assert.match(strFromU8((await archiveFromDelivery())['01-FW-HQ-delta.cli']), /set admintimeout 12/);
  await page.reload();
  for (const [name, minutes, prompt, report] of [
    ['after.cfg', 12, 'Kiểm tra sau thay đổi', '09-after-verification.md'],
    ['post-rollback.cfg', 5, 'Kiểm tra sau rollback', '09-rollback-verification.md'],
  ]) {
    await fileInput.setInputFiles({ name, mimeType: 'text/plain',
      buffer: Buffer.from('config system global\nset hostname "FW-HQ"\nset admintimeout ' + minutes + '\nend') });
    await send(prompt);
    const readback = await archiveFromDelivery();
    assert.deepEqual(Object.keys(readback), [report]);
    const result = strFromU8(readback[report]);
    assert.match(result, /ĐẠT · 1\/1/);
    assert.match(result, /SHA-256 · [a-f0-9]{64}/);
    assert.ok(result.includes('yêu cầu ' + minutes + ' · quan sát ' + minutes));
  }
  await page.getByRole('button',{name:'Kết thúc tác vụ cục bộ'}).click();
  await send('Lưu baseline BANK@1 [project]\nDự án BANK\nFG-201G FortiOS 7.6.7 hostname FW-HQ\nTimeout 10 phút\nKhóa idleMinutes');
  assert.match(await page.locator('.assistant-message').last().innerText(),/Đã lưu BANK@1/);
  await send('Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-DR\nDự án BANK\nDùng baseline dự án');
  assert.match(strFromU8((await archiveFromDelivery())['01-baseline.cli']),/set admintimeout 10/);
  await send('Thiết bị mới FG-201G FortiOS 7.6.7 hostname FW-DR\nDự án BANK\nDùng baseline dự án\nĐổi timeout 15 phút');
  assert.match(await page.locator('.assistant-message').last().innerText(),/bị khóa/);
  assert.equal(await page.getByRole('button',{name:'Tải gói kỹ thuật ZIP'}).count(),0);
  await page.getByRole('button',{name:'Kết thúc tác vụ cục bộ'}).click();

  const zip = entries => Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([k,v])=>[k,strToU8(v)]))));
  const nodes=[['hostname','model','firmware'],['CORE-A','C9300-24T','17.15.6'],['FW-A','FG-201G','7.6.7']];
  const sheet=nodes.map((row,r)=>'<row>'+row.map((v,c)=>'<c t="inlineStr" r="'+String.fromCharCode(65+c)+(r+1)+'"><is><t>'+v+'</t></is></c>').join('')+'</row>').join('');
  const planning = zip({
    'xl/workbook.xml':'<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Devices" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData>'+sheet+'</sheetData></worksheet>'
  });
  const rows=['Topology','VLAN 20 USERS','VLAN 90 NATIVE','Link L1 CORE-A Gi1/0/1 FW-A port9 trunk 20,90 90','IP FW-A 20 192.0.2.1/24','IP FW-A 90 198.51.100.1/24','Path CORE-A FW-A 20'];
  const lld=zip({'word/document.xml':'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+rows.map(v=>'<w:p><w:r><w:t>'+v+'</w:t></w:r></w:p>').join('')+'</w:body></w:document>'});
  await fileInput.setInputFiles([{name:'ip-planning.xlsx',mimeType:'application/octet-stream',buffer:planning},{name:'lld.docx',mimeType:'application/octet-stream',buffer:lld}]);
  await send('Tạo cấu hình theo file đính kèm');
  const topology=await archiveFromDelivery();
  assert.ok(topology['devices/CORE-A/02-interfaces.cli'] && topology['devices/FW-A/02-interfaces.cli']);
  await send('Thêm VLAN 200 tên SERVER vào link L1');
  const revised=await archiveFromDelivery();
  assert.match(strFromU8(revised['devices/CORE-A/02-interfaces.cli']),/200/);
  assert.match(strFromU8(revised['devices/FW-A/02-interfaces.cli']),/set vlanid 200/);
  await page.reload();
  await page.getByRole('button',{name:'Tải gói kỹ thuật ZIP'}).waitFor();
  assert.equal(submitted,lastHosted,'local attachments, project baseline and topology never invoke hosted planning');
  await context.close();
  console.log('Assistant E2E passed: local offline multi-turn baseline, VLAN and ZIP, persistence, single/batch routing, HA gates wrong-target handling, brownfield delta, rollback and post-change snapshot verification, locked saved baseline, XLSX/DOCX topology and scoped VLAN updates.');
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
