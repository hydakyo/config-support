import assert from 'node:assert/strict';
import { access, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { chromium } from 'playwright-core';
import { devices } from '../src/catalog.ts';
import { deviceTarget } from '../src/deviceIdentity.ts';
import { serializeWorkspaceDraft } from '../src/draft.ts';
import { newBatchDevice, newSwitchTemplate } from '../src/switchFleet.ts';
import { serializeSwitchBatchDraft } from '../src/switchFleetDraft.ts';
import { switchInputFormat, switchVlanLine } from '../src/switchInput.ts';

const paths = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
const executablePath = (await Promise.all(paths.map(async (path) => await access(path).then(() => path, () => undefined)))).find(Boolean);
if (!executablePath) throw new Error('Set BROWSER_PATH to a local Chrome, Edge or Chromium executable.');
const screenshots = process.env.BATCH_SCREENSHOT_DIR ?? resolve(tmpdir(), 'config-support-batch-e2e');
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({ executablePath });
let page;
try {
  const context = await browser.newContext({ offline: true, acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = []; const requests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => { if (/^https?:/i.test(request.url())) requests.push(request.url()); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value) => { window.lastCopied = value; } } });
  });
  const cli = (file) => page.locator(`[data-cli-file="${file}"] pre`).first();
  const back = () => page.getByRole('button', { name: 'Về bảng', exact: true }).click();
  const step = (name) => page.getByRole('navigation').getByRole('button', { name: new RegExp(name) }).click();
  const waitForReady = (count) => page.waitForFunction((count) => document.querySelectorAll('.batch-status.ready').length === count, count);
  const assertViewport = async () => {
    const fit = await page.evaluate(() => {
      const footer = document.querySelector('.step-footer').getBoundingClientRect();
      const preview = document.querySelector('.preview').getBoundingClientRect();
      return { horizontal: document.documentElement.scrollWidth <= innerWidth,
        vertical: document.documentElement.scrollHeight <= innerHeight, footer: footer.bottom <= innerHeight,
        preview: preview.bottom <= innerHeight, formWidth: document.querySelector('.step-panel').getBoundingClientRect().width,
        previewWidth: preview.width };
    });
    assert.ok(fit.horizontal && fit.vertical && fit.footer && fit.preview, JSON.stringify(fit));
    assert.ok(Math.abs(fit.formWidth / (fit.formWidth + fit.previewWidth) - 5 / 7) < .01);
  };
  async function confirmFactory() {
    await page.getByRole('button', { name: 'Xác nhận xuất xưởng', exact: true }).click();
    await page.getByRole('dialog').getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Xác nhận cho nhóm đã chọn', exact: true }).click();
  }
  async function download(button) {
    const event = page.waitForEvent('download'); await button.click();
    const file = await event; assert.equal(await file.failure(), null); return readFile(await file.path());
  }
  async function openBatch(text) {
    await page.getByLabel('Bản nháp đợt cấu hình', { exact: true }).setInputFiles({ name: 'batch.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.getByRole('dialog', { name: 'Mở đợt cấu hình', exact: true }).getByRole('button', { name: 'Mở đợt', exact: true }).click();
  }

  await page.goto(pathToFileURL(resolve('dist/index.html')).href);
  await page.getByRole('button', { name: 'Trình soạn chi tiết', exact: true }).click();
  await page.getByRole('navigation').waitFor();
  await page.getByLabel('Hostname', { exact: true }).fill('solo-preserved');
  await page.getByRole('button', { name: 'Hàng loạt', exact: true }).click();
  await page.getByRole('button', { name: 'Tạo mẫu đầu tiên', exact: true }).click();
  await page.getByLabel('Tên mẫu', { exact: true }).fill('Access C1000');
  await page.getByLabel('Model switch', { exact: true }).selectOption('cisco/C1000-24T-4G-L');
  await page.getByRole('button', { name: 'Tạo và sửa mẫu', exact: true }).click();
  assert.equal(await page.getByRole('navigation').getByRole('button').count(), 2);
  await page.getByLabel('DNS IPv4', { exact: true }).fill('192.0.2.53');
  await step('Interfaces');
  await page.getByLabel('VLAN và SVI', { exact: true }).fill('99,MGMT\n20,USERS');
  await page.getByLabel('Cổng access hoặc trunk', { exact: true }).fill('1-12,access,20');
  await page.getByLabel('VLAN quản trị của mẫu', { exact: true }).selectOption('99');
  assert.equal(await page.locator('.preview pre').count(), 0, 'template has no synthetic CLI');
  assert.doesNotMatch(await page.locator('body').innerText(), /template-validation/);
  await back();
  await page.getByRole('button', { name: 'Thêm switch', exact: true }).click();
  await page.getByLabel('Số switch', { exact: true }).fill('3');
  await page.getByLabel('Tiền tố hostname', { exact: true }).fill('sw-');
  await page.getByLabel('IP/CIDR bắt đầu', { exact: true }).fill('192.0.2.10/24');
  await page.getByLabel('IP loại trừ', { exact: true }).fill('192.0.2.11');
  await page.getByRole('button', { name: 'Thêm 3 switch', exact: true }).click();
  assert.equal(await page.getByLabel('Hostname switch 1', { exact: true }).inputValue(), 'sw-001');
  assert.equal(await page.getByLabel('IP quản trị switch 2', { exact: true }).inputValue(), '192.0.2.12/24');
  await page.waitForFunction(() => document.querySelectorAll('.batch-status.pending').length === 3);
  assert.match(await cli('01-baseline.cli').innerText(), /sw-001/);
  assert.match(await cli('02-interfaces.cli').innerText(), /192\.0\.2\.10/);
  const baseline = await cli('01-baseline.cli').textContent();
  await page.locator('[data-cli-file="01-baseline.cli"]').getByRole('button', { name: 'Sao chép CLI', exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopied), baseline);
  await page.getByLabel('Hostname switch 2', { exact: true }).focus();
  assert.match(await cli('01-baseline.cli').innerText(), /sw-002/);
  await confirmFactory(); await waitForReady(3);
  await assertViewport();

  await page.getByLabel('Chi tiết switch 2', { exact: true }).click();
  await step('Baseline');
  await page.getByLabel('DNS IPv4', { exact: true }).fill('198.51.100.53');
  await back();
  await page.getByLabel('Sửa mẫu của switch 1', { exact: true }).click();
  await page.getByLabel('DNS IPv4', { exact: true }).fill('192.0.2.54');
  await back(); await waitForReady(3);
  await page.getByLabel('Hostname switch 1', { exact: true }).focus();
  assert.match(await cli('01-baseline.cli').innerText(), /192\.0\.2\.54/);
  await page.getByLabel('Hostname switch 2', { exact: true }).focus();
  assert.match(await cli('01-baseline.cli').innerText(), /198\.51\.100\.53/);
  await page.getByLabel('Chi tiết switch 2', { exact: true }).click();
  await step('Baseline');
  await page.getByRole('button', { name: 'Đã chỉnh riêng · Dùng mẫu', exact: true }).click();
  assert.equal(await page.getByLabel('DNS IPv4', { exact: true }).inputValue(), '192.0.2.54');
  await step('Interfaces');
  await page.getByLabel('Cổng access hoặc trunk', { exact: true }).fill('1-30,access,20');
  assert.equal(await cli('02-interfaces.cli').count(), 0, 'bad model port range removes network CLI');
  await page.getByLabel('Cổng access hoặc trunk', { exact: true }).fill('1-2,access,20');
  assert.ok(await page.getByRole('button', { name: 'Interfaces đã chỉnh riêng · Dùng mẫu', exact: true }).isVisible());
  assert.match(await cli('02-interfaces.cli').innerText(), /interface Gi1\/0\/2/);
  await page.getByRole('button', { name: 'Interfaces đã chỉnh riêng · Dùng mẫu', exact: true }).click();
  assert.equal(await page.getByLabel('Cổng access hoặc trunk', { exact: true }).inputValue(), '1-12,access,20');
  await back(); await confirmFactory(); await waitForReady(3);
  await page.getByLabel('Chọn switch 2', { exact: true }).uncheck();
  const zipped = unzipSync(await download(page.getByRole('button', { name: 'Xuất 2 switch · ZIP', exact: true })));
  const manifest = JSON.parse(strFromU8(zipped['manifest.json']));
  assert.deepEqual(manifest.devices.map(({ hostname }) => hostname), ['sw-001', 'sw-003']);
  assert.ok(!Object.keys(zipped).some((name) => name.startsWith('devices/sw-002/')));
  assert.match(strFromU8(zipped['devices/sw-001/02-interfaces.cli']), /192\.0\.2\.10/);
  assert.match(strFromU8(zipped['devices/sw-003/02-interfaces.cli']), /192\.0\.2\.13/);
  await page.getByLabel('Hostname switch 3', { exact: true }).fill('SW-001');
  assert.ok(await page.getByRole('button', { name: 'Xuất 2 switch · ZIP', exact: true }).isDisabled());
  assert.equal(await cli('01-baseline.cli').count(), 0, 'duplicate selected hostname cannot be copied');
  await page.getByLabel('Chi tiết switch 3', { exact: true }).click();
  await step('Review');
  assert.equal(await page.locator('.preview [data-cli-file]').count(), 0, 'detailed review uses the same batch collision checks');
  await page.locator('.preview').getByRole('button', { name: /Đi tới/ }).first().click();
  assert.ok(await page.getByLabel('Hostname switch 3', { exact: true }).evaluate((element) => element === document.activeElement));
  await page.getByLabel('Hostname switch 3', { exact: true }).fill('sw-003');
  await page.getByLabel('Tên đợt cấu hình', { exact: true }).fill('Access deployment');
  const saved = await download(page.getByRole('button', { name: 'Lưu đợt', exact: true }));
  const savedJson = JSON.parse(saved.toString('utf8'));
  assert.ok(savedJson.batch.devices.every(({ reviews }) => reviews === undefined));
  await openBatch(saved.toString('utf8'));
  await page.waitForFunction(() => document.querySelectorAll('.batch-status.pending').length === 3);
  assert.equal(await page.getByLabel('Chọn switch 2', { exact: true }).isChecked(), false);
  await page.getByRole('button', { name: 'Một thiết bị', exact: true }).click();
  assert.equal(await page.getByLabel('Hostname', { exact: true }).inputValue(), 'solo-preserved');
  await page.getByRole('button', { name: 'Hàng loạt', exact: true }).click();
  assert.equal(await page.getByLabel('Hostname switch 1', { exact: true }).inputValue(), 'sw-001');
  // Import an existing single draft as another template and edit pasted rows in-place.
  const imported = devices.find(({ model }) => model === 'JL724A');
  const single = serializeWorkspaceDraft({ project: { device: { ...deviceTarget(imported), hostname: 'old-switch' },
    profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [],
    platform: { vlans: '99 MGMT', factoryReviewed: 'yes' } }, values: {} });
  await page.getByLabel('Bản nháp switch làm mẫu', { exact: true }).setInputFiles({ name: 'single.json', mimeType: 'application/json', buffer: Buffer.from(single) });
  await page.getByLabel('Tên mẫu', { exact: true }).fill('Imported Aruba');
  await page.getByRole('button', { name: 'Tạo và sửa mẫu', exact: true }).click();
  assert.equal(await page.getByLabel('Tên mẫu', { exact: true }).inputValue(), 'Imported Aruba');
  assert.equal(await page.locator('.preview pre').count(), 0);
  await back();
  await page.getByRole('button', { name: 'Dán danh sách', exact: true }).click();
  await page.getByLabel('Bảng thiết bị', { exact: true }).fill('Hostname\tMẫu\tIP/CIDR\nbad host\tAccess C1000\t192.0.2.');
  await page.getByRole('button', { name: 'Thêm danh sách', exact: true }).click();
  assert.equal(await page.getByLabel('Hostname switch 4', { exact: true }).inputValue(), 'bad host');
  assert.equal(await page.getByLabel('IP quản trị switch 4', { exact: true }).inputValue(), '192.0.2.');
  await page.getByLabel('Chọn các switch đang hiển thị', { exact: true }).check();
  await page.getByLabel('Chọn các switch đang hiển thị', { exact: true }).uncheck();
  await page.getByLabel('Chọn switch 4', { exact: true }).check();
  await page.getByRole('button', { name: 'Xóa dòng đã chọn', exact: true }).click();
  assert.equal(await page.locator('.batch-table tbody tr').count(), 3);
  await page.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
  assert.equal(await page.getByLabel('Hostname switch 4', { exact: true }).inputValue(), 'bad host');

  // Exercise 100 devices with independent vendor templates and a bounded ZIP.
  const models = ['C1000-24T-4G-L', 'JL724A', 'EX4100-24T'];
  const templates = models.map((model, index) => {
    const device = devices.find((entry) => entry.model === model); assert.ok(device, model);
    return { ...newSwitchTemplate(`Template ${index + 1}`, { project: {
      device: { ...deviceTarget(device), hostname: '' }, profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [],
      platform: { vlans: switchVlanLine(switchInputFormat(device.os), { id: '99', name: 'MGMT' }) },
    }, values: {} }), managementVlanId: '99' };
  });
  const fleet = { name: '100 switches', templates, devices: Array.from({ length: 100 }, (_, index) =>
    newBatchDevice(templates[index % 3].id, `edge-${String(index + 1).padStart(3, '0')}`, `198.51.100.${index + 1}/24`)) };
  await openBatch(serializeSwitchBatchDraft(fleet));
  await page.waitForFunction(() => document.querySelectorAll('.batch-status.checking').length === 0);
  assert.equal(await page.locator('.batch-table tbody tr').count(), 100);
  assert.ok(await page.getByRole('button', { name: 'Thêm switch', exact: true }).isDisabled());
  await confirmFactory(); await waitForReady(100);
  await page.getByLabel('Hostname switch 100', { exact: true }).focus();
  await page.getByLabel('Hostname switch 1', { exact: true }).focus();
  assert.ok(await page.getByLabel('Hostname switch 1', { exact: true }).evaluate((element) =>
    element.getBoundingClientRect().top >= document.querySelector('.batch-table th').getBoundingClientRect().bottom), 'focused input is not hidden by sticky headings');
  await page.screenshot({ path: resolve(screenshots, 'batch-desktop.png') });
  await assertViewport();
  const separator = page.getByRole('separator', { name: 'Độ rộng phần cấu hình', exact: true });
  await separator.focus(); await separator.press('ArrowLeft');
  assert.equal(await separator.getAttribute('aria-valuenow'), '69');
  await separator.press('Enter');
  assert.equal(await separator.getAttribute('aria-valuenow'), '71');
  await page.getByLabel('Hostname switch 100', { exact: true }).focus();
  assert.match(await cli('01-baseline.cli').innerText(), /edge-100/);
  const hundred = unzipSync(await download(page.getByRole('button', { name: 'Xuất 100 switch · ZIP', exact: true })));
  assert.equal(JSON.parse(strFromU8(hundred['manifest.json'])).devices.length, 100);
  assert.match(strFromU8(hundred['devices/edge-100/02-interfaces.cli']), /198\.51\.100\.100/);
  assert.match(strFromU8(hundred['devices/edge-002/02-interfaces.cli']), /198\.51\.100\.2/);
  assert.match(strFromU8(hundred['devices/edge-003/02-interfaces.cli']), /198\.51\.100\.3/);
  // A mutation during asynchronous validation must never download a stale snapshot.
  let staleDownloads = 0; const countDownload = () => staleDownloads++;
  page.on('download', countDownload);
  await page.getByRole('button', { name: 'Xuất 100 switch · ZIP', exact: true }).click();
  await page.getByLabel('Hostname switch 1', { exact: true }).fill('edge-new');
  await page.waitForFunction(() => !document.body.innerText.includes('Hủy xuất'));
  assert.equal(staleDownloads, 0);
  page.off('download', countDownload);
  await confirmFactory(); await waitForReady(100);
  await page.getByRole('button', { name: 'Xuất 100 switch · ZIP', exact: true }).click();
  await page.getByRole('button', { name: 'Hủy xuất', exact: true }).click();
  await page.waitForFunction(() => !document.body.innerText.includes('Hủy xuất'));

  await page.setViewportSize({ width: 1366, height: 768 }); await assertViewport();
  await page.screenshot({ path: resolve(screenshots, 'batch-laptop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', { name: 'Dán danh sách', exact: true }).click();
  await page.getByLabel('Bảng thiết bị', { exact: true }).fill('Hostname\tMẫu\tIP/CIDR\nsw-over\tTemplate 1\t203.0.113.1/24');
  await page.getByRole('button', { name: 'Thêm danh sách', exact: true }).click();
  assert.match(await page.getByRole('dialog').innerText(), /tối đa 100/);
  await page.keyboard.press('Escape');
  assert.ok(await page.getByRole('button', { name: 'Dán danh sách', exact: true }).evaluate((element) => element === document.activeElement));
  await page.screenshot({ path: resolve(screenshots, 'batch-mobile.png') });
  assert.deepEqual(requests, [], 'offline build made no HTTP requests');
  assert.deepEqual(errors, [], 'no browser runtime errors');
  console.log('PASS: batch template editing, live inheritance, individual resets, per-device CLI copy, factory confirmations, selected ZIP, draft recovery, 100 mixed switches, stale export cancellation, keyboard split and responsive layout.');
  console.log(`Screenshots: ${screenshots}`);
} catch (error) {
  if (page) await page.screenshot({ path: resolve(screenshots, 'failure.png') }).catch(() => undefined);
  throw error;
} finally { await browser.close(); }
