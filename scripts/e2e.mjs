import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { chromium } from "playwright-core";
import { readWorkspaceDraft, serializeDraft } from "../src/draft.ts";
import { generate } from "../src/generate.ts";
import { planLiveInterfaces } from "../src/liveInterfaceDesign.ts";
import { pic0VcCapture } from "../tests/fixtures/pic0VirtualChassis.ts";
import { huaweiStackRingCapture } from "../tests/fixtures/huaweiStack.ts";
import {
  joined as joinedSvlCapture, serialA as svlSerialA, serialB as svlSerialB, standalone as standaloneSvlCapture,
  svlxJoined, svlxStandalone,
} from "../tests/fixtures/ciscoStackwiseVirtual.ts";

const candidates = [
  process.env.BROWSER_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
let executablePath;
for (const path of candidates) {
  if (await access(path).then(() => true, () => false)) {
    executablePath = path;
    break;
  }
}
if (!executablePath) throw new Error("Set BROWSER_PATH to a local Chrome, Edge or Chromium executable.");

const appPath = resolve("dist/index.html");
await access(appPath);
const browser = await chromium.launch({ executablePath });
try {
  const context = await browser.newContext({ acceptDownloads: true, offline: true, viewport: { width: 1320, height: 900 } });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  const openDetailedWizard = async (targetPage = page) => {
    await targetPage.getByRole("button", { name: "Trình soạn chi tiết", exact: true }).click();
    await targetPage.getByRole("navigation").waitFor();
  };
  await page.goto(pathToFileURL(appPath).href);
  await openDetailedWizard();
  const step = async (name) => {
    await page.getByRole("navigation").getByRole("button", { name }).click();
    await page.waitForFunction(() => document.activeElement === document.querySelector(".step-content > h2"));
  };
  async function openPortSelection(targetPage) {
    const closedEditor = targetPage.locator(".forti-single-editor:not([open]) > summary");
    if (await closedEditor.isVisible()) await closedEditor.click();
  }
  async function acceptDeviceChange(targetPage = page) {
    const deviceChangeDialog = targetPage.getByRole("dialog", { name: "Đổi thiết bị", exact: true });
    if (await deviceChangeDialog.isVisible()) {
      await deviceChangeDialog.getByRole("button", { name: "Chuyển thiết bị", exact: true }).click();
    }
  }
  const deviceChangeDialog = page.getByRole("dialog", { name: "Đổi thiết bị", exact: true });
  const confirmDeviceChange = deviceChangeDialog.getByRole("button", { name: "Chuyển thiết bị", exact: true });
  async function selectDevice(locator, value) {
    if (!(await locator.isVisible())) {
      const browse = locator.locator('xpath=ancestor::details[contains(@class, "device-catalog-browse")]');
      if (await browse.count()) await browse.locator("summary").click();
    }
    await locator.selectOption(value);
    await acceptDeviceChange(locator.page());
  }
  const reviewChecks = page.locator(".review-checks");
  const reviewIssue = (name) => reviewChecks.getByRole("button", { name });
  const expectFocus = (id) => page.waitForFunction((id) => document.activeElement?.id === id, id);
  const downloadButton = (name) => page.getByRole("button", { name: `Tải ${name}`, exact: true });
  const viewFileButton = (name) => page.getByRole("button", { name: `Xem tệp ${name}`, exact: true });

  // Observe clipboard writes without replacing the operator's system clipboard.
  async function captureClipboard(targetPage = page) {
    await targetPage.evaluate(() => {
      window.lastCopiedText = undefined;
      window.rejectCopy = false;
      window.legacyCopyAvailable = false;
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        async writeText(text) {
          if (window.rejectCopy) throw new DOMException("Clipboard denied by test", "NotAllowedError");
          window.lastCopiedText = text;
        },
      } });
      document.execCommand = (command) => {
        if (command !== "copy" || !window.legacyCopyAvailable) return false;
        const clipboardData = new DataTransfer();
        const event = new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(event);
        if (!event.defaultPrevented) return false;
        window.lastCopiedText = clipboardData.getData("text/plain");
        return true;
      };
    });
  }

  async function download(name) {
    const button = downloadButton(name);
    assert.equal(await button.count(), 1, `Missing download ${name}`);
    if (!await button.isEnabled()) assert.fail(`Download ${name} is disabled. ${(await reviewChecks.allInnerTexts()).join(' ')}`);
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    assert.equal(download.suggestedFilename(), name);
    assert.equal(await download.failure(), null);
    return readFile(await download.path(), "utf8");
  }

  async function downloadBundle(name) {
    const button = page.getByRole("button", { name: "Tải gói ZIP", exact: true });
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    assert.equal(download.suggestedFilename(), name);
    assert.equal(await download.failure(), null);
    const files = unzipSync(await readFile(await download.path()));
    return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, strFromU8(bytes)]));
  }

  async function saveDraft(name) {
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Lưu bản nháp", exact: true }).click()]);
    assert.equal(file.suggestedFilename(), name);
    assert.equal(await file.failure(), null);
    return readFile(await file.path());
  }

  const draftInput = page.getByLabel("Tệp bản nháp JSON", { exact: true });
  const draftDialog = page.getByRole("dialog", { name: "Mở bản nháp" });
  const stageDraft = async (buffer, name = "lab-draft.json") => {
    await draftInput.setInputFiles({ name, mimeType: "application/json", buffer });
    await draftDialog.waitFor();
  };
  const openDraft = async () => {
    await draftDialog.getByRole("button", { name: "Dùng bản nháp này", exact: true }).click();
    await page.waitForFunction(() => document.activeElement === document.querySelector(".step-content > h2"));
  };

  function draftDesign(bytes) {
    const { project, values } = readWorkspaceDraft(bytes.toString("utf8"));
    return planLiveInterfaces(project, generate(project), values).project;
  }

  const sampleSwitchVlans = [
    { type: "VLAN", id: "20", name: "USERS" },
    { type: "VLAN", id: "30", name: "VOICE" },
  ];
  async function openSwitchEditor() {
    const summary = page.locator("#field-liveSwitchRows");
    const editor = summary.locator("xpath=..");
    if (!await editor.evaluate((details) => details.open)) await summary.click();
    const group = (number, type) => editor.getByRole("group", { name: `Mục ${number} · ${type}`, exact: true });
    async function add(type) {
      const label = type === "Cổng" ? "cổng" : type;
      const rows = editor.locator("[data-design-row]");
      const index = await rows.count();
      await editor.getByRole("button", { name: `Thêm dòng ${label}`, exact: true }).click();
      return rows.nth(index);
    }
    return { editor, group, add };
  }

  async function enterSwitchRows(rows, { paired = true, fortilink = false } = {}) {
    const parts = await openSwitchEditor();
    const firstPortLabel = paired ? fortilink ? "Cổng switch A" : "Cổng peer A" : "Cổng hoặc dải cổng";
    const secondPortLabel = fortilink ? "Cổng switch B" : "Cổng peer B";
    for (const row of rows) {
      const entry = await parts.add(row.type);
      const field = (name) => entry.getByLabel(name, { exact: true });
      if (row.type === "VLAN") {
        await field("VLAN ID").fill(row.id);
        await field("Tên VLAN").fill(row.name);
        continue;
      }
      if (row.portsA !== undefined) await field(firstPortLabel).fill(row.portsA);
      if (paired && row.portsB !== undefined) await field(secondPortLabel).fill(row.portsB);
      if (row.type === "LACP") {
        await entry.getByLabel(/^(?:ID|Tên) nhóm LACP$/u).fill(row.id);
        const mode = field("Chế độ LACP");
        if (await mode.isEnabled()) await mode.selectOption(row.lacpMode ?? "active");
      }
      if (row.mode !== undefined) await field("Mode").selectOption(row.mode);
      if (row.vlan !== undefined) await field("VLAN chính").selectOption(row.vlan);
      if (row.tagged) {
        for (const id of [row.tagged].flat()) await entry.getByRole("checkbox", { name: new RegExp("^" + id + " · ") }).check();
      }
      if (row.nativeTagged) await field("Native tagged").selectOption("tagged");
    }
    assert.equal(await parts.editor.getByRole("button", { name: /Áp dụng|Thêm vào cấu hình|Kiểm tra và thêm cấu hình/ }).count(), 0);
    return parts;
  }

  async function golden(name) {
    return (await readFile(new URL(`../tests/fixtures/${name}.cli`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  }

  const hostname = page.getByLabel("Hostname");
  await page.getByRole("complementary", { name: "Xem trước cấu hình", exact: true })
    .getByRole("button", { name: "Nhập hostname", exact: true }).click();
  await expectFocus("field-device.hostname");
  assert.equal(await hostname.getAttribute("aria-invalid"), "false");
  for (const width of [1920, 1320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    const [form, cli] = await Promise.all([page.locator(".step-panel").boundingBox(), page.locator(".preview").boundingBox()]);
    assert.ok(Math.abs(form.width / cli.width - 5 / 2) < 0.02 && form.y === cli.y);
    assert.ok(form.width + cli.width > width * 0.91);
    assert.ok(form.y + form.height <= 900 && cli.y + cli.height <= 900);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight), false);
  }
  await page.setViewportSize({ width: 1320, height: 900 });
  const workspaceDivider = page.getByRole("separator", { name: "Độ rộng phần cấu hình", exact: true });
  await workspaceDivider.press("ArrowLeft");
  assert.equal(await workspaceDivider.getAttribute("aria-valuenow"), "69");
  await workspaceDivider.press("Home");
  assert.equal(await workspaceDivider.getAttribute("aria-valuenow"), "20");
  await workspaceDivider.press("End");
  assert.equal(await workspaceDivider.getAttribute("aria-valuenow"), "80");
  await workspaceDivider.press("Enter");
  const grip = await workspaceDivider.locator("span").boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 8);
  await page.mouse.down();
  await page.mouse.move(grip.x - 180, grip.y + 8, { steps: 8 });
  await page.mouse.up();
  const draggedShare = await workspaceDivider.getAttribute("aria-valuenow");
  assert.ok(Number(draggedShare) < 60);
  await step(/Review & Export/);
  assert.equal(await workspaceDivider.getAttribute("aria-valuenow"), draggedShare);
  await workspaceDivider.dblclick();
  assert.equal(await workspaceDivider.getAttribute("aria-valuenow"), "71");
  assert.equal(await downloadButton("01-baseline.cli").isDisabled(), true);
  await reviewIssue(/Nhập hostname/).press("Enter");
  await expectFocus("field-device.hostname");
  assert.equal(await hostname.getAttribute("aria-invalid"), "true");
  await hostname.fill("lab-fgt-01");
  const acceptedPaste = await hostname.evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "another\nhost");
    return input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  assert.equal(acceptedPaste, false);
  assert.equal(await hostname.inputValue(), "lab-fgt-01");
  await page.locator(".step-footer").getByRole("button", { name: "Đến Review", exact: true }).press("Enter");
  await page.getByRole("heading", { name: "Review & Export", exact: true }).waitFor();
  await page.getByText("lab-fgt-01 · FG-201G · 7.6.7 build 3704", { exact: true }).waitFor();
  assert.equal(await download("01-baseline.cli"), await golden("hostname-only"));
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);
  assert.equal(await reviewChecks.count(), 0);
  assert.match(await download("review-checklist.md"), /Interfaces được bỏ qua/);
  const preflight = await download("00-preflight-readonly.txt");
  assert.equal(preflight, "get system status\n");
  const bundle = await downloadBundle("lab-fgt-01-review.zip");
  assert.deepEqual(Object.keys(bundle).sort(), ["00-preflight-readonly.txt", "01-baseline.cli", "review-checklist.md"]);
  assert.equal(bundle["00-preflight-readonly.txt"], preflight);
  assert.equal(bundle["01-baseline.cli"], await golden("hostname-only"));
  assert.equal(bundle["review-checklist.md"], await download("review-checklist.md"));

  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 390, height: 844 });
  await narrow.goto(pathToFileURL(appPath).href);
  await openDetailedWizard(narrow);
  await captureClipboard(narrow);
  const narrowHostname = narrow.getByLabel("Hostname", { exact: true });
  await narrowHostname.fill("lab-mobile-preview");
  const previewShortcut = narrow.getByRole("link", { name: "Đến phần xem trước CLI" });
  await previewShortcut.press("Enter");
  await narrow.waitForFunction(() => document.activeElement?.id === "cli-preview-heading");
  const narrowPreview = narrow.getByRole("complementary", { name: "Xem trước cấu hình" });
  assert.match(await narrowPreview.getByLabel("CLI 01-baseline.cli", { exact: true }).textContent(), /lab-mobile-preview/);
  await narrowPreview.getByRole("button", { name: "Sao chép CLI", exact: true }).click();
  assert.equal(await narrow.evaluate(() => window.lastCopiedText),
    await narrowPreview.getByLabel("CLI 01-baseline.cli", { exact: true }).textContent());
  await narrowPreview.getByRole("button", { name: "Trở về biểu mẫu" }).press("Enter");
  assert.equal(await narrowHostname.evaluate((input) => input === document.activeElement), true);
  await narrowHostname.fill("fg-mobile-edited");
  await narrow.getByRole("navigation").getByRole("button", { name: /Review & Export/ }).click();
  await previewShortcut.click();
  await narrowPreview.getByRole("button", { name: "Checklist", exact: true }).click();
  await narrowPreview.getByRole("button", { name: "Trở về Review" }).click();
  await narrow.waitForFunction(() => document.activeElement?.id === "step-heading");
  await previewShortcut.press("Enter");
  assert.match(await narrowPreview.getByLabel("CLI 01-baseline.cli", { exact: true }).textContent(), /fg-mobile-edited/);
  await narrow.getByRole("navigation").getByRole("button", { name: /Thiết bị/ }).click();
  assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const catalogSearch = narrow.getByRole("searchbox", { name: "Tìm model", exact: true });
  const catalogModel = narrow.getByLabel("Model", { exact: true });
  const catalogFilter = narrow.getByLabel("Lọc theo kiểu triển khai", { exact: true });
  const selectedTopology = narrow.getByLabel("Kiểu triển khai", { exact: true });
  const replaceCatalogDevice = narrow.getByRole("dialog", { name: "Đổi thiết bị" });
  const acceptCatalogChange = async () => {
    if (await replaceCatalogDevice.isVisible()) await replaceCatalogDevice.getByRole("button", { name: "Chuyển thiết bị", exact: true }).click();
  };
  const currentBaseline = narrowPreview.getByLabel("CLI 01-baseline.cli", { exact: true });
  const originalBaseline = await currentBaseline.textContent();
  assert.equal(await catalogFilter.inputValue(), "");
  await catalogFilter.selectOption("cisco-stackwise");
  assert.equal(await catalogModel.locator('option[value="cisco/C9300-24T"]').count(), 1);
  assert.equal(await catalogModel.locator('option[value*="C1000-"]').count(), 0);
  await catalogSearch.fill("Cisco C1xxx");
  assert.equal(await catalogModel.locator('option[value^="cisco/"]').count(), 0);
  assert.equal(await catalogModel.inputValue(), "FG-201G");
  assert.equal(await currentBaseline.textContent(), originalBaseline);
  await catalogSearch.fill("");
  await catalogFilter.selectOption("fortilink-managed");
  await catalogSearch.fill("fg60f");
  await catalogModel.selectOption("FG-60F");
  await acceptCatalogChange();
  assert.equal(await narrow.getByLabel("Firmware", { exact: true }).inputValue(), "7.6.8");
  assert.equal(await selectedTopology.inputValue(), "standalone");
  assert.equal(await selectedTopology.locator('option[value="fortilink-managed"]').isEnabled(), true);
  await catalogFilter.selectOption("");
  await catalogSearch.fill("Cisco C1xxx");
  assert.equal(await catalogModel.inputValue(), "FG-60F");
  assert.ok(await catalogModel.locator('optgroup[label="Cisco · Catalyst C1000"] option').count() > 1);
  await catalogSearch.fill("c1000fe48p");
  await catalogSearch.press("Enter");
  await acceptCatalogChange();
  assert.equal(await narrow.getByLabel("Vendor", { exact: true }).inputValue(), "cisco");
  assert.equal(await catalogModel.inputValue(), "C1000FE-48P-4G-L");
  assert.equal(await narrow.getByLabel("Hệ điều hành", { exact: true }).inputValue(), "IOS");
  await narrow.getByRole("navigation").getByRole("button", { name: /Baseline/ }).click();
  await narrow.getByLabel("DNS IPv4", { exact: true }).fill("192.0.2.53");
  await narrow.getByRole("navigation").getByRole("button", { name: /Thiết bị/ }).click();
  await catalogFilter.selectOption("san-dual");
  await catalogSearch.fill("brocade G720");
  await catalogModel.selectOption("brocade/G720");
  await replaceCatalogDevice.getByRole("button", { name: "Hủy", exact: true }).click();
  assert.equal(await catalogModel.inputValue(), "C1000FE-48P-4G-L");
  assert.equal(await catalogFilter.inputValue(), "san-dual");
  assert.equal(await selectedTopology.inputValue(), "standalone");
  assert.match(await narrowPreview.getByLabel("CLI 01-baseline.cli", { exact: true }).textContent(), /ip name-server 192\.0\.2\.53/);
  await catalogSearch.press("Enter");
  await replaceCatalogDevice.getByRole("button", { name: "Chuyển thiết bị", exact: true }).click();
  assert.equal(await narrow.getByLabel("Vendor", { exact: true }).inputValue(), "brocade");
  assert.equal(await catalogModel.inputValue(), "G720");
  assert.equal(await selectedTopology.inputValue(), "single");
  assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await narrow.reload();
  await openDetailedWizard(narrow);
  await catalogModel.selectOption("FG-90G");
  await acceptCatalogChange();
  const catalogFirmware = narrow.getByLabel("Firmware", { exact: true });
  const catalogRevision = narrow.getByLabel("Revision phần cứng", { exact: true });
  await catalogFirmware.selectOption("7.6.7");
  await catalogRevision.selectOption("Rev2");
  await catalogFilter.selectOption("fortigate-ha");
  await catalogSearch.fill("fg90g");
  assert.equal(await catalogFirmware.inputValue(), "7.6.7");
  assert.equal(await catalogRevision.inputValue(), "Rev2");
  await catalogSearch.press("Enter");
  assert.equal(await catalogModel.inputValue(), "FG-90G");
  assert.equal(await catalogFirmware.inputValue(), "7.6.8");
  assert.equal(await catalogRevision.inputValue(), "Rev2");
  assert.equal(await selectedTopology.inputValue(), "standalone");
  await selectedTopology.selectOption("fortigate-ha");
  await catalogSearch.fill("fg91g");
  await catalogSearch.press("Enter");
  await replaceCatalogDevice.getByRole("button", { name: "Chuyển thiết bị", exact: true }).click();
  assert.equal(await catalogModel.inputValue(), "FG-91G");
  assert.equal(await catalogFirmware.inputValue(), "7.6.8");
  assert.equal(await catalogRevision.inputValue(), "");
  await catalogRevision.selectOption("Rev1");
  if (await replaceCatalogDevice.isVisible()) {
    await replaceCatalogDevice.getByRole("button", { name: "Chuyển thiết bị", exact: true }).click();
  }
  assert.equal(await selectedTopology.inputValue(), "fortigate-ha");
  assert.equal(await selectedTopology.locator('option[value="fortigate-ha"]').isEnabled(), true);
  await narrow.reload();
  await openDetailedWizard(narrow);
  await catalogFilter.selectOption("cisco-stackwise");
  await catalogSearch.fill("C9300-24T");
  await catalogModel.selectOption("cisco/C9300-24T");
  await acceptCatalogChange();
  await selectedTopology.selectOption("cisco-stackwise");
  await catalogFilter.selectOption("nexus-vpc");
  await catalogSearch.fill("N9K-C93180YC-EX");
  await catalogModel.selectOption("N9K-C93180YC-EX");
  await replaceCatalogDevice.getByRole("button", { name: "Chuyển thiết bị", exact: true }).click();
  assert.equal(await catalogModel.inputValue(), "N9K-C93180YC-EX");
  assert.equal(await selectedTopology.inputValue(), "standalone");
  assert.equal(await selectedTopology.locator('option[value="nexus-vpc"]').isEnabled(), true);
  await narrow.close();

  // A VRP form uses the same live editor with independent GE and 10GE port numbering.
  const vrpPage = await context.newPage();
  try {
    vrpPage.on("request", (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    vrpPage.on("pageerror", (error) => errors.push(error.message));
    await vrpPage.goto(pathToFileURL(appPath).href);
    await openDetailedWizard(vrpPage);
    await vrpPage.getByText("Duyệt theo hãng và hệ điều hành", { exact: true }).click();
    await vrpPage.getByLabel("Vendor", { exact: true }).selectOption("huawei");
    await acceptDeviceChange(vrpPage);
    const vrpIdentity = vrpPage.locator(".device-identity");
    await vrpIdentity.getByText("Nhận diện thiết bị từ CLI", { exact: true }).click();
    await vrpIdentity.getByLabel("Kết quả lệnh nhận diện", { exact: true }).fill([
      "<lab-huawei> display version", "Huawei YunShan OS", "Version 1.24.1.1 (S5700 V600R024C10)",
      "HUAWEI CloudEngine S5735-L-V2 uptime is 0 day, 2 hours, 30 minutes",
      "S5735-L48T4XE-A-V2(Master) 1 : uptime is 0 day, 2 hours, 30 minutes",
      "3.Board Type : S5735-L48T4XE-A-V2", "<lab-huawei>",
    ].join("\n"));
    assert.equal(await vrpIdentity.getByRole("button", { name: "Đọc kết quả CLI", exact: true }).count(), 0);
    await vrpIdentity.getByRole("button", { name: "Dùng thiết bị này", exact: true }).click();
    assert.equal(await vrpPage.getByLabel("Model", { exact: true }).inputValue(), "S5735-L48T4XE-A-V2");
    assert.equal(await vrpPage.getByLabel("Firmware", { exact: true }).inputValue(), "V600R024C10");
    await vrpPage.getByLabel("Hostname", { exact: true }).fill("lab-huawei");
    const vrpStep = (name) => vrpPage.getByRole("navigation").getByRole("button", { name }).click();
    const vrpPreview = vrpPage.getByRole("complementary", { name: "Xem trước cấu hình", exact: true });
    assert.match(await vrpPreview.getByLabel("CLI 01-baseline.cli", { exact: true }).textContent(), /sysname lab-huawei/);

    await vrpStep(/Interfaces/);
    const editor = vrpPage.locator(".switch-tool");
    const addVrpRow = async (type) => {
      const rows = editor.locator("[data-design-row]");
      const next = await rows.count();
      await editor.getByRole("button", { name: `Thêm dòng ${type}`, exact: true }).click();
      return rows.nth(next);
    };
    for (const { id, name } of sampleSwitchVlans) {
      const vlan = await addVrpRow("VLAN");
      await vlan.getByLabel("VLAN ID", { exact: true }).fill(id);
      await vlan.getByLabel("Tên VLAN", { exact: true }).fill(name);
    }
    const access = await addVrpRow("cổng");
    const range = access.getByLabel("Cổng hoặc dải cổng", { exact: true });
    await access.getByLabel("VLAN chính", { exact: true }).selectOption("20");
    await range.fill("GE1/0/1-48");
    const lag = await addVrpRow("LACP");
    await lag.getByLabel("ID nhóm LACP", { exact: true }).fill("10");
    await lag.getByLabel("Cổng hoặc dải cổng", { exact: true }).fill("10GE1/0/1-2");
    await lag.getByLabel("Mode", { exact: true }).selectOption("trunk");
    await lag.getByLabel("VLAN chính", { exact: true }).selectOption("20");
    await lag.getByRole("checkbox", { name: /^30 · / }).check();
    const networkName = "02-interfaces.cli";
    const networkPreview = vrpPreview.getByRole("region", { name: networkName, exact: true });
    const cli = networkPreview.getByLabel(`CLI ${networkName}`, { exact: true });
    await cli.waitFor();
    assert.match(await cli.textContent(), /GE1\/0\/48/i);
    assert.match(await cli.textContent(), /Eth-Trunk\s*10[\s\S]*mode lacp-static/i);
    assert.match(await cli.textContent(), /10GE\s*1\/0\/2/i);
    await range.fill("GE1/0/1-49");
    await cli.waitFor({ state: "detached" });
    await editor.locator(".switch-feedback").filter({ hasText: /GE1\/0\/49/ }).waitFor();
    await range.fill("GE1/0/1-48");
    await cli.waitFor();
    assert.equal(await editor.getByRole("button", { name: /Áp dụng/ }).count(), 0);

    await vrpPage.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        async writeText(text) { window.lastCopiedText = text; },
      } });
    });
    const previewText = await cli.textContent();
    await networkPreview.getByRole("button", { name: "Sao chép CLI", exact: true }).press("Enter");
    await networkPreview.getByText("Đã sao chép.", { exact: true }).waitFor();
    assert.equal(await vrpPage.evaluate(() => window.lastCopiedText), previewText);
    await vrpPage.setViewportSize({ width: 390, height: 844 });
    assert.equal(await vrpPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

    await vrpStep(/Review & Export/);
    const exportNetwork = vrpPage.getByRole("button", { name: `Tải ${networkName}`, exact: true });
    assert.ok(!await exportNetwork.count() || !await exportNetwork.isEnabled());
    await vrpStep(/Interfaces/);
    await vrpPage.locator('[id="field-platform.factoryReviewed"]').selectOption("yes");
    await vrpStep(/Review & Export/);
    await networkPreview.getByText(/giữ cáp dữ liệu rời/i).waitFor();
    const [vrpDownload] = await Promise.all([vrpPage.waitForEvent("download"), exportNetwork.click()]);
    assert.equal(vrpDownload.suggestedFilename(), networkName);
    assert.equal(await readFile(await vrpDownload.path(), "utf8"), previewText);

    await vrpPage.setViewportSize({ width: 1320, height: 900 });
    await vrpStep(/Thiết bị/);
    await vrpPage.getByLabel("Kiểu triển khai", { exact: true }).selectOption("huawei-stack");
    await vrpStep(/Interfaces/);
    const cabling = vrpPage.getByRole("region", { name: "Bảng đấu cáp Huawei iStack" });
    assert.match(await cabling.innerText(), /STACK-01\s+10G\[STACK\] 5\s+10G\[STACK\] 6[\s\S]*STACK-02\s+10G\[STACK\] 6\s+10G\[STACK\] 5/);
    for (const { id, name } of sampleSwitchVlans) {
      const vlan = await addVrpRow("VLAN");
      await vlan.getByLabel("VLAN ID", { exact: true }).fill(id);
      await vlan.getByLabel("Tên VLAN", { exact: true }).fill(name);
    }
    const secondMember = await addVrpRow("cổng");
    const secondRange = secondMember.getByLabel("Cổng hoặc dải cổng", { exact: true });
    await secondMember.getByLabel("VLAN chính", { exact: true }).selectOption("20");
    await secondRange.fill("GE2/0/1-24");
    const stackLag = await addVrpRow("LACP");
    const stackMembers = stackLag.getByLabel("Cổng hoặc dải cổng", { exact: true });
    await stackLag.getByLabel("ID nhóm LACP", { exact: true }).fill("10");
    await stackMembers.fill("10GE1/0/1+10GE2/0/5");
    await stackLag.getByLabel("Mode", { exact: true }).selectOption("trunk");
    await stackLag.getByLabel("VLAN chính", { exact: true }).selectOption("20");
    await stackLag.getByRole("checkbox", { name: /^30 · / }).check();
    await cli.waitFor({ state: "detached" });
    await editor.locator(".switch-feedback").filter({ hasText: /10GE2\/0\/5/ }).waitFor();
    await stackMembers.fill("10GE1/0/1+10GE2/0/1");
    await cli.waitFor();
    const plannedStack = await cli.textContent();
    assert.match(plannedStack, /interface GE2\/0\/24/);
    assert.match(plannedStack, /interface 10GE1\/0\/1\n eth-trunk 10[\s\S]*interface 10GE2\/0\/1\n eth-trunk 10/i);
    await networkPreview.getByRole("button", { name: "Sao chép CLI", exact: true }).click();
    assert.equal(await vrpPage.evaluate(() => window.lastCopiedText), plannedStack);
    await vrpStep(/Review & Export/);
    assert.ok(!await exportNetwork.count() || !await exportNetwork.isEnabled());

    await vrpStep(/Interfaces/);
    const evidence = vrpPage.getByLabel("Kết quả kiểm tra Huawei iStack", { exact: true });
    const readStack = vrpPage.getByRole("button", { name: "Đọc trạng thái Huawei iStack", exact: true });
    const approvedStack = vrpPage.getByLabel(/Đã đối chiếu MAC với hai chassis/);
    const ring = huaweiStackRingCapture("S5735-L48T4XE-A-V2");
    await evidence.fill(ring.replace("Stack Topology Type: Ring", "Stack Topology Type: Chain"));
    await readStack.click();
    assert.equal(await approvedStack.count(), 0);
    await evidence.fill(ring);
    await readStack.click();
    await vrpPage.getByText(/Master member 1 · Ring/).waitFor();
    assert.equal(await approvedStack.isChecked(), false);
    await approvedStack.check();
    await vrpStep(/Review & Export/);
    const [stackFile] = await Promise.all([vrpPage.waitForEvent("download"), exportNetwork.click()]);
    assert.equal(await readFile(await stackFile.path(), "utf8"), plannedStack);

    await vrpStep(/Interfaces/);
    const dadName = "00-huawei-istack-dad.md";
    const dadPreview = vrpPreview.getByRole("region", { name: dadName, exact: true });
    await vrpPage.getByLabel("Phát hiện split-brain (DAD)", { exact: true }).selectOption("direct");
    const dadA = vrpPage.getByLabel("Cổng DAD member 1", { exact: true });
    const dadB = vrpPage.getByLabel("Cổng DAD member 2", { exact: true });
    assert.equal(await dadA.locator('option[value="10GE1/0/5"]').count(), 0);
    await dadA.selectOption("GE1/0/48");
    await dadB.selectOption("10GE2/0/4");
    assert.equal(await dadB.getAttribute("aria-invalid"), "true");
    assert.equal(await dadPreview.count(), 0);
    await dadB.focus();
    await dadB.selectOption("GE2/0/24");
    assert.equal(await dadB.evaluate(input => document.activeElement === input), true);
    const dadCabling = vrpPage.getByRole("region", { name: "Bảng đấu cáp DAD Huawei iStack" });
    assert.match(await dadCabling.innerText(), /DAD-01\s+GE1\/0\/48\s+GE2\/0\/24/);
    await cli.waitFor({ state: "detached" });
    await editor.locator(".switch-feedback").filter({ hasText: /GE2\/0\/24/ }).waitFor();
    for (const [index, expected] of [
      [1, "system-view\ninterface GE1/0/48\n dual-active detect mode direct\n"],
      [2, "quit\ninterface GE2/0/24\n dual-active detect mode direct\n"],
      [3, "return\n"],
    ]) {
      await dadPreview.getByRole("button", { name: `Sao chép bước ${index}`, exact: true }).press("Enter");
      assert.equal(await vrpPage.evaluate(() => window.lastCopiedText), expected);
    }
    await secondRange.fill("GE2/0/1-20");
    await cli.waitFor();
    assert.doesNotMatch(await cli.textContent(), /GE2\/0\/24/);
    assert.equal(await approvedStack.isChecked(), false);
    await approvedStack.check();
    await vrpStep(/Review & Export/);
    assert.ok(!await exportNetwork.count() || !await exportNetwork.isEnabled());
    const dadGuideDownload = vrpPage.getByRole("button", { name: `Tải ${dadName}`, exact: true });
    const [dadGuide] = await Promise.all([vrpPage.waitForEvent("download"), dadGuideDownload.click()]);
    assert.match(await readFile(await dadGuide.path(), "utf8"), /Bước 1[\s\S]*GE1\/0\/48[\s\S]*trả lời Y[\s\S]*Bước 2[\s\S]*GE2\/0\/24/);
    await vrpStep(/Interfaces/);
    const dadCapture = ring.replace(/<lab-stack>$/, [
      "<lab-stack>display dual-active", "Stack domainID: 10", "Dual-active status: Normal", "Dual-active detect mode: Direct",
      "Dual-active direct detect interfaces configured:", "GE1/0/48 up (Physical) up (Protocol) 10 (PeerDomain)",
      "GE2/0/24 up (Physical) up (Protocol) 10 (PeerDomain)", "Dual-active relay detect interfaces configured:", "--",
      "Excluded ports(configurable):", "--", "Excluded ports(can not be configured):",
      "10GE1/0/5", "10GE1/0/6", "10GE2/0/5", "10GE2/0/6", "<lab-stack>",
    ].join("\n"));
    const dadEvidence = vrpPage.getByLabel("Kết quả kiểm tra DAD Huawei iStack", { exact: true });
    const readDad = vrpPage.getByRole("button", { name: "Đọc trạng thái DAD", exact: true });
    await dadEvidence.fill(dadCapture.replace("GE2/0/24 up (Physical) up (Protocol)", "GE2/0/24 up (Physical) down (Protocol)"));
    await readDad.click();
    await vrpStep(/Review & Export/);
    assert.ok(!await exportNetwork.count() || !await exportNetwork.isEnabled());
    await vrpStep(/Interfaces/);
    await dadEvidence.fill(dadCapture);
    await readDad.click();
    await vrpPage.getByText(/Direct · Normal · GE1\/0\/48 và GE2\/0\/24 đều Physical\/Protocol Up/).waitFor();
    const dadReviewed = vrpPage.getByLabel(/Đã đối chiếu cáp DAD-01 nối trực tiếp/);
    assert.equal(await dadReviewed.evaluate(input => document.activeElement === input), true);
    assert.equal(await dadReviewed.isChecked(), false);
    await dadReviewed.check();
    await vrpStep(/Review & Export/);
    const [networkWithDad] = await Promise.all([vrpPage.waitForEvent("download"), exportNetwork.click()]);
    assert.equal(await readFile(await networkWithDad.path(), "utf8"), await cli.textContent());

    await vrpStep(/Interfaces/);
    await dadB.selectOption("GE2/0/25");
    assert.equal(await vrpPage.getByText(/Direct · Normal · /).count(), 0);
    assert.equal(await approvedStack.isChecked(), false);
    await approvedStack.check();
    await vrpStep(/Review & Export/);
    assert.ok(!await exportNetwork.count() || !await exportNetwork.isEnabled());

    await vrpStep(/Interfaces/);
    await approvedStack.check();
    await secondRange.fill("GE2/0/1-19");
    assert.equal(await approvedStack.isChecked(), false);
    await vrpPage.setViewportSize({ width: 390, height: 844 });
    assert.equal(await vrpPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await vrpStep(/Review & Export/);
    assert.ok(!await exportNetwork.count() || !await exportNetwork.isEnabled());
  } finally {
    await vrpPage.close();
  }

  await captureClipboard();
  const previewPanel = page.getByRole("complementary", { name: "Xem trước cấu hình", exact: true });
  const previewSection = (name) => previewPanel.getByRole("region", { name, exact: true });
  const cliPreview = (name) => previewSection(name).getByLabel(`CLI ${name}`, { exact: true });
  async function copyCli(name) {
    const cli = await cliPreview(name).textContent();
    assert.ok(cli.endsWith("\n"));
    await previewSection(name).getByRole("button", { name: "Sao chép CLI", exact: true }).click();
    assert.equal(await page.evaluate(() => window.lastCopiedText), cli);
    return cli;
  }
  const readyBaseline = previewSection("01-baseline.cli");
  await readyBaseline.getByRole("button", { name: "Sao chép CLI", exact: true }).press("Enter");
  await readyBaseline.getByText("Đã sao chép.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.lastCopiedText), bundle["01-baseline.cli"]);
  const baselinePreview = viewFileButton("01-baseline.cli");
  await baselinePreview.press("Enter");
  const baselineDialog = page.getByRole("dialog", { name: "01-baseline.cli", exact: true });
  await baselineDialog.waitFor();
  const baselineContents = baselineDialog.getByLabel("Nội dung 01-baseline.cli", { exact: true });
  assert.equal(await baselineContents.textContent(), bundle["01-baseline.cli"]);
  await baselineDialog.getByRole("button", { name: "Sao chép nội dung", exact: true }).click();
  await baselineDialog.getByText("Đã sao chép.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.lastCopiedText), bundle["01-baseline.cli"]);
  const [dialogDownload] = await Promise.all([page.waitForEvent("download"),
    baselineDialog.getByRole("button", { name: "Tải tệp", exact: true }).click()]);
  assert.equal(dialogDownload.suggestedFilename(), "01-baseline.cli");
  assert.equal(await readFile(await dialogDownload.path(), "utf8"), bundle["01-baseline.cli"]);
  await baselineDialog.getByText("Đã yêu cầu tải 01-baseline.cli.", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await baselineDialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Xem tệp 01-baseline.cli");
  await viewFileButton("00-preflight-readonly.txt").click();
  const preflightDialog = page.getByRole("dialog", { name: "00-preflight-readonly.txt", exact: true });
  assert.equal(await preflightDialog.getByLabel("Nội dung 00-preflight-readonly.txt").textContent(), preflight);
  await preflightDialog.getByRole("button", { name: "Sao chép lệnh kiểm tra", exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopiedText), preflight);
  await preflightDialog.getByRole("button", { name: "Đóng", exact: true }).click();

  await step(/Baseline/);
  await page.getByText("Truy cập quản trị", { exact: false }).filter({ hasText: "mục" }).click();
  await page.getByText("Chính sách mật khẩu admin cục bộ", { exact: false }).waitFor({ state: "visible" });
  await page.getByText("Máy chủ DNS và NTP (tùy chọn)", { exact: true }).click();
  await page.getByLabel("DNS 1 (IPv4)").fill("192.0.2.53");
  await page.getByLabel("NTP 1 (IPv4 hoặc FQDN)").fill("ntp1.example.test");
  await page.getByLabel("NTP 2 (IPv4 hoặc FQDN)").fill("192.0.2.123");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isDisabled(), true);
  assert.equal(await cliPreview("01-baseline.cli").count(), 0);
  await reviewIssue(/Nhập hai địa chỉ IPv4 unicast cho DNS/).click();
  await expectFocus("field-baseline.dnsSecondary");
  assert.equal(await page.getByLabel("DNS 2 (IPv4)").isVisible(), true);
  await page.getByLabel("DNS 2 (IPv4)").fill("198.51.100.53");
  await page.getByLabel("Giao thức DNS").selectOption("cleartext");
  await step(/Review & Export/);
  assert.equal(await download("01-baseline.cli"), await golden("hostname-only") + "\n" + await golden("baseline-services"));
  assert.match(await download("review-checklist.md"), /FGT-BL-001 v0\.4 · Khuyến nghị cho thiết bị mới/);

  await step(/Baseline/);
  await page.getByText("Máy chủ DNS và NTP (tùy chọn)", { exact: true }).click();
  await page.getByLabel("NTP 2 (IPv4 hoặc FQDN)").fill("");
  await step(/Review & Export/);
  const oneNtp = await download("01-baseline.cli");
  assert.match(oneNtp, /set server "ntp1\.example\.test"/);
  assert.doesNotMatch(oneNtp, /server-mode|edit 2|undefined/);
  await step(/Baseline/);
  const fortiTimezone = page.getByLabel("Múi giờ", { exact: true });
  await fortiTimezone.selectOption("vietnam");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /^\s+set timezone "Asia\/Ho_Chi_Minh"$/m);
  await step(/Baseline/);
  await fortiTimezone.selectOption("manual");
  await page.getByText("Chuyển log đến FortiAnalyzer (tùy chọn)", { exact: true }).click();
  const fazServer = page.getByLabel("FortiAnalyzer (IPv4 hoặc FQDN)", { exact: true });
  const fazSerial = page.getByLabel("Serial FortiAnalyzer", { exact: true });
  await fazServer.fill("192.0.2.50");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isDisabled(), true);
  assert.equal(await cliPreview("01-baseline.cli").count(), 0);
  await reviewIssue(/Nhập đúng một serial FortiAnalyzer/).click();
  await expectFocus("field-baseline.fortianalyzerSerial");
  await fazSerial.fill("FAZ-VM0000000777");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /set server "192\.0\.2\.50"\n    set serial "FAZ-VM0000000777"\n    set certificate-verification enable/);
  assert.match(await download("00-preflight-readonly.txt"), /show log fortianalyzer setting\nshow log fortianalyzer filter/);
  await step(/Baseline/);
  await page.getByText("Chuyển log đến FortiAnalyzer (tùy chọn)", { exact: true }).click();
  await fazServer.fill("");
  await fazSerial.fill("");

  await page.getByText("Chuyển log qua Syslog TLS (tùy chọn)", { exact: true }).click();
  const syslogServer = page.getByLabel("Máy chủ Syslog (IPv4 hoặc FQDN)", { exact: true });
  const syslogPort = page.getByLabel("Cổng TCP của Syslog", { exact: true });
  const syslogReviewed = page.getByLabel("Xác nhận collector Syslog", { exact: true });
  await syslogServer.fill("syslog.lab.example");
  await page.getByLabel("Định dạng Syslog", { exact: true }).selectOption("rfc5424");
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-syslog-tls.cli").isDisabled(), true);
  await reviewIssue(/Xác nhận CA, listener TLS/).click();
  await expectFocus("field-baseline.syslogReviewed");
  await syslogReviewed.selectOption("yes");
  await step(/Review & Export/);
  const syslogFile = await download("03-syslog-tls.cli");
  assert.match(syslogFile, /set server "syslog\.lab\.example"[\s\S]*set port 6514[\s\S]*set ssl-min-proto-version TLSv1-2[\s\S]*set format rfc5424/);
  assert.doesNotMatch(await download("01-baseline.cli"), /syslogd/);
  assert.equal((await downloadBundle("lab-fgt-01-review.zip"))["03-syslog-tls.cli"], syslogFile);
  await step(/Baseline/);
  await page.getByText("Chuyển log qua Syslog TLS (tùy chọn)", { exact: true }).click();
  await syslogPort.fill("7514");
  assert.equal(await syslogReviewed.inputValue(), "");
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-syslog-tls.cli").isDisabled(), true);
  await step(/Baseline/);
  await page.getByText("Chuyển log qua Syslog TLS (tùy chọn)", { exact: true }).click();
  await syslogServer.fill("");

  const adminCertFile = "09-admin-https-cert.cli";
  const certSection = page.getByText("Chứng thư HTTPS quản trị (tùy chọn)", { exact: true });
  const certName = page.getByLabel("Tên chứng thư cục bộ", { exact: true });
  const certHosts = page.getByLabel("Tên DNS hoặc IPv4 quản trị", { exact: true });
  const certReviewed = page.getByRole("checkbox", { name: "Đối chiếu chứng thư trước khi tải", exact: true });
  async function openAdminCert() {
    if (!await certName.isVisible()) await certSection.click();
  }
  await openAdminCert();
  await certName.fill("Lab GUI-01");
  assert.equal(await cliPreview(adminCertFile).count(), 0);
  await certName.press("ControlOrMeta+a");
  await certName.press("Backspace");
  assert.equal(await certName.inputValue(), "");
  assert.equal(await certName.isVisible(), true);
  await expectFocus("field-baseline.adminCertName");
  await certName.fill("Lab GUI-01");
  await certHosts.fill("fg-admin.example.test, 192.0.2.77");
  const certCli = "config system global\n    set admin-server-cert \"Lab GUI-01\"\nend\n";
  assert.equal(await copyCli(adminCertFile), certCli);
  assert.equal(await certReviewed.isChecked(), false);
  await step(/Review & Export/);
  assert.equal(await viewFileButton(adminCertFile).count(), 0);
  assert.doesNotMatch(await download("01-baseline.cli"), /admin-server-cert/);

  await reviewIssue(/Đối chiếu chứng thư cục bộ, địa chỉ quản trị/).click();
  await expectFocus("field-baseline.adminCertReviewed");
  await certReviewed.check();
  await step(/Review & Export/);
  assert.equal(await download(adminCertFile), certCli);
  assert.equal((await downloadBundle("lab-fgt-01-review.zip"))[adminCertFile], certCli);
  const certDraft = await saveDraft("lab-fgt-01-draft.json");
  assert.equal(draftDesign(certDraft).baseline.adminCertName, "Lab GUI-01");
  assert.equal(draftDesign(certDraft).baseline.adminCertHosts, "fg-admin.example.test, 192.0.2.77");
  assert.doesNotMatch(certDraft.toString("utf8"), /adminCertReviewed/);

  await step(/Baseline/);
  await openAdminCert();
  await certHosts.fill("https://fg-admin.example.test");
  assert.equal(await cliPreview(adminCertFile).count(), 0);
  await step(/Review & Export/);
  assert.equal(await viewFileButton(adminCertFile).count(), 0);
  assert.doesNotMatch(await download("01-baseline.cli"), /admin-server-cert/);
  await step(/Baseline/);
  await openAdminCert();
  await certHosts.fill("fg-admin-2.example.test");
  assert.equal(await copyCli(adminCertFile), certCli);
  assert.equal(await certReviewed.isChecked(), false);

  await certHosts.fill("");
  await certName.fill("");

  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Thêm cổng vật lý/i }).click();
  await page.getByLabel("Cổng vật lý", { exact: true }).selectOption("port9");
  await page.getByLabel("Alias (tùy chọn)").fill("Lab uplink");
  const physicalAddress = page.getByLabel("IPv4/CIDR (tùy chọn)");
  await physicalAddress.fill("192.0.2.256/24");
  const previewIssue = previewPanel.getByRole("status").filter({ hasText: /Nhập địa chỉ host IPv4\/CIDR/ });
  await previewIssue.waitFor();
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.equal(await cliPreview("01-baseline.cli").count(), 1);
  await previewIssue.getByRole("button", { name: /Đi tới mục cần sửa/ }).press("Enter");
  await expectFocus("field-physical.0.cidr");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.equal(await viewFileButton("02-interfaces.cli").count(), 0);
  assert.equal(await downloadButton("01-baseline.cli").isEnabled(), true);
  assert.match(await download("review-checklist.md"), /Interfaces chưa xuất/);
  const partialBundle = await downloadBundle("lab-fgt-01-review-partial.zip");
  assert.deepEqual(Object.keys(partialBundle).sort(), ["00-preflight-readonly.txt", "01-baseline.cli", "review-checklist.md"]);
  assert.match(partialBundle["review-checklist.md"], /Interfaces chưa xuất/);

  await reviewIssue(/Nhập địa chỉ host IPv4\/CIDR/).click();
  await expectFocus("field-physical.0.cidr");
  await physicalAddress.fill("192.0.2.2/24");
  await expectFocus("field-physical.0.cidr");
  assert.match(await cliPreview("02-interfaces.cli").textContent(), /set ip 192\.0\.2\.2 255\.255\.255\.0/);
  await physicalAddress.fill("192.0.2.1/24");
  assert.equal(await previewIssue.count(), 0);
  assert.equal(await copyCli("02-interfaces.cli"), await golden("physical"));
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), await golden("physical"));
  assert.match(await download("00-preflight-readonly.txt"), /^diagnose sys cmdb refcnt show system.interface.name port9$/m);
  assert.match(await download("review-checklist.md"), /Áp dụng `02-interfaces.cli`/);

  await step(/Interfaces/);
  await page.getByRole("button", { name: /Xóa Cổng vật lý 1/i }).click();
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByRole("button", { name: /Thêm aggregate LACP/i }).click();
  await page.getByLabel("Tên interface").fill("lag-lab");
  await page.getByLabel("port10", { exact: true }).check();
  await page.getByLabel("port11", { exact: true }).check();
  await page.getByLabel("Alias (tùy chọn)").fill("Lab trunk");
  await page.getByRole("button", { name: /^VLAN / }).click();
  await page.getByRole("button", { name: "+ Thêm vlan", exact: true }).click();
  await page.getByLabel("Tên interface").fill("lab-vlan100");
  await page.getByLabel("Parent", { exact: true }).selectOption("lag-lab");
  const fortiVlanId = page.getByLabel("VLAN ID", { exact: true });
  await fortiVlanId.fill("4095");
  await step(/Review & Export/);
  await reviewIssue(/VLAN ID phải là số nguyên/).click();
  await expectFocus("field-vlans.0.vlanId");
  assert.equal(await fortiVlanId.inputValue(), "4095");
  await fortiVlanId.fill("100");
  await page.getByLabel("Alias (tùy chọn)").fill("Lab VLAN");
  await page.getByLabel("IPv4/CIDR (tùy chọn)").fill("198.51.100.1/24");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), await golden("lacp-vlan"));

  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByLabel("port10", { exact: true }).uncheck();
  await page.getByLabel("port11", { exact: true }).uncheck();
  await page.getByLabel("x1", { exact: true }).check();
  await page.getByLabel("x2", { exact: true }).check();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.equal(await downloadButton("01-baseline.cli").isEnabled(), true);
  await step(/Interfaces/);
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  const showOutput = page.getByLabel("Kết quả show", { exact: true });
  assert.equal(await page.getByRole("button", { name: "Đọc kết quả", exact: true }).count(), 0);
  await showOutput.fill('config system interface\n edit "fortilink"\n set fortilink enable\n set type aggregate\n set member "x1" "x2" "x3"\n next\nend');
  assert.equal(await showOutput.inputValue(), "");
  await page.getByText(/Chưa đối chiếu serial/).waitFor();
  await page.getByText("Chọn từng thao tác dọn", { exact: true }).click();
  await page.getByRole("button", { name: "Chọn tháo member FortiLink", exact: true }).click();
  assert.equal(await page.getByLabel("Toàn bộ member hiện tại của FortiLink").inputValue(), "x1 x2 x3");
  assert.equal(await cliPreview("00-fortilink-cleanup.cli").count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("00-fortilink-cleanup.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await reviewIssue(/Xác nhận FortiLink xuất xưởng chưa được sử dụng/).click();
  await expectFocus("field-fortilink.confirmed");
  await page.getByLabel(/Tôi xác nhận FortiLink xuất xưởng chưa được sử dụng/).check();
  await step(/Review & Export/);
  assert.match(await download("00-fortilink-cleanup.cli"), /edit "fortilink"\n        unselect member "x1"\n        unselect member "x2"/);
  assert.match(await download("02-interfaces.cli"), /set member "x1" "x2"/);

  await step(/Thiết bị/);
  await hostname.fill("lab-fgt-renamed");
  assert.equal(await cliPreview("00-fortilink-cleanup.cli").count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.equal(await downloadButton("00-fortilink-cleanup.cli").count(), 0);
  await step(/Thiết bị/);
  await hostname.fill("lab-fgt-01");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);

  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByLabel("x1", { exact: true }).uncheck();
  await page.getByLabel("x2", { exact: true }).uncheck();
  await page.getByLabel("port3", { exact: true }).check();
  await page.getByLabel("port4", { exact: true }).check();
  await page.getByLabel("port1", { exact: true }).check();
  await page.getByLabel("x1", { exact: true }).check();
  await page.getByLabel("x2", { exact: true }).check();
  await page.getByRole("button", { name: "Kiểm tra cổng từ CLI", exact: true }).press("Enter");
  await expectFocus("field-fortiDiscovery");
  const cleanupSerial = "FG201GTK00000001";
  const otherCleanupSerial = "FG201GTK00000002";
  const cleanupStatus = (serial = cleanupSerial) => [
    "lab-console # get system status",
    "Version: FortiGate-201G v7.6.7,build3704,260101 (GA.M)",
    `Serial-Number: ${serial}`,
    "Hostname: lab-console",
    "Operation Mode: NAT",
    "Current virtual domain: root",
    "Virtual domain configuration: disable",
    "Current HA mode: standalone",
  ];
  const portCleanupCapture = cleanupStatus().join("\n") + '\nlab-console # show system interface\nconfig system interface\n' +
    ["port1", "port3", "port4", "x1", "x2"].map((port) => ` edit "${port}"\n set type physical\n${port === "port1" ? " set mode dhcp\n" : ""} next\n`).join("") +
    ' edit "fortilink"\n set fortilink enable\n set type aggregate\n set member "x1" "x2" "x3"\n next\nend\n' +
    'lab-console # show system virtual-switch\nconfig system virtual-switch\n edit "lan"\n config port\n edit "port3"\n next\n edit "port5"\n next\n end\n next\nend\n' +
    'lab-console # show system switch-interface\nconfig system switch-interface\n edit "internal"\n set member "port4" "port6"\n next\nend\n' +
    'lab-console # show system dhcp server\nconfig system dhcp server\n edit 7\n set interface "port4"\n next\n edit 8\n set interface "lan"\n next\n edit 9\n set interface "fortilink"\n next\n edit 10\n set interface "mgmt"\n next\nend\n' +
    'lab-console # show system ntp\nconfig system ntp\n set server-mode enable\n set interface "fortilink"\nend\nlab-console #';
  await showOutput.fill(portCleanupCapture);
  await page.getByText(new RegExp(`Khớp dữ liệu CLI.*${cleanupSerial}`)).waitFor();
  const preparePorts = page.getByRole("button", { name: "Rà soát để tải tệp", exact: true });
  const portCleanupPlan = page.getByRole("region", { name: "Thao tác dọn theo cổng đã chọn", exact: true });
  assert.match(await portCleanupPlan.innerText(), /lan · Tháo port3 · giữ port5[\s\S]*FortiLink · Tháo x1, x2 · giữ x3[\s\S]*DHCP client · Bỏ trên port1[\s\S]*DHCP server · Xóa 7 → port4/);
  await page.getByText(/8 → lan.*9 → fortilink/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Chọn DHCP server 8 để dọn", exact: true }).count(), 0);
  const automaticFactory = await copyCli("00-factory-cleanup.cli");
  const automaticFortiLink = await copyCli("00-fortilink-cleanup.cli");
  assert.match(automaticFactory, /delete 7[\s\S]*delete "port3"[\s\S]*unselect member "port4"/);
  assert.doesNotMatch(automaticFactory, /delete (?:8|9|10)|delete "lan"|purge/);
  assert.match(automaticFortiLink, /unselect member "x1"\n        unselect member "x2"/);
  assert.doesNotMatch(automaticFortiLink, /unselect member "x3"|delete "fortilink"/);
  const oversizedShow = [...cleanupStatus(), "lab-console # show system dhcp server", "config system dhcp server",
    " edit 7", ' set interface "port4"', "x".repeat(200_001)].join("\n");
  await showOutput.fill(oversizedShow);
  assert.equal(await cliPreview("00-factory-cleanup.cli").count(), 0);
  await showOutput.fill(portCleanupCapture);
  assert.equal(await copyCli("00-factory-cleanup.cli"), automaticFactory);
  await previewSection("02-interfaces.cli").getByText(/Chạy 00-factory-cleanup\.cli rồi 00-fortilink-cleanup\.cli/).waitFor();
  await step(/Review & Export/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  assert.equal(await downloadButton("00-fortilink-cleanup.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  await preparePorts.press("Enter");
  await expectFocus("field-factory.confirmed");
  assert.equal(await page.getByLabel("ID DHCP server", { exact: true }).inputValue(), "7");
  assert.equal(await page.getByLabel("Xử lý LAN switch mặc định").inputValue(), "observed");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.equal(await reviewIssue(/Chọn dọn đúng ID|Chuẩn bị thao tác tháo đúng member/).count(), 0);
  await step(/Interfaces/);
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  await page.getByText("Kiểm tra tham chiếu của cổng LACP", { exact: true }).click();
  const portRefsField = page.getByLabel("Kết quả refcnt", { exact: true });
  assert.match(await page.getByLabel("Lệnh refcnt", { exact: true }).textContent(), /^get system status\n/);
  const portRefs = [
    "lab-console # diagnose sys cmdb refcnt show system.interface.name port3",
    "entry used in table system.virtual-switch:name 'lan' entry port:name 'port3' (From 'global')",
    "lab-console # diagnose sys cmdb refcnt show system.interface.name port4",
    "entry used by table system.dhcp.server:id '7'",
    "lab-console #",
  ];
  await portRefsField.fill([...cleanupStatus(), ...portRefs.slice(0, -1), "entry used in table router.static:seq-num '42' entry device 'port4' (From VDOM: 'root')", "lab-console #"].join("\n"));
  assert.equal(await page.getByRole("button", { name: "Đọc tham chiếu", exact: true }).count(), 0);
  assert.equal(await cliPreview("00-factory-cleanup.cli").count(), 0);
  assert.equal(await cliPreview("00-fortilink-cleanup.cli").count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await reviewIssue(/port4 còn tham chiếu router.static/).press("Enter");
  await expectFocus("field-fortiReferences");
  await portRefsField.fill([...cleanupStatus(), ...portRefs].join("\n"));
  const clippedPortRefs = [portRefs[0], "entry used by table router.static:seq-num '42'"];
  await portRefsField.fill([...cleanupStatus(), ...clippedPortRefs, "x".repeat(48_001)].join("\n"));
  assert.equal(await cliPreview("00-factory-cleanup.cli").count(), 0);
  await portRefsField.fill([...cleanupStatus(), ...portRefs].join("\n"));
  await portRefsField.fill([...cleanupStatus(), ...clippedPortRefs, "other-console #"].join("\n"));
  await step(/Review & Export/);
  await reviewIssue(/Đọc lại refcnt của cổng LACP port3/).press("Enter");
  await expectFocus("field-fortiReferences");
  await portRefsField.fill([...cleanupStatus(), ...portRefs].join("\n"));
  const fortiLinkReleasePreview = await copyCli("00-fortilink-cleanup.cli");
  assert.match(fortiLinkReleasePreview, /edit "fortilink"\n        unselect member "x1"\n        unselect member "x2"/);
  assert.doesNotMatch(fortiLinkReleasePreview, /unselect member "x3"|delete "fortilink"/);
  const confirmPortCleanup = page.getByLabel(/Tôi đã xác nhận đây là thiết bị mới/);
  const confirmPortLink = page.getByLabel(/Tôi xác nhận FortiLink xuất xưởng chưa được sử dụng/);
  await confirmPortCleanup.check();
  await confirmPortLink.check();
  const recheckedPorts = page.getByLabel("Đã đối chiếu cổng và phụ thuộc trên FortiGate đích", { exact: true });
  assert.equal(await recheckedPorts.isChecked(), false);
  await recheckedPorts.check();
  await portRefsField.fill([...cleanupStatus(otherCleanupSerial), ...clippedPortRefs].join("\n"));
  await page.getByText(/Serial không khớp FortiGate đã đọc/).waitFor();
  assert.equal(await confirmPortCleanup.isChecked(), true);
  assert.equal(await confirmPortLink.isChecked(), true);
  await step(/Review & Export/);
  const factory = await download("00-factory-cleanup.cli");
  assert.equal(factory, automaticFactory);
  assert.match(factory, /config system dhcp server\n    delete 7[\s\S]*config system virtual-switch[\s\S]*delete "port3"[\s\S]*config system switch-interface[\s\S]*unselect member "port4"/);
  assert.match(factory, /edit "port1"\n\s+set mode static\n\s+unset ip/);
  assert.doesNotMatch(factory, /delete "port[56]"|unselect member "port[56]"|delete (?:8|9|10)|purge/);
  const interfaces = await download("02-interfaces.cli");
  assert.match(interfaces, /set member "port1" "port3" "port4" "x1" "x2"/);
  const factoryBundle = await downloadBundle("lab-fgt-01-review.zip");
  assert.equal(factoryBundle["00-factory-cleanup.cli"], factory);
  assert.equal(factoryBundle["02-interfaces.cli"], interfaces);
  assert.equal(factoryBundle["00-fortilink-cleanup.cli"], fortiLinkReleasePreview);
  assert.equal(fortiLinkReleasePreview, automaticFortiLink);
  assert.doesNotMatch(factoryBundle["00-fortilink-cleanup.cli"], /unselect member "x3"|unset member|config system ntp/);
  assert.match(factoryBundle["review-checklist.md"], new RegExp(`Serial-Number.*${cleanupSerial}`));
  assert.doesNotMatch((await saveDraft("lab-fgt-01-draft.json")).toString("utf8"), new RegExp(`${cleanupSerial}|sourceSerial`));
  await step(/Interfaces/);
  await page.getByRole("button", { name: "Kiểm tra cổng từ CLI", exact: true }).press("Enter");
  await showOutput.fill([...cleanupStatus(), "lab-console # show full-configuration system session-helper",
    "config system session-helper", "end", "lab-console # show system dhcp server", "config system dhcp server",
    " edit 7", '  set interface "lan'].join("\n"));
  await page.getByRole("alert").waitFor();
  assert.equal(await cliPreview("00-factory-cleanup.cli").count(), 0);
  assert.equal(await cliPreview("00-fortilink-cleanup.cli").count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isEnabled(), true);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByRole("button", { name: "Kiểm tra cổng từ CLI", exact: true }).press("Enter");
  await showOutput.fill(cleanupStatus().join("\n").replace("build3704", "build3744"));
  await page.getByRole("alert").getByText(/Đã đọc FG-201G.*build 3744/).waitFor();
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isDisabled(), true);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByRole("button", { name: "Kiểm tra cổng từ CLI", exact: true }).press("Enter");
  await showOutput.fill(portCleanupCapture);
  await page.getByText(new RegExp(`Khớp dữ liệu CLI.*${cleanupSerial}`)).waitFor();
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isEnabled(), true);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Thiết bị/);
  await hostname.fill("lab-fgt-new");
  await hostname.fill("lab-fgt-01");
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  for (const port of ["port1", "x1", "x2"]) await page.getByLabel(port, { exact: true }).uncheck();
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  await page.locator(".forti-discovery").getByText(new RegExp(`Khớp dữ liệu CLI.*${cleanupSerial}`)).waitFor();
  await page.getByRole("button", { name: "Xóa kết quả show đã đọc", exact: true }).click();
  await showOutput.fill('config system virtual-switch\n edit "lan"\n config port\n edit "port3"\n next\n edit "port5"\n next\n end\n next\nend\n' +
    'config system switch-interface\n edit "internal"\n set member "port4"\n next\nend\n' +
    'config system dhcp server\n edit 7\n set interface "lan"\n next\n edit 8\n set interface "internal"\n next\nend');
  await page.getByText(/Thiết kế dùng hết member/).waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: "Điền member cho các LAN switch", exact: true }).count(), 0);
  await page.getByLabel("Xử lý LAN switch mặc định").selectOption("free");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);

  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByLabel("x1", { exact: true }).check();
  await page.getByLabel("x2", { exact: true }).check();
  const discovery = page.locator(".forti-discovery");
  const discoverySummary = discovery.getByText("Điền từ kết quả show của FortiGate", { exact: true });
  await discoverySummary.click();
  const showCommands = discovery.getByLabel("Lệnh show chỉ đọc");
  const discoveryCopy = discovery.getByRole("button", { name: "Sao chép lệnh kiểm tra", exact: true });
  const discoveryText = await showCommands.textContent();
  await discoveryCopy.click();
  await discovery.getByText("Đã sao chép.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.lastCopiedText), discoveryText);
  await page.evaluate(() => { window.rejectCopy = true; });
  await discoveryCopy.click();
  await discovery.getByText(/Đã chọn nội dung/).waitFor();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), discoveryText);
  assert.equal(await showCommands.evaluate((element) => document.activeElement === element), true);
  await page.evaluate(() => { delete navigator.clipboard; });
  await showCommands.press("Control+a");
  assert.equal(await page.evaluate(() => window.getSelection().toString()),
    "get system status\nshow system interface\nshow system virtual-switch\nshow system switch-interface\nshow system dhcp server\nshow system ntp");
  const readDiscovery = (text) => showOutput.fill(text);
  await readDiscovery('lab-console # show system interface fortilink\nconfig system interface\n edit "fortilink"\n set fortilink enable\n set type aggregate\n set member "x1" "x2"\n next\nend\nlab-console #');
  const chooseLanDelete = discovery.getByRole("button", { name: "Chọn dọn các LAN switch theo kết quả show", exact: true });
  const chooseLinkDelete = discovery.getByRole("button", { name: "Chọn dọn FortiLink xuất xưởng", exact: true });
  await chooseLanDelete.waitFor();
  assert.equal(await chooseLinkDelete.count(), 0);
  await readDiscovery('lab-console # show system ntp\nconfig system ntp\n set server-mode enable\n set interface "fortilink" "mgmt"\nend');
  await discovery.getByText(/NTP server đang lắng nghe trên FortiLink và các cổng khác/).waitFor();
  assert.equal(await chooseLinkDelete.count(), 0);
  await readDiscovery('lab-console # show system dhcp server\nconfig system dhcp server\n edit 7\n set interface "lan"\n next\n edit 8\n set interface "internal"\n next\n edit 9\n set interface "fortilink"\n next\n edit 10\n set interface "mgmt"\n next\nend');
  await chooseLanDelete.waitFor();
  assert.equal(await chooseLinkDelete.count(), 0);
  await readDiscovery('lab-console # show system ntp\nconfig system ntp\n set server-mode enable\n set interface "fortilink"\nend');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await chooseLanDelete.click();
  await chooseLinkDelete.click();
  assert.equal(await page.getByLabel("ID DHCP server", { exact: true }).inputValue(), "");
  assert.equal(await page.getByLabel("Trạng thái các cổng trên thiết bị mới").inputValue(), "delete");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await discoverySummary.click();
  await chooseLanDelete.waitFor();
  await chooseLinkDelete.waitFor();
  const confirmFactory = page.getByLabel(/Tôi đã xác nhận đây là thiết bị mới/);
  const confirmLink = page.getByLabel(/Tôi xác nhận FortiLink xuất xưởng chưa dùng/);
  await confirmFactory.check();
  await confirmLink.check();
  await readDiscovery('config system dhcp server\n edit 7');
  await discovery.getByRole("alert").filter({ hasText: "Kết quả chưa đầy đủ" }).waitFor();
  assert.equal(await confirmFactory.isChecked(), true);
  assert.equal(await confirmLink.isChecked(), true);
  await readDiscovery('other-console # show system ntp\nconfig system ntp\nend');
  await discovery.getByRole("alert").filter({ hasText: "khác thiết bị" }).waitFor();
  assert.equal(await confirmLink.isChecked(), true);
  await page.getByLabel("Đã đối chiếu cổng và phụ thuộc trên FortiGate đích").check();
  await step(/Review & Export/);
  const guidedCleanup = await downloadBundle("lab-fgt-01-review.zip");
  assert.match(guidedCleanup["00-factory-cleanup.cli"], /delete 8\n    delete 9[\s\S]*delete "port3"[\s\S]*delete "internal"/);
  assert.doesNotMatch(guidedCleanup["00-factory-cleanup.cli"], /delete (?:7|10|"port5"|"lan")|purge/);
  assert.match(guidedCleanup["00-fortilink-cleanup.cli"], /unset interface[\s\S]*delete "fortilink"/);
  assert.match(guidedCleanup["02-interfaces.cli"], /set member "port3" "port4" "x1" "x2"/);
  await step(/Interfaces/);
  await discoverySummary.click();
  await discovery.getByText("Kiểm tra tham chiếu trước khi xóa interface hoặc address", { exact: true }).click();
  const referencesPanel = discovery.locator(".cleanup-references");
  const refOutput = referencesPanel.getByLabel("Kết quả refcnt", { exact: true });
  const readReferences = (text) => refOutput.fill(text);
  const baseRef = "lab-console # diagnose sys cmdb refcnt show";
  const internalRef = `${baseRef} system.interface.name internal`;
  const fortilinkRef = `${baseRef} system.interface.name fortilink`;
  const addressRef = `${baseRef} firewall.address:name internal`;
  const interfaceRows = [
    internalRef,
    "entry used in table firewall.policy:policyid '39' entry srcintf:name 'internal' (From VDOM: 'root')",
    "entry used in table firewall.address:name 'internal' entry interface 'internal' (From VDOM: 'root')",
    "entry used by table system.dhcp.server:id '8'",
    fortilinkRef,
    "entry used by table system.dhcp.server:id '9'",
    "entry used by child table interface:interface-name 'fortilink' of complex system.ntp:interface.interface-name",
  ];
  await readReferences([...interfaceRows, "lab-console #"].join("\n"));
  assert.equal(await confirmFactory.isChecked(), false);
  assert.equal(await confirmLink.isChecked(), false);
  await referencesPanel.getByText(/Kiểm tra cả rule/).waitFor();
  assert.equal(await referencesPanel.getByRole("button", { name: "Chọn address internal để dọn", exact: true }).count(), 0);
  await referencesPanel.getByRole("button", { name: "Chọn policy 39 để dọn", exact: true }).click();
  await readReferences([addressRef, "entry used in table firewall.addrgrp:name 'test-group' entry member:name 'internal' (From VDOM: 'root')",
    "lab-console #"].join("\n"));
  await referencesPanel.getByRole("button", { name: "Chọn address internal để dọn", exact: true }).click();
  await confirmFactory.check();
  await confirmLink.check();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await reviewIssue(/internal đang được dùng trong firewall.addrgrp/).click();
  await expectFocus("field-fortiReferences");
  await readReferences([addressRef, "entry used by child table srcaddr:name 'internal' of table firewall.policy:policyid '41'",
    "lab-console #"].join("\n"));
  assert.equal(await confirmFactory.isChecked(), false);
  assert.equal(await page.getByLabel("ID firewall policy", { exact: true }).inputValue(), "");
  await referencesPanel.getByRole("button", { name: "Chọn policy 39 để dọn", exact: true }).click();
  await referencesPanel.getByRole("button", { name: "Chọn address internal để dọn", exact: true }).click();
  await referencesPanel.getByRole("button", { name: "Chọn policy 41 để dọn", exact: true }).click();
  await confirmFactory.check();
  await confirmLink.check();
  await page.getByLabel("Đã đối chiếu cổng và phụ thuộc trên FortiGate đích").check();
  await step(/Review & Export/);
  const checkedCleanup = await downloadBundle("lab-fgt-01-review.zip");
  assert.match(checkedCleanup["00-factory-cleanup.cli"], /delete 39\n    delete 41[\s\S]*delete 8\n    delete 9[\s\S]*config firewall address\n    delete "internal"/);
  assert.doesNotMatch(checkedCleanup["00-factory-cleanup.cli"], /purge|delete (?:7|10|"lan")/);
  assert.ok(checkedCleanup["00-fortilink-cleanup.cli"]);
  await step(/Interfaces/);
  await discoverySummary.click();
  await discovery.getByText("Kiểm tra tham chiếu trước khi xóa interface hoặc address", { exact: true }).click();
  await readReferences(internalRef);
  assert.equal(await confirmFactory.isChecked(), false);
  assert.equal(await confirmLink.isChecked(), false);
  assert.equal(await page.getByLabel("ID firewall policy", { exact: true }).inputValue(), "");
  await discovery.getByRole("button", { name: "Xóa kết quả show đã đọc", exact: true }).click();
  await expectFocus("field-fortiDiscovery");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await discoverySummary.click();
  await discovery.getByText("Đối chiếu session helper", { exact: true }).click();
  const helperShow = [
    "lab-console # show full-configuration system session-helper", "config system session-helper",
    "edit 4", "set name h323", "set protocol 6", "set port 1720", "next",
    "edit 24", "set name sip", "set protocol 17", "set port 5060", "next", "end", "lab-console #",
  ].join("\n");
  await readDiscovery(helperShow);
  const chooseSip = discovery.getByRole("checkbox", { name: "Chọn dọn session helper 24 sip", exact: true });
  assert.equal(await chooseSip.isChecked(), false);
  await chooseSip.check();
  assert.equal(await page.getByLabel("ID session helper", { exact: true }).inputValue(), "24");
  await confirmFactory.check();
  await readDiscovery(helperShow.replace("set port 5060", "set port 5064"));
  assert.equal(await confirmFactory.count(), 0);
  assert.equal(await page.getByLabel("ID session helper", { exact: true }).inputValue(), "");
  assert.equal(await chooseSip.isChecked(), false);
  await page.setViewportSize({ width: 1320, height: 900 });

  // Use a separate wizard session so this proof and its confirmations cannot affect later tests.
  {
    const wholeLanPage = await context.newPage();
    wholeLanPage.on("request", (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    wholeLanPage.on("pageerror", (error) => errors.push(error.message));
    try {
      await wholeLanPage.goto(pathToFileURL(appPath).href);
      await openDetailedWizard(wholeLanPage);
      await wholeLanPage.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { async writeText(text) { window.lastCopiedText = text; } },
      }));
      const wholeLanStep = (name) => wholeLanPage.getByRole("navigation").getByRole("button", { name }).click();
      await wholeLanPage.getByLabel("Hostname", { exact: true }).fill("lab-lan-whole");
      await wholeLanStep(/Interfaces/);
      await openPortSelection(wholeLanPage);
      await wholeLanPage.getByRole("button", { name: /Aggregate LACP/ }).click();
      await wholeLanPage.getByRole("button", { name: /Thêm aggregate LACP/i }).click();
      await wholeLanPage.getByLabel("Tên interface", { exact: true }).fill("lag-lan");
      await wholeLanPage.getByLabel("port3", { exact: true }).check();
      await wholeLanPage.getByLabel("port4", { exact: true }).check();
      const wholeCliFile = "00-factory-cleanup.cli";
      const wholeCliRegion = wholeLanPage.getByRole("complementary", { name: "Xem trước cấu hình", exact: true })
        .getByRole("region", { name: wholeCliFile, exact: true });
      const wholeCli = wholeCliRegion.getByLabel(`CLI ${wholeCliFile}`, { exact: true });
      const wholeDownload = wholeLanPage.getByRole("button", { name: `Tải ${wholeCliFile}`, exact: true });
      const wholeDiscovery = wholeLanPage.locator(".forti-discovery");
      const wholeShow = wholeDiscovery.getByLabel("Kết quả show", { exact: true });
      const openWholeDiscovery = async () => {
        if (!await wholeDiscovery.evaluate((details) => details.open)) {
          await wholeDiscovery.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
        }
      };
      await openWholeDiscovery();
      const wholeCapture = portCleanupCapture
        .replace(' set member "port4" "port6"', ' set member "port4"')
        .replace(' edit "fortilink"', ' edit "lan"\n set vdom "root"\n set type hard-switch\n next\n edit "internal"\n set vdom "root"\n set type switch\n next\n edit "fortilink"')
        .replace('edit 10\n set interface "mgmt"\n next', 'edit 10\n set interface "mgmt"\n next\n edit 12\n set interface "internal"\n next');
      await wholeShow.fill(wholeCapture);
      await wholeDiscovery.getByText(/Khớp dữ liệu CLI/).waitFor();
      assert.equal(await wholeCli.count(), 0);

      const wholeRefsSummary = wholeDiscovery.getByText("Kiểm tra tham chiếu trước khi xóa interface hoặc address", { exact: true });
      const wholeRefsPanel = wholeRefsSummary.locator("..");
      const wholeRef = wholeRefsPanel.getByLabel("Kết quả refcnt", { exact: true });
      const readWholeReferences = async (...lines) => {
        await openWholeDiscovery();
        if (!await wholeRefsPanel.evaluate((details) => details.open)) await wholeRefsSummary.click();
        await wholeRef.fill([...cleanupStatus(), internalRef, ...lines].join("\n"));
      };
      const dhcpRef = "entry used by table system.dhcp.server:id '12'";
      await readWholeReferences(dhcpRef, "entry used by table firewall.policy:policyid '39'", "lab-console #");
      assert.equal(await wholeCli.count(), 0);
      await readWholeReferences(dhcpRef, "lab-console #");
      const wholeCleanup = await wholeCli.textContent();
      assert.match(wholeCleanup, /delete 7\n    delete 12\nend[\s\S]*delete "port3"[\s\S]*config system switch-interface\n    delete "internal"/);
      assert.doesNotMatch(wholeCleanup, /delete (?:8|9|10|39|"lan"|"port5"|"fortilink")|purge|firewall (?:policy|address)/);
      await wholeCliRegion.getByRole("button", { name: "Sao chép CLI", exact: true }).click();
      assert.equal(await wholeLanPage.evaluate(() => window.lastCopiedText), wholeCleanup);

      await wholeLanStep(/Review & Export/);
      assert.equal(await wholeDownload.count(), 0);
      await wholeLanStep(/Interfaces/);
      await openWholeDiscovery();
      await wholeDiscovery.getByRole("button", { name: "Rà soát để tải tệp", exact: true }).click();
      await wholeLanPage.getByLabel(/Tôi đã xác nhận đây là thiết bị mới/).check();
      const wholeReviewed = wholeLanPage.getByLabel("Đã đối chiếu cổng và phụ thuộc trên FortiGate đích", { exact: true });
      if (await wholeReviewed.isVisible()) await wholeReviewed.check();
      await wholeLanStep(/Review & Export/);
      const [wholeExport] = await Promise.all([wholeLanPage.waitForEvent("download"), wholeDownload.click()]);
      assert.equal(wholeExport.suggestedFilename(), wholeCliFile);
      assert.equal(await readFile(await wholeExport.path(), "utf8"), wholeCleanup);

      await wholeLanStep(/Interfaces/);
      await readWholeReferences(dhcpRef);
      await wholeRef.waitFor();
      assert.equal(await wholeCli.count(), 0);
      await wholeLanStep(/Review & Export/);
      assert.equal(await wholeDownload.count(), 0);
      assert.equal(await wholeLanPage.getByRole("button", { name: "Tải 02-interfaces.cli", exact: true }).isDisabled(), true);
    } finally {
      await wholeLanPage.close();
    }
  }

  {
    const wholeLinkPage = await context.newPage();
    wholeLinkPage.on("request", (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    wholeLinkPage.on("pageerror", (error) => errors.push(error.message));
    try {
      await wholeLinkPage.goto(pathToFileURL(appPath).href);
      await openDetailedWizard(wholeLinkPage);
      await wholeLinkPage.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        configurable: true, value: { async writeText(text) { window.lastCopiedText = text; } },
      }));
      const wholeLinkStep = (name) => wholeLinkPage.getByRole("navigation").getByRole("button", { name }).click();
      await wholeLinkPage.getByLabel("Hostname", { exact: true }).fill("lab-link-whole");
      await wholeLinkStep(/Interfaces/);
      await openPortSelection(wholeLinkPage);
      await wholeLinkPage.getByRole("button", { name: /Aggregate LACP/ }).click();
      await wholeLinkPage.getByRole("button", { name: /Thêm aggregate LACP/i }).click();
      await wholeLinkPage.getByLabel("Tên interface", { exact: true }).fill("lag-optic");
      await wholeLinkPage.getByLabel("x1", { exact: true }).check();
      await wholeLinkPage.getByLabel("x2", { exact: true }).check();

      const linkDiscovery = wholeLinkPage.locator(".forti-discovery");
      const linkShow = linkDiscovery.getByLabel("Kết quả show", { exact: true });
      const openLinkDiscovery = async () => {
        if (!await linkDiscovery.evaluate((details) => details.open)) {
          await linkDiscovery.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
        }
      };
      const readLinkShow = async (capture) => {
        await openLinkDiscovery();
        await linkShow.fill(capture);
        await linkDiscovery.getByText(/Khớp dữ liệu CLI/).waitFor();
      };
      const readLinkSwitches = (entries = "") => ["lab-console # show switch-controller managed-switch",
        "config switch-controller managed-switch", ...(entries ? [entries] : []), "end", "lab-console #"].join("\n");
      const preview = wholeLinkPage.getByRole("complementary", { name: "Xem trước cấu hình", exact: true });
      const linkName = "00-fortilink-cleanup.cli";
      const linkRegion = preview.getByRole("region", { name: linkName, exact: true });
      const linkCli = linkRegion.getByLabel(`CLI ${linkName}`, { exact: true });
      const linkDownload = wholeLinkPage.getByRole("button", { name: `Tải ${linkName}`, exact: true });

      await readLinkShow(portCleanupCapture.replace('set member "x1" "x2" "x3"', 'set member "x1" "x2"'));
      const linkRefsSummary = linkDiscovery.getByText("Kiểm tra tham chiếu trước khi xóa interface hoặc address", { exact: true });
      await linkRefsSummary.click();
      const linkRefsPanel = linkRefsSummary.locator("..");
      await linkRefsPanel.getByLabel("Kết quả refcnt", { exact: true }).fill([
        ...cleanupStatus(),
        "lab-console # diagnose sys cmdb refcnt show system.interface.name fortilink",
        "entry used by table system.dhcp.server:id '9'",
        "entry used by child table interface:interface-name 'fortilink' of complex system.ntp:interface.interface-name",
        "lab-console #",
      ].join("\n"));
      assert.equal(await linkCli.count(), 0);
      await readLinkShow([...cleanupStatus(), readLinkSwitches()].join("\n"));
      const liveLink = await linkCli.textContent();
      assert.match(liveLink, /config system ntp[\s\S]*set server-mode disable[\s\S]*delete "fortilink"/);
      assert.match(await preview.getByLabel("CLI 00-factory-cleanup.cli", { exact: true }).textContent(), /delete 9\nend/);
      await preview.getByRole("region", { name: "02-interfaces.cli", exact: true })
        .getByText(/Chạy 00-factory-cleanup\.cli rồi 00-fortilink-cleanup\.cli/).waitFor();
      await linkRegion.getByRole("button", { name: "Sao chép CLI", exact: true }).click();
      assert.equal(await wholeLinkPage.evaluate(() => window.lastCopiedText), liveLink);

      await wholeLinkStep(/Review & Export/);
      assert.equal(await linkDownload.count(), 0);
      await wholeLinkStep(/Interfaces/);
      await readLinkShow([...cleanupStatus(), readLinkSwitches(' edit "S124FTF000000001"\n next')].join("\n"));
      assert.equal(await linkCli.count(), 0);
      await wholeLinkPage.setViewportSize({ width: 390, height: 844 });
      assert.equal(await wholeLinkPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    } finally {
      await wholeLinkPage.close();
    }
  }

  const chooseVendor = async (vendor) => {
    await step(/Thiết bị/);
    await selectDevice(page.getByLabel("Vendor", { exact: true }), vendor);
  };

  await chooseVendor("paloalto");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /^configure\nset deviceconfig system hostname lab-fgt-01/m);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/3 192.0.2.1/24 trust");
  await page.getByLabel("Xác nhận trạng thái PAN-OS").selectOption("reviewed");
  await step(/Review & Export/);
  const pan = await download("02-interfaces.cli");
  assert.match(pan, /set network interface ethernet ethernet1\/3 layer3 ip 192\.0\.2\.1\/24/);
  assert.doesNotMatch(pan, /^commit/m);
  await step(/Thiết bị/);
  const panFirmware = page.getByLabel("Firmware", { exact: true });
  await panFirmware.selectOption("12.1.10-h4");
  assert.equal(await deviceChangeDialog.count(), 0);
  await step(/Interfaces/);
  const storedPanDesign = page.getByText("Thiết kế đã lưu từ firmware khác", { exact: true });
  await storedPanDesign.click();
  await page.getByText("ethernet1/3 192.0.2.1/24 trust", { exact: true }).waitFor();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await storedPanDesign.click();
  await page.getByRole("button", { name: "Chọn firmware", exact: true }).click();
  await panFirmware.selectOption("11.2.16-h2");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Ethernet Layer 3", { exact: true }).inputValue(), "ethernet1/3 192.0.2.1/24 trust");
  assert.equal(await page.getByLabel("Xác nhận trạng thái PAN-OS").inputValue(), "");
  assert.equal(await page.getByLabel("Xác nhận dọn virtual wire").count(), 0);
  await page.getByLabel("Xác nhận trạng thái PAN-OS").selectOption("removeFactoryVwire");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  assert.match(await download("00-preflight-readonly.txt"), /show network virtual-wire default-vwire/);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận dọn virtual wire").selectOption("yes");
  await step(/Review & Export/);
  const panCleanup = await download("00-factory-cleanup.cli");
  assert.match(panCleanup, /delete rulebase security rules rule1\ndelete network virtual-wire default-vwire\ndelete zone trust/);
  assert.doesNotMatch(panCleanup, /^commit|delete network virtual-router/m);
  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "PA-520");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "12.1.10-h4");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Ethernet Layer 3", { exact: true }).count(), 0);
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /set deviceconfig system hostname lab-fgt-01/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "PA-3260");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "11.1.16-h5");
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận trạng thái PAN-OS").selectOption("reviewed");
  const panLegacyLag = page.getByLabel("Aggregate Ethernet (LACP)", { exact: true });
  await panLegacyLag.fill("ae1 active ethernet1/20,ethernet1/21 - -");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await panLegacyLag.fill("ae1 active ethernet1/21,ethernet1/22 - -");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /ethernet1\/22 aggregate-group ae1/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "PA-410R");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "11.2.16-h2");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Aggregate Ethernet (LACP)", { exact: true }).count(), 0);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/5 192.0.2.1/24 trust");
  await page.getByLabel("Xác nhận trạng thái PAN-OS").selectOption("reviewed");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /ethernet1\/5 layer3 ip 192\.0\.2\.1\/24/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);

  await chooseVendor("cisco");
  const ciscoModels = page.getByLabel("Model", { exact: true });
  const catalystFamilies = page.getByRole("group", { name: "Chọn nhanh dòng Catalyst C1xxx" });
  const c1000Shortcut = catalystFamilies.getByRole("button", { name: "Catalyst C1000", exact: true });
  assert.deepEqual(await ciscoModels.locator("optgroup").evaluateAll((groups) => groups.map(({ label }) => label)),
    ["Catalyst C1000", "Catalyst C1200", "Catalyst C1300", "Catalyst C1300X", "Cisco ASA", "IOS XE", "MDS NX-OS", "NX-OS"]);
  assert.deepEqual(await catalystFamilies.getByRole("button").allTextContents(),
    ["Catalyst C1000", "Catalyst C1200", "Catalyst C1300", "Catalyst C1300X"]);
  const modelSearch = page.getByRole("searchbox", { name: "Tìm model", exact: true });
  await modelSearch.fill("C1xxx");
  const filteredCiscoGroups = await ciscoModels.locator("optgroup").evaluateAll((groups) => groups.map(({ label, children }) => [label, children.length]));
  assert.deepEqual(filteredCiscoGroups, [["Thiết bị đang chọn", 1],
    ["Catalyst C1000", 27], ["Catalyst C1200", 15], ["Catalyst C1300", 21], ["Catalyst C1300X", 8]]);
  await page.getByText("71 model phù hợp. Chọn bên dưới. Đang chọn C9300-24T.", { exact: true }).waitFor();
  await modelSearch.fill("C1xxx 1300x");
  assert.deepEqual(await ciscoModels.locator("optgroup").evaluateAll((groups) => groups.map(({ label }) => label)),
    ["Thiết bị đang chọn", "Catalyst C1300X"]);
  await modelSearch.fill("C1000-24T-4G-L");
  assert.deepEqual(await ciscoModels.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
    ["C9300-24T", "C1000-24T-4G-L"]);
  await page.getByRole("listbox", { name: "Model", exact: true }).waitFor();
  await modelSearch.fill("c1000fe48p");
  await page.getByText("1 model phù hợp. Nhấn Enter hoặc chọn bên dưới.", { exact: true }).waitFor();
  assert.deepEqual(await ciscoModels.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
    ["C9300-24T", "C1000FE-48P-4G-L"]);
  assert.equal(await ciscoModels.inputValue(), "C9300-24T");
  await ciscoModels.locator('option[value="C1000FE-48P-4G-L"]').click();
  await acceptDeviceChange();
  assert.equal(await ciscoModels.inputValue(), "C1000FE-48P-4G-L");
  assert.equal(await ciscoModels.evaluate((select) => select === document.activeElement), true);
  await modelSearch.fill("not-a-real-model");
  await page.getByText("Không tìm thấy model. Thử mã SKU hoặc tên dòng khác.", { exact: true }).waitFor();
  assert.equal(await ciscoModels.inputValue(), "C1000FE-48P-4G-L");
  await c1000Shortcut.focus();
  await page.keyboard.press("Enter");
  assert.equal(await ciscoModels.inputValue(), "C1000FE-48P-4G-L");
  assert.equal(await page.getByLabel("Hệ điều hành", { exact: true }).inputValue(), "IOS");
  assert.equal(await c1000Shortcut.getAttribute("aria-pressed"), "true");
  assert.equal(await modelSearch.inputValue(), "");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await catalystFamilies.getByRole("button", { name: "Catalyst C1200", exact: true }).click();
  await acceptDeviceChange();
  assert.match(await ciscoModels.inputValue(), /^C1200-/);
  assert.equal(await c1000Shortcut.getAttribute("aria-pressed"), "false");
  await selectDevice(ciscoModels, "C1200-24T-4X");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "4.1.9.94");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users\n30,Voice");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("gi1/0/24,trunk,20+30,30");
  await page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const c1200Trunk = await download("02-interfaces.cli");
  assert.match(c1200Trunk, /interface gi1\/0\/24\n shutdown\n switchport mode trunk/);
  assert.doesNotMatch(c1200Trunk, /no shutdown/);

  await step(/Interfaces/);
  const catalystPorts = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  const mistypedRange = "g1/0/1-24,acces,20";
  const blankRows = "\n".repeat(60);
  await catalystPorts.fill(`${blankRows}${mistypedRange}`);
  assert.match(await catalystPorts.evaluate((field) => field.getAttribute("aria-describedby").split(" ")
    .map((id) => document.getElementById(id)?.textContent).join(" ")), /Nhập đúng mode access hoặc trunk/);
  await step(/Review & Export/);
  await reviewIssue(/Dòng 61: Nhập đúng mode access hoặc trunk/).press("Enter");
  await expectFocus("field-platform.ports");
  assert.equal(await catalystPorts.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)), mistypedRange);
  assert.ok(await catalystPorts.evaluate((field) => field.scrollTop > 100));
  await page.keyboard.insertText("g1/0/1-24,access,20");
  assert.equal(await catalystPorts.inputValue(), `${blankRows}g1/0/1-24,access,20`);
  assert.equal(await catalystPorts.getAttribute("aria-invalid"), "false");
  const catalystFactory = page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true });
  assert.equal(await catalystFactory.inputValue(), "");
  assert.equal(await catalystFactory.getAttribute("aria-invalid"), "false");
  assert.match(await cliPreview("02-interfaces.cli").textContent(), /^interface range gi1\/0\/1-24\n/m);
  await catalystPorts.fill("g1/0/1-22,access,20");
  const smartLagRows = await enterSwitchRows([
    { type: "LACP", id: "1", portsA: "23-24", mode: "access", vlan: "20" },
  ], { paired: false });
  const smartLagRow = smartLagRows.group(1, "LACP");
  const negotiation = smartLagRow.getByLabel("Chế độ LACP", { exact: true });
  assert.equal(await negotiation.isDisabled(), true);
  assert.match(await negotiation.locator("option").textContent(), /Auto/i);
  const smartLag = page.getByLabel("Nhóm LACP", { exact: true });
  assert.equal(await smartLag.inputValue(), "");
  await captureClipboard();
  const liveSmartLag = await copyCli("02-interfaces.cli");
  assert.match(liveSmartLag, /channel-group 1 mode auto/);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.match(await reviewIssue(/Xác nhận switch xuất xưởng/).textContent(), /Cần thực hiện/);
  await step(/Interfaces/);
  await catalystFactory.selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), liveSmartLag);
  await step(/Interfaces/);
  await smartLagRow.getByRole("button", { name: "Xóa mục 1 · LACP", exact: true }).click();
  await catalystPorts.fill("g1/0/1-24,access,20");
  await page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const smartAccessNetwork = await download("02-interfaces.cli");
  assert.match(smartAccessNetwork, /^interface range gi1\/0\/1-24\n switchport mode access\n switchport access vlan 20$/m);
  await step(/Baseline/);
  const smartDns = page.getByLabel("DNS IPv4", { exact: true });
  await smartDns.fill("bad");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isDisabled(), true);
  assert.equal(await download("02-interfaces.cli"), smartAccessNetwork);
  await reviewIssue(/Nhập tối đa 8 IPv4 unicast/).click();
  await expectFocus("field-platform.dns");
  await smartDns.fill("");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isEnabled(), true);

  await step(/Thiết bị/);
  await selectDevice(ciscoModels, "C9300L-48PF-4X");
  await page.getByLabel("Firmware", { exact: true }).selectOption("17.18.4");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("Gi1/0/1-4,access,20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10,active,Te1/1/3+Te1/1/4,access,20");
  await step(/Review & Export/);
  const catalystXe = await download("02-interfaces.cli");
  assert.match(catalystXe, /interface Te1\/1\/4[\s\S]*channel-group 10 mode active/);
  assert.match(catalystXe, /interface Gi1\/0\/4\n switchport\n switchport mode access/);
  await step(/Thiết bị/);
  await selectDevice(ciscoModels, "C9300X-48HX");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("128,active,Te1/0/47+Te1/0/48,access,20");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface Te1\/0\/48[\s\S]*channel-group 128 mode active/);
  await step(/Thiết bị/);
  await selectDevice(ciscoModels, "C9500X-60L4D");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("60,active,Fou1/0/31+Fou1/0/34,access,20");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface Fou1\/0\/34[\s\S]*channel-group 60 mode active/);
  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "C9500-24Y4C");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users\n30,Voice");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10,active,Twe1/0/1+Twe1/0/2,trunk,20+30,30,Uplink");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /channel-group 10 mode active/);
  await step(/Interfaces/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText(/^Danh sách cổng và khả năng cấu hình \(/).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "C1000-24T-4X-L");
  assert.equal(await page.getByLabel("Hệ điều hành", { exact: true }).inputValue(), "IOS");
  await page.getByLabel("Firmware", { exact: true }).selectOption("15.2(7)E14");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users\n30,Voice");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("Gi1/0/1-24,access,20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("6,active,Te1/0/1+Te1/0/4,trunk,20+30,30,Uplink");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /logging buffered 8192\n/);
  const c1000 = await download("02-interfaces.cli");
  assert.match(c1000, /interface Te1\/0\/4[\s\S]*channel-group 6 mode active/);
  assert.match(c1000, /interface Gi1\/0\/24\n switchport\n switchport access vlan 20\n switchport mode access/);
  assert.match(await download("00-preflight-readonly.txt"), /show switch hstack-ports/);
  await step(/Interfaces/);
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("5,active,Te1/0/2+Te1/0/3,trunk,20+30,30,Uplink");
  assert.equal(await page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true }).inputValue(), "");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);

  await step(/Thiết bị/);
  await selectDevice(ciscoModels, "C1000-24T-4G-L");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users\n30,Voice");
  await catalystPorts.fill("g1/0/1-24,access,200");
  assert.match(await previewPanel.textContent(), /VLAN 200 chưa được khai báo hợp lệ/);
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await catalystPorts.fill("g1/0/1-24,acces,20");
  assert.match(await previewPanel.textContent(), /nhập đúng mode access hoặc trunk/i);
  await catalystPorts.press("End");
  for (let i = 0; i < ",20".length; i++) await catalystPorts.press("ArrowLeft");
  await page.keyboard.insertText("s");
  await expectFocus("field-platform.ports");
  assert.equal(await catalystPorts.inputValue(), "g1/0/1-24,access,20");
  const liveC1000Range = await copyCli("02-interfaces.cli");
  assert.deepEqual([...liveC1000Range.matchAll(/^interface (Gi1\/0\/\d+)\n switchport\n switchport access vlan 20$/gm)].map((match) => match[1]),
    Array.from({ length: 24 }, (_, i) => `Gi1/0/${i + 1}`));
  await catalystPorts.fill("25-28,trunk,20+30,30");
  assert.equal(await catalystPorts.getAttribute("aria-invalid"), "false");
  await catalystPorts.fill("25-26,trunk,20+30,30");
  const sfpLagRows = await enterSwitchRows([
    { type: "LACP", id: "1", portsA: "27-28", mode: "access", vlan: "20" },
  ], { paired: false });
  const sfpLagRow = sfpLagRows.group(1, "LACP");
  const sfpRange = sfpLagRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  const validSfp = await copyCli("02-interfaces.cli");
  for (const [range, message] of [
    ["27-29", /Cổng 29 chưa hỗ trợ|Cổng Gi1\/0\/29 chưa hỗ trợ/],
    ["26-28", /Cổng Gi1\/0\/26 đã gán/],
    ["24+27", /cùng loại/i],
    ["1-9", /(?:Tối đa|đến) 8 cổng/],
  ]) {
    await sfpRange.fill(range);
    await sfpLagRows.editor.locator(".switch-feedback").filter({ hasText: message }).waitFor();
    assert.equal(await sfpLagRow.getAttribute("aria-invalid"), "true");
    assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  }
  await sfpRange.fill("27-28");
  assert.equal(await smartLag.inputValue(), "");
  assert.equal(await copyCli("02-interfaces.cli"), validSfp);
  await page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const c1000Sfp = await download("02-interfaces.cli");
  assert.deepEqual([...c1000Sfp.matchAll(/^interface (Gi\S+)$/gm)].map((match) => match[1]),
    ["Gi1/0/25", "Gi1/0/26", "Gi1/0/27", "Gi1/0/28"]);
  assert.match(c1000Sfp, /interface Gi1\/0\/26\n switchport\n switchport trunk native vlan 30/);
  assert.match(c1000Sfp, /interface Gi1\/0\/28\n switchport\n switchport access vlan 20[\s\S]*channel-group 1 mode active/);

  await step(/Thiết bị/);
  await selectDevice(ciscoModels, "C1000FE-48P-4G-L");
  assert.equal(await c1000Shortcut.getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "15.2(7)E14");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("Fa1/0/1-24,access,20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("6,active,Fa1/0/47+Fa1/0/48,access,20");
  await page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const c1000fe = await download("02-interfaces.cli");
  assert.match(c1000fe, /interface Fa1\/0\/48[\s\S]*channel-group 6 mode active/);
  assert.match(c1000fe, /interface Fa1\/0\/24\n switchport\n switchport access vlan 20/);
  assert.doesNotMatch(await download("00-preflight-readonly.txt"), /show switch hstack-ports/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "C1300-24T-4G");
  assert.equal(await page.getByLabel("Hệ điều hành", { exact: true }).inputValue(), "Catalyst 1200/1300");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "4.1.9.94");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users,192.0.2.1/24\n30,Voice");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("8,gi1/0/25+gi1/0/28,trunk,20+30,20");
  await page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /no ip http server\nno ip telnet server/);
  assert.match(await download("02-interfaces.cli"), /interface gi1\/0\/28\n shutdown[\s\S]*channel-group 8 mode auto[\s\S]*interface port-channel 8/);
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users,192.0.2.1/24\n30,Voice,198.51.100.1/24");
  await page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByLabel("Định tuyến giữa các SVI", { exact: true }).selectOption("enabled");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface vlan 30\n ip address 198\.51\.100\.1/);
  assert.match(await download("00-preflight-readonly.txt"), /show ip route/);

  await step(/Thiết bị/);
  await selectDevice(ciscoModels, "C1300-24XS");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("8,te1/0/21+te1/0/24,access,20");
  await page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const c1300TenGig = await downloadBundle("lab-fgt-01-review.zip");
  assert.match(c1300TenGig["02-interfaces.cli"], /interface te1\/0\/24\n channel-group 8 mode auto/);
  assert.match(c1300TenGig["00-preflight-readonly.txt"], /show stack configuration/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "C1300X-48P-4X");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "4.10.3.26");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,Users");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("te1/0/4,trunk,20,20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("8,gi1/0/47+gi1/0/48,access,20");
  await page.getByLabel("Xác nhận thiết bị xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const c1300xNetwork = await download("02-interfaces.cli");
  assert.match(c1300xNetwork, /interface te1\/0\/4\n shutdown\n switchport mode trunk/);
  assert.match(c1300xNetwork, /interface gi1\/0\/48[\s\S]*channel-group 8 mode auto/);
  assert.match(await download("review-checklist.md"), /C1300X-48P-4X.*4\.10\.3\.26/);

  await chooseVendor("aruba");
  await modelSearch.fill("6000 12g");
  assert.equal(await page.getByLabel("Model", { exact: true }).locator('option[value="R8N89B"]').count(), 1);
  assert.equal(await page.getByLabel("Model", { exact: true }).locator('option[value="JL624A"]').count(), 0);
  await step(/Interfaces/);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS\n30 VOICE");
  await page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true }).fill("10 active 1/1/1,1/1/2 trunk 20 tagged 20,30");
  await step(/Review & Export/);
  const aruba = await download("02-interfaces.cli");
  assert.match(aruba, /lacp mode active/);
  assert.doesNotMatch(aruba, /channel-group/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "R8N89B");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "10.16.1060");
  await step(/Interfaces/);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS");
  await page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true }).fill("8 active 1/1/15,1/1/16 access 20");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface 1\/1\/16\n[\s\S]*lag 8/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL624A");
  await step(/Interfaces/);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS");
  await page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true }).fill("10 active 1/1/49,1/1/50 access 20");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface lag 10\n no routing\n lacp mode active/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL700C");
  await step(/Interfaces/);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS");
  await page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true }).fill("10 active 1/1/35,1/1/36 access 20");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface 1\/1\/36\n[\s\S]*lag 10/);

  await chooseVendor("juniper");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  const junosPorts = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  await junosPorts.fill("ae0 trunk USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("ae0 active ge-0/0/1 ge-0/0/2");
  const junosReview = page.getByLabel("Xác nhận cổng xuất xưởng");
  await junosReview.selectOption("yes");
  await junosPorts.fill("ge-0/0/3-5 access USERS\nae0 trunk USERS");
  assert.equal(await junosReview.inputValue(), "");
  await junosReview.selectOption("yes");
  await step(/Review & Export/);
  const junos = await download("02-interfaces.cli");
  assert.match(junos, /set interfaces ge-0\/0\/1 ether-options 802\.3ad ae0/);
  assert.match(junos, /set interfaces ge-0\/0\/5 unit 0 family ethernet-switching interface-mode access/);
  await step(/Thiết bị/);
  await hostname.fill("lab-ex-range-02");
  await step(/Interfaces/);
  assert.equal(await junosReview.inputValue(), "");
  assert.equal(await junosPorts.inputValue(), "ge-0/0/3-5 access USERS\nae0 trunk USERS");

  await step(/Thiết bị/);
  await hostname.fill("lab-fgt-01");
  await selectDevice(page.getByLabel("Model", { exact: true }), "QFX5120-32C");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("ae0 trunk USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("ae0 active et-0/0/0 et-0/0/1");
  await page.getByLabel("Xác nhận cổng xuất xưởng").selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /set interfaces et-0\/0\/1 ether-options 802\.3ad ae0/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "EX3400-48P");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "23.2R2-S7");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("ae0 trunk USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("ae0 active ge-0/0/46 ge-0/0/47");
  await page.getByLabel("Xác nhận cổng xuất xưởng").selectOption("yes");
  await step(/Review & Export/);
  const ex3400 = await download("02-interfaces.cli");
  assert.match(ex3400, /delete interfaces ge-0\/0\/47 unit 0\nset interfaces ge-0\/0\/47 ether-options 802\.3ad ae0/);
  assert.doesNotMatch(ex3400, /delete interfaces ge-0\/0\/45/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "EX4400-24MP");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "25.2R2-S1");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("ae0 trunk USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("ae0 active mge-0/0/22 mge-0/0/23");
  await page.getByLabel("Xác nhận cổng xuất xưởng").selectOption("yes");
  await step(/Review & Export/);
  const ex4400 = await download("02-interfaces.cli");
  assert.match(ex4400, /delete interfaces mge-0\/0\/23 unit 0\nset interfaces mge-0\/0\/23 ether-options 802\.3ad ae0/);
  assert.doesNotMatch(ex4400, /delete protocols rstp interface all/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "QFX5100-48S");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "21.4R3-S10");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("ae0 trunk USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("ae0 active et-0/0/52 et-0/0/53");
  await page.getByLabel("Xác nhận cổng xuất xưởng").selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /set interfaces et-0\/0\/53 ether-options 802\.3ad ae0/);

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-200G");
  await page.getByLabel("Firmware", { exact: true }).selectOption("7.6.6");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /config log memory setting/);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  await chooseVendor("cisco");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "NX-OS");
  await selectDevice(page.getByLabel("Model", { exact: true }), "N9K-C93108TC-FX3");
  await page.getByLabel("Firmware", { exact: true }).selectOption("10.6(4)M");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI NX-OS", { exact: true }).fill("20,Users,192.0.2.1/24\n30,Native");
  await page.getByLabel("Cổng access/trunk NX-OS", { exact: true }).fill("Eth1/3-8,trunk,20+30,30");
  await page.getByLabel("Nhóm LACP NX-OS", { exact: true }).fill("10,active,Ethernet1/1+Ethernet1/2,trunk,20+30,30,Uplink");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận cổng NX-OS", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const nexus = await download("02-interfaces.cli");
  assert.match(nexus, /feature lacp/);
  assert.match(nexus, /interface port-channel 10/);
  assert.match(nexus, /interface Ethernet1\/8\n shutdown\n switchport\n switchport mode trunk/);
  assert.match(await download("01-baseline.cli"), /switchname lab-fgt-01/);
  assert.match(await download("review-checklist.md"), /N9K-C93108TC-FX3.*10\.6\(4\)M/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "N9K-C93240YC-FX2");
  await page.getByLabel("Firmware", { exact: true }).selectOption("10.4(8)M");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI NX-OS", { exact: true }).fill("20,Users");
  await page.getByLabel("Nhóm LACP NX-OS", { exact: true }).fill("10,active,Ethernet1/59+Ethernet1/60,access,20");
  await page.getByLabel("Xác nhận cổng NX-OS", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface Ethernet1\/60[\s\S]*channel-group 10 mode active/);

  await chooseVendor("aruba");
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL678A");
  await page.getByLabel("Firmware", { exact: true }).selectOption("10.16.1060");
  await step(/Baseline/);
  assert.equal(await page.getByLabel("VRF cho DNS, NTP và syslog").locator('option[value="mgmt"]').count(), 0);
  await page.getByLabel("Máy chủ DNS (tùy chọn)", { exact: true }).fill("192.0.2.53");
  await step(/Interfaces/);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS");
  await page.getByLabel("Cổng access, trunk hoặc shutdown", { exact: true }).fill("1/1/1-4 access 20");
  await page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true }).fill("10 active 1/1/27,1/1/28 access 20");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /ip dns server-address 192\.0\.2\.53 vrf default/);
  const aosCx = await download("02-interfaces.cli");
  assert.match(aosCx, /interface lag 10/);
  assert.match(aosCx, /interface 1\/1\/4\n[^]*?vlan access 20/);

  await step(/Interfaces/);
  await page.getByLabel("Cổng access, trunk hoặc shutdown", { exact: true }).fill("");
  const cxLags = page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true });
  const cxGroups = Array.from({ length: 9 }, (_, index) =>
    `${index + 1} active 1/1/${index * 2 + 1},1/1/${index * 2 + 2} access 20`);
  await cxLags.fill(cxGroups.join("\n"));
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await cxLags.fill(cxGroups.slice(0, 7).join("\n"));
  const cxLiveLags = await enterSwitchRows([
    { type: "LACP", id: "8", portsA: "15-16", mode: "access", vlan: "20" },
  ], { paired: false });
  const cxEighth = await copyCli("02-interfaces.cli");
  assert.match(cxEighth, /interface lag 8\n/);
  await cxLiveLags.group(1, "LACP").getByLabel("ID nhóm LACP", { exact: true }).fill("9");
  assert.match(await copyCli("02-interfaces.cli"), /interface lag 9\n/);
  await cxLiveLags.group(1, "LACP").getByLabel("ID nhóm LACP", { exact: true }).fill("8");
  assert.equal(await copyCli("02-interfaces.cli"), cxEighth);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "R8Q70A");
  await page.getByLabel("Firmware", { exact: true }).selectOption("10.16.1060");
  await step(/Interfaces/);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS\n30 VOICE");
  await page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true }).fill("10 active 1/1/51,1/1/52 trunk 20 tagged 20,30");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface 1\/1\/52[\s\S]*lag 10/);
  assert.match(await download("00-preflight-readonly.txt"), /show power-over-ethernet brief/);

  await chooseVendor("aruba");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "AOS-Switch");
  await selectDevice(page.getByLabel("Model", { exact: true }), "J9779A");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "YB.16.11.0024");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IPv4 (AOS-Switch)", { exact: true }).fill("20 USERS\n30 VOICE");
  await page.getByLabel("Cổng access hoặc trunk (AOS-Switch)", { exact: true }).fill("1-24 access 20");
  await page.getByLabel("LACP tĩnh (AOS-Switch)", { exact: true }).fill("10 27,28 trunk 20 30");
  await page.getByLabel("Xác nhận cổng xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const aos = await download("02-interfaces.cli");
  assert.match(aos, /trunk 27,28 Trk10 lacp/);
  assert.match(aos, /tagged Trk10/);
  assert.match(aos, /vlan 20 untagged 1-24/);
  assert.doesNotMatch(aos, /write memory/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL258A");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "WC.16.11.0027");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IPv4 (AOS-Switch)", { exact: true }).fill("20 USERS\n30 VOICE");
  await page.getByLabel("LACP tĩnh (AOS-Switch)", { exact: true }).fill("60 9,10 trunk 20 30");
  await page.getByLabel("Xác nhận cổng xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /trunk 9,10 Trk60 lacp/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL253A");
  const wcPreviousHostname = await hostname.inputValue();
  await hostname.fill("lab-2930f");
  await page.getByLabel("Kiểu triển khai", { exact: true }).selectOption("aoss-vsf");
  await step(/Interfaces/);
  const wcSetup = page.getByRole("group", { name: "Dựng cặp Aruba 2930F VSF", exact: true });
  const wcMember1 = "01-wc-vsf-member-1.cli";
  const wcMember2 = "02-wc-vsf-member-2.cli";
  const wcMad = "03-wc-vsf-mad.cli";
  const wcBaseline = "04-wc-vsf-baseline.cli";
  const wcNetwork = "05-wc-vsf-interfaces.cli";
  await wcSetup.getByLabel("Cổng VSF-1 member 1", { exact: true }).selectOption("25");
  await wcSetup.getByLabel("Cổng VSF-2 member 1", { exact: true }).selectOption("26");
  assert.equal(await cliPreview(wcMember1).count(), 0);
  await wcSetup.getByLabel("VSF Domain ID", { exact: true }).fill("500");
  await expectFocus("field-deployment.domainId");
  const wcA = await copyCli(wcMember1);
  assert.match(wcA, /vsf member 1 link 1 25,26\nvsf enable domain 500\n$/);
  assert.match(await copyCli(wcMember2), /vsf member 2 link 1 27,28/);
  assert.equal(await wcSetup.getByRole("button", { name: /Áp dụng|Tải chuẩn bị member/ }).count(), 0);
  await wcSetup.getByLabel("VLAN MAD", { exact: true }).fill("200");
  await wcSetup.getByLabel("Cổng MAD member 1", { exact: true }).selectOption("8");
  await wcSetup.getByLabel("Cổng MAD member 2", { exact: true }).selectOption("8");
  assert.match(await copyCli(wcMad), /untagged 1\/8,2\/8[\s\S]*vsf vlan-mad 200/);

  const wcRows = await enterSwitchRows([
    ...sampleSwitchVlans,
    { type: "Cổng", portsA: "1/1-3+2/1-3", mode: "access", vlan: "20" },
    { type: "LACP", id: "10", portsA: "1/7+2/7", mode: "trunk", vlan: "20", tagged: "30" },
  ], { paired: false });
  const wcPorts = wcRows.group(3, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  const wcCli = await copyCli(wcNetwork);
  assert.match(wcCli, /trunk 1\/7,2\/7 Trk10 lacp/);
  assert.match(wcCli, /vlan 20 untagged 2\/1-2\/3/);
  for (const invalid of ["1/8", "1/25", "1/1-2/1"]) {
    await wcPorts.fill(invalid);
    assert.equal(await cliPreview(wcNetwork).count(), 0, invalid);
  }
  await wcPorts.fill("1/1-3+2/1-3");
  assert.equal(await copyCli(wcNetwork), wcCli);
  assert.match(await copyCli(wcBaseline), /hostname "lab-2930f"/);

  await wcSetup.getByRole("checkbox", { name: /Đã đối chiếu hai switch xuất xưởng/ }).check();
  await step(/Review & Export/);
  assert.equal(await download(wcMember1), wcA);
  assert.equal(await downloadButton(wcMad).count(), 0);
  await step(/Interfaces/);
  const wcReadback = page.getByRole("group", { name: "Xác minh VSF và VLAN MAD của 2930F", exact: true });
  const wcReadInput = wcReadback.getByLabel("Kết quả kiểm tra VSF 2930F", { exact: true });
  const wcRead = wcReadback.getByRole("button", { name: "Đọc trạng thái VSF 2930F", exact: true });
  const wcChain = [
    "lab-2930f# show vsf detail",
    "VSF Domain ID : 500", "VSF Topology : Chain", "VSF Status : Active", "VSF MAD : None",
    "VSF Port Speed : 10G", "Software Version : WC.16.11.0027",
    "Member ID : 1", "MAC Address : 020000-000100", "Type : JL253A", "Status : Commander", "Serial Number : LABVSF001",
    "Member ID : 2", "MAC Address : 020000-000200", "Type : JL253A", "Status : Standby", "Serial Number : LABVSF002",
    "lab-2930f# show vsf link detail",
    "VSF Member: 1 Link: 1", "1/25 Up: Connected to port 2/27", "1/26 Up: Connected to port 2/28",
    "VSF Member: 2 Link: 1", "2/27 Up: Connected to port 1/25", "2/28 Up: Connected to port 1/26",
  ].join("\n");
  await wcReadInput.fill(wcChain.replace("2/28 Up:", "2/28 Down:"));
  await wcRead.click();
  assert.equal(await wcReadInput.getAttribute("aria-invalid"), "true");
  await wcReadInput.fill(wcChain);
  await wcRead.click();
  await wcReadback.getByRole("status").filter({ hasText: /Chain Active.*Chờ xác minh VLAN MAD/ }).waitFor();
  await step(/Review & Export/);
  assert.match(await download(wcMad), /vsf vlan-mad 200/);
  assert.equal(await downloadButton(wcNetwork).count(), 0);
  await step(/Interfaces/);
  const wcFull = [
    wcChain.replace("VSF MAD : None", "VSF MAD : VLAN"),
    "lab-2930f# show vsf vlan-mad", "VLAN ID : 200", "VLAN MAD Connectivity Status : Full",
    "1/8 Up Commander", "2/8 Up Standby",
  ].join("\n");
  await wcReadInput.fill(wcFull);
  await wcRead.click();
  await wcReadback.getByRole("checkbox", { name: /Đã đối chiếu đúng hai chassis/ }).check();
  await step(/Review & Export/);
  assert.equal(await download(wcNetwork), wcCli);
  assert.match(await download(wcBaseline), /hostname "lab-2930f"/);
  const wcDraftBytes = await saveDraft("lab-2930f-draft.json");
  assert.equal(readWorkspaceDraft(wcDraftBytes.toString("utf8")).project.deployment?.observation, undefined);
  assert.equal(draftDesign(wcDraftBytes).deployment?.lags, "10 1/7,2/7 trunk 20 30");

  await step(/Thiết bị/);
  await page.getByLabel("Kiểu triển khai", { exact: true }).selectOption("standalone");
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL322A");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "WC.16.11.0027");
  await hostname.fill("lab-2930m");
  await page.getByLabel("Kiểu triển khai", { exact: true }).selectOption("aoss-stack");
  await step(/Interfaces/);
  const mStack = page.getByRole("group", { name: "Dựng cặp Aruba 2930M Stack", exact: true });
  const mEnable = "01-aoss-stack-enable.cli";
  const mProvision = "02-aoss-stack-provision.cli";
  const mBaseline = "03-aoss-stack-baseline.cli";
  const mNetwork = "04-aoss-stack-interfaces.cli";
  assert.match(await copyCli(mEnable), /^stacking enable$/m);
  assert.match(await copyCli(mBaseline), /hostname "lab-2930m"/);
  assert.equal(await cliPreview(mProvision).count(), 0);
  await mStack.getByLabel("Base MAC member 1", { exact: true }).fill("02:00:00:00:01:01");
  const macTwo = mStack.getByLabel("Base MAC member 2", { exact: true });
  await macTwo.fill("020000-000101");
  assert.equal(await cliPreview(mProvision).count(), 0);
  await macTwo.fill("020000-000102");
  await expectFocus("field-deployment.member2Mac");
  const mProvisionCli = await copyCli(mProvision);
  assert.match(mProvisionCli, /stacking set-stack[\s\S]*stacking member 1 priority 200[\s\S]*stacking member 2 type JL322A mac-address 020000-000102[\s\S]*stacking member 2 priority 150/);
  assert.doesNotMatch(mProvisionCli, /^reload|^write memory/m);

  const mRows = await enterSwitchRows([
    ...sampleSwitchVlans,
    { type: "Cổng", portsA: "1/1-10+2/1-10", mode: "access", vlan: "20" },
    { type: "LACP", id: "10", portsA: "1/23+2/23", mode: "trunk", vlan: "20", tagged: "30" },
  ], { paired: false });
  const mPorts = mRows.group(3, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  const mNetworkCli = await copyCli(mNetwork);
  assert.match(mNetworkCli, /trunk 1\/23,2\/23 Trk10 lacp/);
  assert.match(mNetworkCli, /vlan 20 untagged 2\/1-2\/10/);
  for (const invalid of ["2/49", "1/1-2/10"]) {
    await mPorts.fill(invalid);
    assert.equal(await cliPreview(mNetwork).count(), 0);
  }
  await mPorts.fill("1/1-10+2/1-10");
  assert.equal(await copyCli(mNetwork), mNetworkCli);
  await step(/Review & Export/);
  for (const name of [mEnable, mProvision, mBaseline, mNetwork]) assert.equal(await downloadButton(name).count(), 0);
  await step(/Interfaces/);
  await mStack.getByRole("checkbox", { name: /Đã kiểm tra hai 2930M mới/ }).check();
  await step(/Review & Export/);
  assert.equal(await download(mProvision), mProvisionCli);
  assert.equal(await downloadButton(mNetwork).count(), 0);
  await step(/Interfaces/);
  const mReadback = page.getByRole("group", { name: "Xác minh vòng stack 2930M", exact: true });
  const mCapture = mReadback.getByLabel("Kết quả kiểm tra stack 2930M", { exact: true });
  const mRead = mReadback.getByRole("button", { name: "Đọc trạng thái stack 2930M", exact: true });
  const mReview = mReadback.getByRole("checkbox", { name: /Đã đối chiếu đúng hai chassis/ });
  const mRing = [
    "Aruba-Stack-2930M# show stacking detail",
    "Stack ID : 01000200-00000101", "Stack Topology : Ring", "Stack Status : Active",
    "Split Policy : One-Fragment-Up", "Software Version : WC.16.11.0027",
    "Member ID : 1", "Mac Address : 020000-000101", "Type : JL322A",
    "Priority : 200", "Status : Standby", "Serial Number : LABSTACK101",
    "Stack Ports -", "  #1 : Active, Peer member 2", "  #2 : Active, Peer member 2",
    "Member ID : 2", "Mac Address : 020000-000102", "Type : JL322A",
    "Priority : 150", "Status : Commander", "Serial Number : LABSTACK102",
    "Stack Ports -", "  #1 : Active, Peer member 1", "  #2 : Active, Peer member 1",
    "Aruba-Stack-2930M# show stacking stack-ports",
    "Member Stacking Port State Peer Member Peer Port",
    "------ ------------- -------- ----------- -----------",
    "1 1 Up 2 2", "1 2 Up 2 1", "2 1 Up 1 2", "2 2 Up 1 1", "Aruba-Stack-2930M#",
  ].join("\n");
  await mCapture.fill(mRing.replace("2 2 Up 1 1", "2 2 Down 0 0"));
  await mRead.click();
  assert.equal(await mCapture.getAttribute("aria-invalid"), "true");
  assert.equal(await mReview.count(), 0);
  await mCapture.fill(mRing);
  await mRead.click();
  await mReadback.getByRole("status").filter({ hasText: /Commander member 2.*Ring Active/ }).waitFor();
  await mReview.check();
  await step(/Review & Export/);
  assert.equal(await download(mNetwork), mNetworkCli);
  assert.equal(await downloadButton(mEnable).count(), 0);
  await step(/Interfaces/);
  await mPorts.fill("2/1-11");
  assert.match(await copyCli(mNetwork), /vlan 20 untagged 2\/1-2\/11/);
  assert.equal(await mReview.isChecked(), false);
  await mCapture.fill(mRing.replace("Stack Topology : Ring", "Stack Topology : Chain"));
  await mRead.click();
  assert.equal(await mReview.count(), 0);
  assert.equal(await cliPreview(mEnable).count(), 0);
  assert.equal(await cliPreview(mProvision).count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton(mNetwork).count(), 0);
  const mDraft = await saveDraft("lab-2930m-draft.json");
  assert.doesNotMatch(mDraft.toString("utf8"), /LABSTACK10|prepReviewed|observation/);
  await stageDraft(mDraft);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await macTwo.inputValue(), "020000-000102");
  assert.equal(await mReview.count(), 0);
  assert.equal(await cliPreview(mEnable).count(), 0);
  assert.match(await copyCli(mNetwork), /vlan 20 untagged 2\/1-2\/11/);

  await step(/Thiết bị/);
  await page.getByLabel("Kiểu triển khai", { exact: true }).selectOption("standalone");
  await hostname.fill(wcPreviousHostname);
  await selectDevice(page.getByLabel("Model", { exact: true }), "JL357A");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "YC.16.11.0024");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IPv4 (AOS-Switch)", { exact: true }).fill("20 USERS\n30 VOICE");
  await page.getByLabel("LACP tĩnh (AOS-Switch)", { exact: true }).fill("26 49,52 trunk 20 30");
  await page.getByLabel("Xác nhận cổng xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /trunk 49,52 Trk26 lacp/);

  await chooseVendor("hpe");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "R6351P02-US");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS 192.0.2.1/24\n30 VOICE");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("GigabitEthernet1/0/3-8 trunk 20 20,30");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("1 GigabitEthernet1/0/1,GigabitEthernet1/0/2 trunk 20 20,30");
  await page.getByLabel("Xác nhận cổng Comware", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const comware = await download("02-interfaces.cli");
  assert.match(comware, /interface bridge-aggregation 1/);
  assert.match(comware, /port link-aggregation group 1/);
  assert.match(comware, /interface GigabitEthernet1\/0\/8\n[^]*?port link-type trunk/);
  assert.doesNotMatch(comware, /^save/m);
  assert.match(await download("review-checklist.md"), /R6351P02-US/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "R8M25A");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("1 GigabitEthernet1/0/1,GigabitEthernet1/0/2 access 20");
  await page.getByLabel("Xác nhận cổng Comware", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /undo restful http enable/);
  assert.match(await download("02-interfaces.cli"), /interface bridge-aggregation 1/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "JH148A");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "R3507P18-US");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS\n30 VOICE");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("1 GigabitEthernet1/0/47,GigabitEthernet1/0/48 trunk 20 20,30");
  await page.getByLabel("Xác nhận cổng Comware", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface bridge-aggregation 1\n shutdown\n link-aggregation mode dynamic/);

  await chooseVendor("arista");
  await selectDevice(page.getByLabel("Model", { exact: true }), "DCS-7050SX3-48YC8C");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "4.34.9.2M");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS 192.0.2.1/24\n30 VOICE");
  await page.getByLabel("Cổng access hoặc trunk", { exact: true }).fill("Ethernet51/1-Ethernet53/1 access 20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10 active Ethernet49/1,Ethernet50/1 trunk 20 20,30");
  await page.getByLabel("Xác nhận cổng Arista", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const eos = await download("02-interfaces.cli");
  assert.match(eos, /interface Port-Channel10[\s\S]*interface Ethernet49\/1[\s\S]*channel-group 10 mode active/);
  assert.match(eos, /interface Ethernet53\/1\n shutdown\n exit[\s\S]*interface Ethernet53\/1\n switchport\n switchport mode access/);
  assert.doesNotMatch(eos, /no shutdown|write memory/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "DCS-7010TX-48");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10 active Ethernet49,Ethernet52 access 20");
  await page.getByLabel("Xác nhận cổng Arista", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface Ethernet52\n shutdown[\s\S]*channel-group 10 mode active/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "DCS-7050TX3-48C8");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10 active Ethernet47,Ethernet48 access 20");
  await page.getByLabel("Xác nhận cổng Arista", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface Ethernet48[\s\S]*channel-group 10 mode active/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "DCS-7060DX4-32");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10 active Ethernet1/1,Ethernet2/1 access 20");
  await page.getByLabel("Xác nhận cổng Arista", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /interface Ethernet2\/1[\s\S]*channel-group 10 mode active/);

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-91G");
  await page.getByLabel("Firmware", { exact: true }).selectOption("8.0.0");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "0167");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isDisabled(), true);
  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Revision phần cứng", { exact: true }), "Rev2");
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByRole("button", { name: /Thêm aggregate lacp/i }).click();
  await page.getByLabel("Tên interface", { exact: true }).fill("lag-lab");
  await page.getByLabel("a", { exact: true }).check();
  await page.getByLabel("b", { exact: true }).check();
  await page.getByLabel("Đã kiểm tra chế độ IP của a, b", { exact: true }).check();
  await page.getByLabel("a đang dùng DHCP client", { exact: true }).check();
  await page.getByLabel(/Tôi đã xác nhận đây là thiết bị mới/).check();
  await step(/Review & Export/);
  const rev2Cleanup = await download("00-factory-cleanup.cli");
  assert.match(rev2Cleanup, /edit "a"\n        set mode static\n        unset ip/);
  assert.doesNotMatch(rev2Cleanup, /edit "b"/);
  assert.match(await download("02-interfaces.cli"), /set member "a" "b"/);
  assert.match(await download("00-preflight-readonly.txt"), /get hardware status/);
  await step(/Interfaces/);
  await discoverySummary.click();
  const interfaceA = (settings = "") => `lab-console # show system interface a\nconfig system interface\n edit "a"\n set vdom "root"\n set type physical\n${settings} next\nend`;
  const interfaceB = (settings = "") => `lab-console # show system interface b\nconfig system interface\n edit "b"\n set vdom "root"\n set type physical\n${settings} next\nend`;
  await readDiscovery(interfaceA(" set mode dhcp\n"));
  const chooseDhcpClient = discovery.getByRole("button", { name: "Chọn dọn DHCP client theo kết quả show", exact: true });
  await discovery.getByText("Chọn từng thao tác dọn", { exact: true }).click();
  await chooseDhcpClient.click();
  await expectFocus("field-factory.dhcpClientReviewed");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await discoverySummary.click();
  await readDiscovery(interfaceB(" set ip 192.0.2.1 255.255.255.0\n"));
  await discovery.getByText(/IPv4 đã cấu hình/).waitFor();
  assert.equal(await chooseDhcpClient.count(), 0);
  await readDiscovery(interfaceB());
  await discovery.getByText("Chọn từng thao tác dọn", { exact: true }).click();
  await chooseDhcpClient.press("Enter");
  await expectFocus("field-factory.confirmed");
  await confirmFactory.check();
  await step(/Review & Export/);
  const observedClientCleanup = await download("00-factory-cleanup.cli");
  assert.match(observedClientCleanup, /edit "a"\n\s+set mode static\n\s+unset ip/);
  assert.doesNotMatch(observedClientCleanup, /edit "b"/);
  assert.match(await download("02-interfaces.cli"), /set member "a" "b"/);
  await step(/Interfaces/);
  await discoverySummary.click();
  await readDiscovery(interfaceA());
  await step(/Review & Export/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  assert.match(await download("02-interfaces.cli"), /set member "a" "b"/);
  await step(/Thiết bị/);
  await page.getByLabel("Revision phần cứng", { exact: true }).selectOption("Rev1");
  await deviceChangeDialog.waitFor();
  assert.match(await deviceChangeDialog.innerText(), /Rev2[\s\S]*Rev1/);
  await confirmDeviceChange.click();
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByRole("button", { name: /Thêm aggregate lacp/i }).click();
  await page.getByLabel("Tên interface", { exact: true }).fill("lag-lab");
  await page.getByLabel("a", { exact: true }).check();
  await page.getByLabel("b", { exact: true }).check();
  const fortilinkState = page.getByLabel("Trạng thái các cổng trên thiết bị mới");
  await fortilinkState.selectOption("release");
  await page.getByLabel("Toàn bộ member hiện tại của FortiLink").fill("a b");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await fortilinkState.selectOption("delete");
  await page.getByLabel("Tắt NTP server đang chỉ phục vụ FortiLink").check();
  await page.getByLabel(/Tôi xác nhận FortiLink xuất xưởng chưa dùng/).check();
  await step(/Review & Export/);
  const fortilinkDelete = await download("00-fortilink-cleanup.cli");
  assert.match(fortilinkDelete, /config system ntp[\s\S]*set fortilink disable\s+unset member\s+next\s+delete "fortilink"/);
  assert.match(await download("02-interfaces.cli"), /set member "a" "b"/);

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-81F");
  await page.getByLabel("Firmware", { exact: true }).selectOption("7.4.12");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "2902");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /config log disk setting/);
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByRole("button", { name: /Thêm aggregate lacp/i }).click();
  await page.getByLabel("Tên interface", { exact: true }).fill("lag-lab");
  await page.getByLabel("internal1", { exact: true }).check();
  await page.getByLabel("internal2", { exact: true }).check();
  await page.getByLabel("Xử lý LAN switch mặc định").selectOption("release");
  await page.getByLabel("Loại LAN switch").selectOption("software");
  await page.getByLabel("Tên LAN switch").selectOption("internal");
  await page.getByLabel("Toàn bộ member hiện tại của LAN switch").fill("internal1 internal2 internal3");
  await page.getByLabel(/Tôi đã xác nhận đây là thiết bị mới/).check();
  await step(/Review & Export/);
  assert.match(await download("00-factory-cleanup.cli"),
    /config system switch-interface\n    edit "internal"\n        unselect member "internal1"\n        unselect member "internal2"\n    next/);
  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-401F");
  await page.getByLabel("Firmware", { exact: true }).selectOption("7.2.13");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "1762");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /config log disk setting/);
  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-VM64-KVM");
  await page.getByLabel("Firmware", { exact: true }).selectOption("7.6.8");
  await step(/Interfaces/);
  assert.equal(await page.getByRole("button", { name: /Aggregate LACP/ }).count(), 0);
  await page.getByRole("button", { name: /Thêm cổng ảo/i }).click();
  const virtualPort = page.getByLabel("Cổng ảo", { exact: true });
  assert.equal(await virtualPort.locator('option[value="port1"]').count(), 0);
  await virtualPort.selectOption("port2");
  await page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true }).fill("192.0.2.1/24");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.match(await download("00-preflight-readonly.txt"), /get system interface physical/);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port2"\n\s+set mode static/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  await step(/Interfaces/);
  await virtualPort.selectOption("port3");
  assert.equal(await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).inputValue(), "");

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-401G");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "7.6.8");
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Aggregate LACP/ }).click();
  await page.getByRole("button", { name: /Thêm aggregate lacp/i }).click();
  await page.getByLabel("Tên interface", { exact: true }).fill("lag-lab");
  await page.getByLabel("lan3", { exact: true }).check();
  await page.getByLabel("lan4", { exact: true }).check();
  await page.getByLabel("Xử lý LAN switch mặc định").selectOption("release");
  await page.getByLabel("Loại LAN switch").selectOption("hardware");
  await page.getByLabel("Tên LAN switch").selectOption("lan");
  await page.getByLabel("Toàn bộ member hiện tại của LAN switch").fill("lan3 lan4 lan5");
  await page.getByLabel(/Tôi đã xác nhận đây là thiết bị mới/).check();
  await step(/Review & Export/);
  const rackCleanup = await download("00-factory-cleanup.cli");
  assert.match(rackCleanup, /config port\n\s+delete "lan3"\n\s+delete "lan4"/);
  assert.doesNotMatch(rackCleanup, /delete "lan5"/);
  assert.match(await download("02-interfaces.cli"), /set member "lan3" "lan4"/);

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-VM64-HV");
  await step(/Interfaces/);
  await page.getByRole("button", { name: /Thêm cổng ảo/i }).click();
  await page.getByLabel("Cổng ảo", { exact: true }).selectOption("port3");
  await page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true }).fill("192.0.2.1/24");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port3"/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-VM64-AWS");
  await step(/Interfaces/);
  await page.getByRole("button", { name: /Thêm cổng ảo/i }).click();
  assert.equal(await page.getByLabel("Cổng ảo", { exact: true }).inputValue(), "port2");
  assert.equal(await page.getByLabel(/IPv4\/CIDR/).count(), 0);
  assert.equal(await page.getByRole("group", { name: "Loại interface" }).count(), 0);
  await page.getByLabel("Alias", { exact: true }).fill("Inside AWS");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port2"\n\s+set alias "Inside AWS"/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  assert.match(await download("review-checklist.md"), /AWS/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-ARM64-OCI");
  await page.getByLabel("Firmware", { exact: true }).selectOption("8.0.0");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "0167");
  await step(/Interfaces/);
  await page.getByRole("button", { name: /Thêm cổng ảo/i }).click();
  await page.getByLabel("Alias (tùy chọn)", { exact: true }).fill("Inside OCI");
  const ociConfirmation = page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true });
  await ociConfirmation.selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port2"\n\s+set alias "Inside OCI"/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  await step(/Interfaces/);
  const ociAddress = page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true });
  await ociAddress.fill("10.0.4.1/24");
  await page.getByText(/Bỏ qua địa chỉ mạng, gateway/).first().waitFor({ state: "visible" });
  await ociAddress.fill("10.0.4.2/24");
  assert.equal(await ociConfirmation.inputValue(), "");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await ociConfirmation.selectOption("staticReady");
  await step(/Review & Export/);
  const ociNetwork = await download("02-interfaces.cli");
  assert.match(ociNetwork, /edit "port2"\n\s+set alias "Inside OCI"\n\s+set mode static\n\s+set ip 10\.0\.4\.2 255\.255\.255\.0/);
  assert.doesNotMatch(ociNetwork, /edit "port1"|allowaccess|config router/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-ARM64-KVM");
  await step(/Interfaces/);
  await page.getByRole("button", { name: /Thêm cổng ảo/i }).click();
  await page.getByLabel("Cổng ảo", { exact: true }).selectOption("port3");
  await page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true }).fill("192.0.2.2/24");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port3"[\s\S]*set ip 192\.0\.2\.2/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-VM64-KVM-AHV");
  await step(/Interfaces/);
  await page.getByRole("button", { name: /Thêm cổng ảo/i }).click();
  const ahvPort = page.getByLabel("Cổng ảo", { exact: true });
  assert.deepEqual(await ahvPort.locator("option").evaluateAll((options) => options.map(({ value }) => value)), ["", "port2"]);
  await ahvPort.selectOption("port2");
  await page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true }).fill("192.0.2.2/24");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port2"[\s\S]*set ip 192\.0\.2\.2/);
  assert.match(await download("review-checklist.md"), /Nutanix AHV/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FS-124F");
  assert.equal(await page.getByLabel("Hệ điều hành", { exact: true }).inputValue(), "FortiSwitchOS");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "1137");
  assert.equal(await page.getByLabel("Profile", { exact: true }).count(), 0);
  await step(/Baseline/);
  await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).selectOption("yes");
  await step(/Interfaces/);
  await page.getByLabel("VLAN", { exact: true }).fill("20,Users\n30,Native");
  await page.getByLabel("Cổng access và trunk", { exact: true }).fill("port1-24,access,20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("uplink,active,port25+port26,trunk,20+30,30");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /config switch auto-network\n    set status disable\nend/);
  const fortiswitch = await download("02-interfaces.cli");
  assert.match(fortiswitch, /set mode lacp-active[\s\S]*set members "port25" "port26"/);
  assert.match(fortiswitch, /edit "port24"\n\s+set native-vlan 20/);
  assert.match(fortiswitch, /set native-vlan 30\n\s+unset untagged-vlans\n\s+set allowed-vlans 20/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FS-108F-POE");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "7.6.8");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "1164");
  await step(/Baseline/);
  await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).selectOption("yes");
  await step(/Interfaces/);
  await page.getByLabel("VLAN", { exact: true }).fill("20,Users");
  await page.getByLabel("Cổng access và trunk", { exact: true }).fill("1-8,access,20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("uplink,active,port9+port10,access,20");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /set members "port9" "port10"[\s\S]*edit "port8"\n\s+set native-vlan 20/);
  assert.match(await download("review-checklist.md"), /FS-108F-POE, FortiSwitchOS 7\.6\.8 build 1164[\s\S]*65 W/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FS-124G-FPOE");
  await step(/Baseline/);
  await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).selectOption("yes");
  await step(/Interfaces/);
  await page.getByLabel("VLAN", { exact: true }).fill("20,Users\n30,Native");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("uplink,active,port25+port30,trunk,20+30,30");
  await step(/Review & Export/);
  const poeBundle = await downloadBundle("lab-fgt-01-review.zip");
  assert.match(poeBundle["02-interfaces.cli"], /set members "port25" "port30"/);
  assert.match(poeBundle["review-checklist.md"], /780 W/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FS-424E-FIBER");
  await page.getByLabel("Firmware", { exact: true }).selectOption("7.6.8");
  await step(/Interfaces/);
  await page.getByLabel("VLAN", { exact: true }).fill("20,USERS");
  await page.getByLabel("Cổng access và trunk", { exact: true }).fill("1-24,access,20");
  const campusLag = page.getByLabel("Nhóm LACP", { exact: true });
  await campusLag.fill("uplink,active,port25+port29,access,20");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await campusLag.fill("uplink,active,port25+port26,access,20");
  const campusCli = await copyCli("02-interfaces.cli");
  assert.match(campusCli, /set members "port25" "port26"[\s\S]*edit "port24"\n\s+set native-vlan 20/);
  assert.doesNotMatch(campusCli, /edit "mgmt"/);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Baseline/);
  await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), campusCli);

  await chooseVendor("paloalto");
  await selectDevice(page.getByLabel("Model", { exact: true }), "VM-100-Hyper-V");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Aggregate Ethernet (LACP)", { exact: true }).count(), 0);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/2 - -");
  await page.getByLabel("Subinterface 802.1Q", { exact: true }).fill("ethernet1/2 20 192.0.2.1/24 users");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("reviewed");
  await step(/Review & Export/);
  assert.match(await download("00-preflight-readonly.txt"), /show interface all/);
  assert.match(await download("02-interfaces.cli"), /ethernet1\/2\.20 tag 20/);
  assert.match(await download("review-checklist.md"), /Windows Server 2022\/2025/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/2 - -\nethernet1/3 198.51.100.1/24 trust");
  assert.equal(await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).inputValue(), "");

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "VM-100-AWS");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "11.1.16-h5");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Subinterface 802.1Q", { exact: true }).count(), 0);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/1 192.0.2.10/24 untrust\nethernet1/2 dhcp trust");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("reviewed");
  await step(/Review & Export/);
  const awsVmSeries = await download("02-interfaces.cli");
  assert.match(awsVmSeries, /ethernet1\/2 layer3 dhcp-client create-default-route no/);
  assert.doesNotMatch(awsVmSeries, /commit|delete|set deviceconfig/);
  assert.match(await download("review-checklist.md"), /AWS.*ENI|Security Groups/);
  assert.equal(await downloadButton("00-factory-cleanup.cli").count(), 0);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "VM-300-OCI");
  await page.getByLabel("Firmware", { exact: true }).selectOption("11.2.15");
  await step(/Interfaces/);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/2 198.51.100.10/24 trust");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("reviewed");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /ethernet1\/2 layer3 ip 198\.51\.100\.10\/24/);
  assert.match(await download("00-preflight-readonly.txt"), /show interface management\nshow routing route/);
  assert.match(await download("review-checklist.md"), /bảng định tuyến VCN/);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "VM-300-GCP");
  await page.getByLabel("Firmware", { exact: true }).selectOption("11.2.16-h2");
  await step(/Interfaces/);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/1 dhcp-default untrust\nethernet1/2 dhcp trust");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("reviewed");
  await step(/Review & Export/);
  const gcpVm = await download("02-interfaces.cli");
  assert.match(gcpVm, /ethernet1\/1 layer3 dhcp-client create-default-route yes/);
  assert.match(gcpVm, /ethernet1\/2 layer3 dhcp-client create-default-route no/);
  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "VM-300-Azure");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "12.1.10-h4");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Ethernet Layer 3", { exact: true }).count(), 0);
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /set deviceconfig system hostname lab-fgt-01/);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  await step(/Thiết bị/);
  await page.getByLabel("Firmware", { exact: true }).selectOption("11.2.16-h2");
  await step(/Interfaces/);
  await page.getByLabel("Ethernet Layer 3", { exact: true }).fill("ethernet1/1 dhcp untrust\nethernet1/2 dhcp trust");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("reviewed");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận Azure MANA", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const azureVm = await download("02-interfaces.cli");
  assert.match(azureVm, /ethernet1\/1 layer3 dhcp-client create-default-route no/);
  assert.match(azureVm, /ethernet1\/2 layer3 dhcp-client create-default-route no/);
  assert.match(await download("00-preflight-readonly.txt"), /debug show vm-series system platform-info/);
  await step(/Thiết bị/);
  await hostname.fill("lab-pan-azure-02");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).inputValue(), "");
  assert.equal(await page.getByLabel("Xác nhận Azure MANA", { exact: true }).inputValue(), "");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);

  await chooseVendor("cisco");
  await selectDevice(ciscoModels, "C1000-24T-4X-L");
  await hostname.fill("");
  await step(/Interfaces/);
  await page.getByRole("button", { name: "Mở Thiết bị", exact: true }).click();
  await hostname.fill("lab-c1000-guide");
  await step(/Interfaces/);
  const vlanRows = page.getByLabel("VLAN và SVI", { exact: true });
  const guided = await enterSwitchRows([
    { type: "VLAN", id: "40940", name: "USERS" },
    sampleSwitchVlans[1],
  ], { paired: false });
  const firstVlan = guided.group(1, "VLAN");
  assert.equal(await firstVlan.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  const firstVlanId = firstVlan.getByLabel("VLAN ID", { exact: true });
  const acceptedVlanPaste = await firstVlanId.evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "2\n0");
    return input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  assert.equal(acceptedVlanPaste, false);
  assert.equal(await firstVlanId.inputValue(), "40940");
  await firstVlanId.fill("20");
  assert.equal(await firstVlanId.evaluate((input) => input === document.activeElement), true);
  const vlanCli = await copyCli("02-interfaces.cli");
  assert.match(vlanCli, /vlan 20\n name USERS/);
  assert.match(vlanCli, /vlan 30\n name VOICE/);
  assert.equal(await vlanRows.inputValue(), "");

  // Keep the raw input and the editable rows independently covered.
  await guided.group(2, "VLAN").getByRole("button", { name: "Xóa mục 2 · VLAN", exact: true }).click();
  await firstVlan.getByRole("button", { name: "Xóa mục 1 · VLAN", exact: true }).click();
  await vlanRows.fill("20,USERS\n30,VOICE");
  const guidedPortRows = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  const guidedLacp = page.getByLabel("Nhóm LACP", { exact: true });
  const guidedConfirm = page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true });
  await guidedLacp.fill("1,active,Gi1/0/5+Gi1/0/6,access,20");
  await guidedConfirm.selectOption("yes");
  const access = await guided.add("Cổng");
  const typedAccess = access.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await access.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  await typedAccess.fill("1-25");
  await guided.editor.locator(".switch-feedback").filter({ hasText: /Cổng (?:Gi1\/0\/)?25 chưa hỗ trợ/ }).waitFor();
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await typedAccess.fill("");
  await access.getByText("Chọn cổng từ danh mục", { exact: true }).click();
  const first = access.getByLabel("Cổng đầu", { exact: true });
  const last = access.getByLabel("Cổng cuối", { exact: true });
  assert.equal(await first.locator('option[value="Gi1/0/5"],option[value="Gi1/0/6"]').count(), 0);
  await first.selectOption("Gi1/0/1");
  assert.equal(await last.locator('option[value="Gi1/0/7"]').count(), 0);
  await last.selectOption("Gi1/0/4");
  assert.match(await copyCli("02-interfaces.cli"), /interface Gi1\/0\/4\n switchport\n switchport access vlan 20/);
  assert.equal(await guidedConfirm.inputValue(), "");
  assert.equal(await guidedPortRows.inputValue(), "");

  await guidedPortRows.fill("Gi1/0/7,acces,20");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.match(await previewPanel.locator('.cli-preview-note[role="status"]').innerText(), /Dòng 1/);
  await guidedPortRows.fill("Gi1/0/7,access,20,,Mô tả");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.equal(await typedAccess.inputValue(), "Gi1/0/1-4");
  await guidedPortRows.fill("");
  assert.equal(await previewPanel.locator('.cli-preview-note[role="status"]').count(), 0);

  const trunk = await guided.add("Cổng");
  const typedTrunk = trunk.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await trunk.getByLabel("Mode", { exact: true }).selectOption("trunk");
  await trunk.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  await trunk.getByRole("checkbox", { name: "30 · VOICE", exact: true }).check();
  await typedTrunk.fill("1-10");
  await trunk.getByRole("button", { name: "Giữ 4 cổng chưa gán", exact: true }).click();
  assert.match(await typedTrunk.inputValue(), /^(?:Gi1\/0\/)?7-10$/i);
  assert.match(await copyCli("02-interfaces.cli"), /interface Gi1\/0\/10\n/);
  await typedTrunk.fill("Gi1/0/7-8+Gi1/0/8");
  await guided.editor.locator(".switch-feedback").filter({ hasText: /Cổng Gi1\/0\/8 bị lặp trong cùng danh sách/ }).waitFor();
  assert.equal(await trunk.getByRole("button", { name: /Giữ .* cổng chưa gán/ }).count(), 0);
  await typedTrunk.fill("7-10 + GigabitEthernet 1/0/21 - 24");
  await trunk.getByText("8 cổng hợp lệ theo model.", { exact: true }).waitFor();
  await vlanRows.fill("20,USERS");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await vlanRows.fill("20,USERS\n30,VOICE");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const guidedCisco = await copyCli("02-interfaces.cli");
  assert.match(guidedCisco, /interface Gi1\/0\/4\n switchport\n switchport access vlan 20/);
  assert.match(guidedCisco, /interface Gi1\/0\/24\n switchport\n switchport trunk native vlan 20/);
  assert.doesNotMatch(guidedCisco, /^interface Gi1\/0\/11$/m);
  await guidedConfirm.selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), guidedCisco);

  await step(/Interfaces/);
  const lag = await guided.add("LACP");
  const guidedLagId = lag.getByLabel("ID nhóm LACP", { exact: true });
  const guidedLagPorts = lag.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await guidedLagPorts.fill("Te1/0/1-2");
  await lag.getByLabel("Chế độ LACP", { exact: true }).selectOption("passive");
  await lag.getByLabel("Mode", { exact: true }).selectOption("trunk");
  await lag.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  await lag.getByRole("checkbox", { name: "30 · VOICE", exact: true }).check();
  await guidedLagId.fill("7");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await guidedLagId.fill("1");
  await guided.editor.locator(".switch-feedback").filter({ hasText: /Nhóm LACP 1 đã có/ }).waitFor();
  await guidedLagId.fill("2");
  const liveLag = await copyCli("02-interfaces.cli");
  assert.match(liveLag, /channel-group 2 mode passive/);
  await guidedPortRows.fill("Te1/0/1,access,20");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.equal(await guidedLagPorts.inputValue(), "Te1/0/1-2");
  await guidedPortRows.fill("");
  assert.equal(await copyCli("02-interfaces.cli"), liveLag);
  assert.equal(await guidedConfirm.inputValue(), "");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await guidedConfirm.selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), liveLag);
  await page.setViewportSize({ width: 1320, height: 900 });

  await chooseVendor("juniper");
  await step(/Interfaces/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20\nVOICE 30");
  const junosRows = await enterSwitchRows([
    { type: "Cổng", portsA: "0-3", mode: "trunk", tagged: ["20", "30"] },
    { type: "LACP", id: "AE0", portsA: "4-5", mode: "trunk", tagged: ["20", "30"] },
  ], { paired: false });
  assert.equal(await junosRows.editor.getByLabel("VLAN chính", { exact: true }).count(), 0);
  const junosPlanned = await copyCli("02-interfaces.cli");
  await guidedPortRows.fill("ae0 access USERS");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await guidedPortRows.fill("");
  assert.equal(await copyCli("02-interfaces.cli"), junosPlanned);
  await page.getByLabel("Xác nhận cổng xuất xưởng", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const junosGuided = await download("02-interfaces.cli");
  assert.equal(junosGuided, junosPlanned);
  assert.match(junosGuided, /set interfaces ge-0\/0\/3 unit 0 family ethernet-switching vlan members VOICE/);
  assert.match(junosGuided, /set interfaces ge-0\/0\/4 ether-options 802\.3ad ae0/);
  assert.match(junosGuided, /set interfaces ae0 unit 0 family ethernet-switching vlan members VOICE/);

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FS-124F");
  await step(/Baseline/);
  await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).selectOption("yes");
  await step(/Interfaces/);
  await page.getByLabel("VLAN", { exact: true }).fill("20,USERS\n30,VOICE");
  const fsLive = await enterSwitchRows([
    { type: "Cổng", portsA: "1-28", mode: "trunk", vlan: "20" },
  ], { paired: false });
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await fsLive.group(1, "Cổng").getByRole("checkbox", { name: "30 · VOICE", exact: true }).check();
  const fsTrunks = await copyCli("02-interfaces.cli");
  assert.match(fsTrunks, /edit "port28"\n\s+set native-vlan 20\n\s+unset untagged-vlans\n\s+set allowed-vlans 30/);
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), fsTrunks);

  await step(/Interfaces/);
  await fsLive.group(1, "Cổng").getByRole("button", { name: "Xóa mục 1 · Cổng", exact: true }).click();
  await page.getByLabel("Cổng access và trunk", { exact: true }).fill("port1-22,access,20");
  const fsLag = await enterSwitchRows([
    { type: "LACP", id: "PORT23", portsA: "23-24", mode: "trunk", vlan: "20", tagged: "30" },
  ], { paired: false });
  const lagName = fsLag.group(1, "LACP").getByLabel("Tên nhóm LACP", { exact: true });
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await lagName.fill("Uplink");
  const fsLagCli = await copyCli("02-interfaces.cli");
  assert.match(fsLagCli, /edit "Uplink"\n\s+set mode lacp-active\n\s+set member-withdrawal-behavior block\n\s+set members "port23" "port24"/);
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), fsLagCli);

  const draftFeedback = page.locator(".draft-feedback");

  const switchDraft = await saveDraft("lab-c1000-guide-draft.json");
  const switchDesign = draftDesign(switchDraft);
  assert.equal(switchDesign.platform.ports, "port1-22,access,20");
  assert.equal(switchDesign.platform.lacp, "Uplink,active,port23+port24,trunk,20+30,20");
  assert.equal(switchDesign.platform.factoryReviewed, undefined);
  assert.doesNotMatch(switchDraft.toString("utf8"), /configure terminal|00-preflight|restoreNeedsPortReview/);
  await page.reload();
  await openDetailedWizard();
  await captureClipboard();
  assert.equal(await hostname.inputValue(), "");
  await hostname.fill("lab-keep-existing");
  for (const [name, buffer, error] of [
    ["invalid.json", Buffer.from("{"), "Tệp JSON chưa đọc được"],
    ["bad-encoding.json", Buffer.from([0xc3, 0x28]), "mã hóa UTF-8"],
    ["big.json", Buffer.alloc(2 * 1024 * 1024 + 1, 0x20), "lớn hơn 2 MiB"],
  ]) {
    await draftInput.setInputFiles({ name, mimeType: "application/json", buffer });
    await draftFeedback.filter({ hasText: error }).waitFor();
    assert.equal(await hostname.inputValue(), "lab-keep-existing");
  }
  await stageDraft(switchDraft);
  await draftDialog.getByText(/FS-124F.*1137/).waitFor();
  const cancel = draftDialog.getByRole("button", { name: "Hủy", exact: true });
  assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
  await page.keyboard.press("Escape");
  await draftDialog.waitFor({ state: "hidden" });
  assert.equal(await hostname.inputValue(), "lab-keep-existing");
  await stageDraft(switchDraft);
  await openDraft();
  assert.equal(await page.getByLabel("Model", { exact: true }).inputValue(), "FS-124F");
  await step(/Baseline/);
  assert.equal(await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).inputValue(), "");
  await page.getByLabel("Xác nhận FortiSwitch mới chạy standalone", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const restoredSwitchCli = await download("02-interfaces.cli");
  assert.match(restoredSwitchCli, /edit "port22"\n\s+set native-vlan 20/);
  assert.match(restoredSwitchCli, /edit "Uplink"\n\s+set mode lacp-active/);

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-201G");
  await page.getByLabel("Firmware", { exact: true }).selectOption("7.6.7");
  await hostname.fill("lab-fgt-restored");
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Thêm cổng vật lý/i }).click();
  await page.getByLabel("Cổng vật lý", { exact: true }).selectOption("port1");
  await page.getByLabel("IPv4/CIDR (tùy chọn)").fill("192.0.2.10/24");
  const fortiDraft = await saveDraft("lab-fgt-restored-draft.json");
  await stageDraft(fortiDraft);
  await openDraft();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  assert.match(await download("00-preflight-readonly.txt"), /show system interface fortilink/);
  await step(/Interfaces/);
  const portReview = page.getByRole("checkbox", { name: "Đã đối chiếu cổng và phụ thuộc trên FortiGate đích", exact: true });
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  await showOutput.fill('config system interface\n edit "fortilink"\n set fortilink enable\n set type aggregate\n set member "port1" "x1"\n next\nend');
  await page.getByText(/FortiLink có cổng cần dùng ngoài phạm vi/).waitFor();
  await portReview.check();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await reviewIssue(/Kết quả show cho thấy port1 vẫn thuộc FortiLink/).click();
  await expectFocus("field-fortiDiscovery");
  assert.equal(await showOutput.isVisible(), true);
  await showOutput.fill("config system dhcp server\nend");
  assert.equal(await portReview.isChecked(), false);
  await portReview.check();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  await showOutput.fill('config system interface\n edit "port1"\n set type physical\n next\nend');
  assert.equal(await portReview.isChecked(), false);
  await portReview.check();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await page.getByText("Điền từ kết quả show của FortiGate", { exact: true }).click();
  await showOutput.fill('lab-console # show system interface fortilink\nconfig system interface\n edit "fortilink"\n set fortilink enable\n set type aggregate\n set member "x1"\n next\nend\nlab-console #');
  await portReview.check();
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port1"\n\s+set mode static\n\s+set ip 192\.0\.2\.10/);
  await step(/Interfaces/);
  await page.getByLabel("IPv4/CIDR (tùy chọn)").fill("192.0.2.11/24");
  assert.equal(await portReview.isChecked(), false);

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-91G");
  await page.getByLabel("Firmware", { exact: true }).selectOption("8.0.0");
  assert.equal(await page.getByLabel("Revision phần cứng", { exact: true }).inputValue(), "");
  await step(/Baseline/);
  await page.getByLabel("Timeout quản trị (phút)", { exact: true }).fill("15");
  const revisionDraft = await saveDraft("lab-fgt-restored-draft.json");
  await stageDraft(revisionDraft);
  await openDraft();
  const identity = page.locator(".device-identity");
  const openIdentity = () => identity.getByText("Nhận diện thiết bị từ CLI", { exact: true }).click();
  const outputField = identity.getByLabel("Kết quả lệnh nhận diện", { exact: true });
  const applyIdentity = identity.getByRole("button", { name: "Dùng thiết bị này", exact: true });
  async function pasteIdentity(input, value) {
    await input.focus();
    await input.evaluate((field, text) => {
      // Dispatch a replacement paste without writing to the operator's clipboard.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: text }));
    }, value);
  }
  const revisionStatus = "Version: FortiGate-91G v8.0.0,build0167,261101 (GA.M)";
  await openIdentity();
  assert.match(await identity.getByLabel("Lệnh show chỉ đọc").textContent(), /get system status/);
  await outputField.fill(revisionStatus);
  await identity.getByText(/Cần thêm kết quả get hardware status/).waitFor();
  assert.equal(await applyIdentity.count(), 0);
  assert.equal(await page.getByLabel("Revision phần cứng", { exact: true }).inputValue(), "");
  const revisionCapture = `${revisionStatus}\nModel name: FortiGate-91G\nHardware Board ID: 003`;
  await outputField.fill(revisionCapture);
  await identity.getByText(/FortiOS 8\.0\.0 · Build 0167 · Rev2/).waitFor();
  assert.equal(await outputField.inputValue(), revisionCapture);
  await outputField.pressSequentially("4");
  assert.equal(await applyIdentity.count(), 0);
  await outputField.press("Backspace");
  assert.equal(await applyIdentity.isEnabled(), true);
  await outputField.blur();
  assert.equal(await outputField.inputValue(), "");
  await applyIdentity.click();
  assert.equal(await page.getByLabel("Revision phần cứng", { exact: true }).inputValue(), "Rev2");
  await step(/Baseline/);
  assert.equal(await page.getByLabel("Timeout quản trị (phút)", { exact: true }).inputValue(), "15");

  await step(/Thiết bị/);
  const revisionFirmware = page.getByLabel("Firmware", { exact: true });
  await revisionFirmware.selectOption("7.6.8");
  assert.equal(await deviceChangeDialog.count(), 0);
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "3744");
  assert.equal(await page.getByLabel("Revision phần cứng", { exact: true }).inputValue(), "Rev2");
  await step(/Baseline/);
  assert.equal(await page.getByLabel("Timeout quản trị (phút)", { exact: true }).inputValue(), "15");

  await step(/Thiết bị/);
  await openIdentity();
  await outputField.fill(`${revisionStatus}\nModel name: FortiGate-91G\nHardware Board ID: 003`);
  await applyIdentity.click();
  assert.equal(await revisionFirmware.inputValue(), "8.0.0");
  assert.equal(await deviceChangeDialog.count(), 0);
  await step(/Baseline/);
  assert.equal(await page.getByLabel("Timeout quản trị (phút)", { exact: true }).inputValue(), "15");

  await step(/Thiết bị/);
  await openIdentity();
  const originalHostname = await hostname.inputValue();
  const c1000Status = "Cisco IOS Software, C1000 Software (C1000-UNIVERSALK9-M), Version 15.2(7)E14, RELEASE SOFTWARE (fc3)\nModel number: C1000FE-24P-4G-L\nSystem Serial Number : TEST-ONLY-IDENTITY";
  await outputField.fill(c1000Status.replace("E14", "E11"));
  await identity.getByText(/Danh mục chưa có đúng phiên bản/).waitFor();
  assert.equal(await applyIdentity.count(), 0);
  await pasteIdentity(outputField, c1000Status);
  assert.equal(await outputField.inputValue(), "");
  await applyIdentity.click();
  await deviceChangeDialog.getByText(/FG-91G/).waitFor();
  await deviceChangeDialog.getByText(/C1000FE-24P-4G-L/).waitFor();
  await deviceChangeDialog.getByRole("button", { name: "Hủy", exact: true }).click();
  assert.equal(await page.getByLabel("Model", { exact: true }).inputValue(), "FG-91G");
  await applyIdentity.press("Enter");
  await confirmDeviceChange.press("Enter");
  assert.equal(await page.getByLabel("Model", { exact: true }).inputValue(), "C1000FE-24P-4G-L");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "15.2(7)E14");
  assert.equal(await hostname.inputValue(), originalHostname);
  assert.doesNotMatch((await saveDraft(`${originalHostname}-draft.json`)).toString("utf8"), /TEST-ONLY-IDENTITY/);
  await step(/Interfaces/);
  const fePorts = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  assert.match(await fePorts.evaluate((field) => field.getAttribute("aria-describedby").split(" ")
    .map((id) => document.getElementById(id)?.textContent).join(" ")), /Fa1\/0\/1-2,access,20/);
  await vlanRows.fill("20,USERS\n30,VOICE");
  await enterSwitchRows([
    { type: "Cổng", portsA: "1-22", mode: "access", vlan: "20" },
  ], { paired: false });
  assert.match(await copyCli("02-interfaces.cli"), /^interface Fa1\/0\/22$/m);
  assert.equal(await fePorts.inputValue(), "");
  await fePorts.fill("23-24,trunk,20+30,30");
  await page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const fastEthernetRange = await download("02-interfaces.cli");
  assert.match(fastEthernetRange, /interface Fa1\/0\/1\n switchport\n switchport access vlan 20/);
  assert.match(fastEthernetRange, /interface Fa1\/0\/24\n switchport\n switchport trunk native vlan 30/);
  assert.doesNotMatch(fastEthernetRange, /^interface (?:Gi1\/0\/1|Fa1\/0\/25)$/m);

  await step(/Thiết bị/);
  await openIdentity();
  await outputField.fill("model: PA-VM\nsw-version: 11.2.16-h2\nvm-license: VM-100\nvm-mode: KVM\ncloud-mode: non-cloud");
  const vmProfile = identity.getByLabel("Profile khớp trong danh mục", { exact: true });
  assert.equal(await vmProfile.inputValue(), "");
  assert.equal(await applyIdentity.count(), 0);
  await vmProfile.selectOption({ label: await vmProfile.locator("option").nth(1).textContent() });
  assert.equal(await applyIdentity.isEnabled(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });

  await chooseVendor("fortinet");
  await selectDevice(page.getByLabel("Model", { exact: true }), "FG-VM64-AWS");
  await hostname.fill("lab-aws-repair");
  const recoveryDraft = JSON.parse((await saveDraft("lab-aws-repair-draft.json")).toString("utf8"));
  recoveryDraft.project.baseline.timezone = "invalid";
  recoveryDraft.project.physical = [{ port: "port2", alias: "Inside", cidr: "192.0.2.10/24" }];
  recoveryDraft.project.aggregates = [{ name: "Lag", members: ["port1", "port2"], mode: "active", alias: "", cidr: "" }];
  recoveryDraft.project.vlans = [{ name: "Users", vlanId: "20", parent: "port2", alias: "", cidr: "" }];
  await stageDraft(Buffer.from(JSON.stringify(recoveryDraft)));
  await openDraft();
  await step(/Review & Export/);
  await reviewIssue(/Múi giờ chưa được xác minh/).click();
  await expectFocus("field-baseline.timezone");
  const timezone = page.getByLabel("Múi giờ", { exact: true });
  assert.equal(await timezone.inputValue(), "invalid");
  await timezone.selectOption("manual");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").isEnabled(), true);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await reviewIssue(/LACP trên AWS cần quy trình riêng/).click();
  await expectFocus("field-aggregates");
  await page.getByRole("button", { name: "Xóa Aggregate LACP 1", exact: true }).click();
  await step(/Review & Export/);
  await reviewIssue(/Profile AWS dùng mạng do cloud cấp/).click();
  await expectFocus("field-vlans");
  await page.getByRole("button", { name: "Xóa VLAN 1", exact: true }).click();
  await step(/Review & Export/);
  await reviewIssue(/Để trống IPv4\/CIDR/).click();
  await expectFocus("field-physical.0.cidr");
  await page.getByLabel("IPv4/CIDR (tùy chọn)").fill("");
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port2"\n\s+set alias "Inside"/);

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Thiết bị/);
  const topology = page.getByLabel("Kiểu triển khai", { exact: true });
  const deviceModel = page.getByLabel("Model", { exact: true });
  const firmware = page.getByLabel("Firmware", { exact: true });
  const fortiGroup = deviceModel.locator("optgroup").first();
  assert.equal(await fortiGroup.getAttribute("label"), "FortiGate cho chi nhánh và văn phòng");
  assert.equal(await fortiGroup.locator('option[value="FG-60F"]').count(), 1);
  assert.equal(await deviceModel.locator('optgroup[label="FortiGate cho trung tâm dữ liệu"] option[value="FG-1800F"]').count(), 1);
  await modelSearch.fill("40f");
  await modelSearch.press("Enter");
  await acceptDeviceChange();
  assert.equal(await deviceModel.inputValue(), "FG-40F");
  assert.equal(await firmware.inputValue(), "7.6.8");
  assert.deepEqual(await topology.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
    ["standalone", "fortigate-ha", "fortilink-managed"]);
  await firmware.selectOption("7.6.7");
  assert.deepEqual(await topology.locator("option").evaluateAll((options) => options.map(({ value }) => value)), ["standalone"]);
  await modelSearch.fill("");
  await selectDevice(deviceModel, "FG-201G");
  await firmware.selectOption("7.6.7");
  await hostname.fill("lab-preview-a");
  await topology.selectOption("fortigate-ha");
  const haPreviewPanel = page.getByRole("complementary", { name: "Xem trước cấu hình", exact: true });
  const clusterBaseline = "03-ha-cluster-baseline.cli";
  await captureClipboard();
  assert.equal(await haPreviewPanel.getByRole("button", { name: "CLI", exact: true }).getAttribute("aria-pressed"), "true");
  assert.match(await copyCli(clusterBaseline), /config system global/);
  assert.equal(await previewSection("02-ha-node-b.md").count(), 0);
  assert.equal(await haPreviewPanel.getByText("Chờ xác minh để tải tệp", { exact: true }).count(), 0);
  await step(/Baseline/);
  const clusterTimeout = page.getByLabel("Timeout quản trị (phút)", { exact: true });
  await clusterTimeout.fill("4");
  await expectFocus("field-baseline.idleMinutes");
  assert.match(await copyCli(clusterBaseline), /set admintimeout 4\n/);
  await clusterTimeout.fill("481");
  assert.equal(await cliPreview(clusterBaseline).count(), 0);
  await clusterTimeout.fill("3");
  assert.match(await copyCli(clusterBaseline), /set admintimeout 3\n/);
  await clusterTimeout.fill("");
  await haPreviewPanel.getByRole("button", { name: "Thiết lập HA", exact: true }).click();
  const haDesign = haPreviewPanel.getByRole("region", { name: "FortiGate HA Active/Passive", exact: true });
  assert.match(await haDesign.innerText(), /lab-preview-a[\s\S]*Chưa nhập hostname[\s\S]*ha · Priority 150[\s\S]*port16 · Priority 100/);
  await step(/Interfaces/);
  const nodeB = page.getByLabel("Hostname node B", { exact: true });
  assert.equal(await nodeB.getAttribute("aria-invalid"), "false");
  assert.equal(await page.getByLabel("Tên nhóm HA", { exact: true }).getAttribute("aria-invalid"), "false");
  await nodeB.fill("lab-preview-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("PREVIEW-LAB");
  const groupId = page.getByLabel("Group ID", { exact: true });
  await groupId.fill("26");
  await page.getByLabel("Priority node A", { exact: true }).fill("200");
  const cliStep = (file, index) => haPreviewPanel.getByLabel(`CLI ${file} · Bước ${index}`, { exact: true });
  await haPreviewPanel.getByRole("button", { name: "Thiết lập HA", exact: true }).click();
  await groupId.fill("27");
  await expectFocus("field-deployment.groupId");
  assert.equal(await haPreviewPanel.getByRole("button", { name: "CLI", exact: true }).getAttribute("aria-pressed"), "true");
  assert.match(await cliStep("01-ha-node-a.md", 2).textContent(), /set group-id 27\n/);
  const updatedNodeB = await cliStep("02-ha-node-b.md", 2).textContent();
  assert.match(updatedNodeB, /set group-id 27\n/);
  await captureClipboard();
  await previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 2", exact: true }).press("Enter");
  assert.equal(await page.evaluate(() => window.lastCopiedText), updatedNodeB);
  assert.match(await copyCli("03-ha-cluster-baseline.cli"), /config system global/);
  const previewPicker = haPreviewPanel.getByLabel("Phần cấu hình", { exact: true });
  await previewPicker.selectOption("02-ha-node-b.md");
  const priorityB = page.getByLabel("Priority node B", { exact: true });
  await page.getByLabel("Priority node A", { exact: true }).fill("201");
  assert.equal(await previewPicker.inputValue(), "02-ha-node-b.md");
  assert.equal(await previewSection("01-ha-node-a.md").count(), 0);
  await previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 2", exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopiedText), updatedNodeB);
  await priorityB.fill("126");
  await expectFocus("field-deployment.priorityB");
  assert.equal(await previewPicker.inputValue(), "02-ha-node-b.md");
  assert.equal(await previewSection("01-ha-node-a.md").count(), 0);
  const copyUpdatedNodeB = previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 2", exact: true });
  assert.equal(await copyUpdatedNodeB.evaluate((button) => {
    const pane = button.closest(".preview-body");
    const picker = pane.querySelector(".preview-file-picker");
    const copy = button.getBoundingClientRect();
    return pane.scrollTop > 0 && copy.top >= picker.getBoundingClientRect().bottom && copy.bottom <= pane.getBoundingClientRect().bottom;
  }), true);
  const nodeBUpdatedCommands = await cliStep("02-ha-node-b.md", 2).textContent();
  await copyUpdatedNodeB.press("Enter");
  assert.match(nodeBUpdatedCommands, /set priority 126\n/);
  assert.equal(await page.evaluate(() => window.lastCopiedText), nodeBUpdatedCommands);
  await priorityB.fill("256");
  await expectFocus("field-deployment.priorityB");
  assert.equal(await previewPicker.inputValue(), "02-ha-node-b.md");
  assert.match(await previewPicker.locator("option:checked").textContent(), /Đang chờ/);
  assert.equal(await previewSection("02-ha-node-b.md").count(), 0);
  assert.equal(await copyUpdatedNodeB.count(), 0);
  await priorityB.press("Backspace");
  await expectFocus("field-deployment.priorityB");
  const typedNodeB = await cliStep("02-ha-node-b.md", 2).textContent();
  assert.match(typedNodeB, /set priority 25\n/);
  await copyUpdatedNodeB.click();
  assert.equal(await page.evaluate(() => window.lastCopiedText), typedNodeB);
  await priorityB.fill("127");
  await expectFocus("field-deployment.priorityB");
  assert.equal(await previewPicker.inputValue(), "02-ha-node-b.md");
  assert.equal(await previewSection("01-ha-node-a.md").count(), 0);
  const correctedNodeBCommands = await cliStep("02-ha-node-b.md", 2).textContent();
  assert.match(correctedNodeBCommands, /set priority 127\n/);
  await copyUpdatedNodeB.press("Enter");
  assert.equal(await page.evaluate(() => window.lastCopiedText), correctedNodeBCommands);
  await previewPicker.selectOption("");
  await groupId.fill("26");
  await step(/Review & Export/);
  assert.equal(await haPreviewPanel.getByRole("button", { name: "CLI", exact: true }).getAttribute("aria-pressed"), "true");
  await previewSection(clusterBaseline).getByText("Chờ xác minh để tải tệp", { exact: true }).waitFor();
  const openNodeA = await cliStep("01-ha-node-a.md", 1).textContent();
  const finishNodeA = await cliStep("01-ha-node-a.md", 2).textContent();
  assert.match(openNodeA, /set hostname "lab-preview-a"[\s\S]*config system ha\n\s+set mode a-p\n$/);
  assert.match(finishNodeA, /^ +set group-id 26[\s\S]*set hbdev "ha" 150 "port16" 100[\s\S]*set priority 201[\s\S]*\nend\n$/);
  assert.doesNotMatch(openNodeA + finishNodeA, /^\s*set password\b/m);
  await previewSection("01-ha-node-a.md").getByRole("button", { name: "Sao chép bước 1", exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopiedText), openNodeA);
  await previewSection("01-ha-node-a.md").getByRole("button", { name: "Sao chép bước 2", exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopiedText), finishNodeA);
  const anticipatedBaseline = await cliPreview("03-ha-cluster-baseline.cli").textContent();
  assert.match(anticipatedBaseline, /config system global/);
  assert.doesNotMatch(anticipatedBaseline, /set hostname/);
  await previewPicker.selectOption("02-ha-node-b.md");
  assert.equal(await previewSection("01-ha-node-a.md").count(), 0);
  await previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 1", exact: true }).press("Enter");
  const nodeBClipboard = await page.evaluate(() => window.lastCopiedText);
  assert.equal(nodeBClipboard, await cliStep("02-ha-node-b.md", 1).textContent());
  assert.match(nodeBClipboard, /set hostname "lab-preview-b"/);
  assert.match(await cliStep("02-ha-node-b.md", 2).textContent(), /set priority 127/);
  await previewPicker.selectOption("03-ha-cluster-baseline.cli");
  await page.evaluate(() => { window.rejectCopy = true; window.legacyCopyAvailable = true; });
  const baselineSection = previewSection("03-ha-cluster-baseline.cli");
  const copyBaseline = baselineSection.getByRole("button", { name: "Sao chép CLI", exact: true });
  await copyBaseline.press("Enter");
  await baselineSection.getByText("Đã sao chép.", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.lastCopiedText), anticipatedBaseline);
  assert.equal(await copyBaseline.evaluate((button) => button === document.activeElement), true);
  await page.evaluate(() => { window.legacyCopyAvailable = false; });
  await copyBaseline.click();
  await baselineSection.getByText(/Đã chọn nội dung/).waitFor();
  const selectedBaseline = cliPreview("03-ha-cluster-baseline.cli");
  assert.equal(await selectedBaseline.evaluate((element) => element === document.activeElement), true);
  const copyEventResult = await selectedBaseline.evaluate((element) => {
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return { handled: event.defaultPrevented, text: data.getData("text/plain") };
  });
  assert.deepEqual(copyEventResult, { handled: true, text: anticipatedBaseline });
  const partialCopyOverridden = await selectedBaseline.evaluate((element) => {
    const text = document.createTreeWalker(element.querySelector("code"), NodeFilter.SHOW_TEXT).nextNode();
    window.getSelection().setBaseAndExtent(text, 0, text, Math.min(6, text.length));
    const event = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(partialCopyOverridden, false);
  await page.evaluate(() => { window.rejectCopy = false; });
  await previewPicker.selectOption("");
  await haPreviewPanel.getByRole("button", { name: "Checklist", exact: true }).click();
  await haPreviewPanel.getByLabel("Nội dung checklist", { exact: true }).waitFor();
  await step(/Baseline/);
  assert.equal(await haPreviewPanel.getByRole("button", { name: "CLI", exact: true }).getAttribute("aria-pressed"), "true");
  await step(/Review & Export/);
  assert.equal(await haPreviewPanel.getByRole("button", { name: "CLI", exact: true }).getAttribute("aria-pressed"), "true");
  await step(/Baseline/);
  await page.getByText("Máy chủ DNS và NTP (tùy chọn)", { exact: true }).click();
  const haDnsPrimary = page.getByLabel("DNS 1 (IPv4)");
  const haDnsSecondary = page.getByLabel("DNS 2 (IPv4)");
  const haDnsTransport = page.getByLabel("Giao thức DNS");
  await haDnsPrimary.fill("192.0.2.53");
  await haDnsTransport.selectOption("cleartext");
  assert.equal(await cliPreview("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await cliStep("02-ha-node-b.md", 2).count(), 1);
  await haDnsSecondary.fill("198.51.100.53");
  await expectFocus("field-baseline.dnsSecondary");
  assert.match(await copyCli("03-ha-cluster-baseline.cli"), /config system dns[\s\S]*set secondary 198\.51\.100\.53/);
  await haDnsTransport.selectOption("doh");
  assert.equal(await cliPreview("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await cliStep("02-ha-node-b.md", 2).count(), 1);
  const haDnsName = page.getByLabel("Tên trên chứng thư DNS", { exact: true });
  await haDnsName.fill("dns.example.test");
  await expectFocus("field-baseline.dnsServerHostnames");
  assert.match(await copyCli("03-ha-cluster-baseline.cli"), /set protocol doh\n +set server-hostname "dns\.example\.test"/);
  await haDnsName.fill("");
  await haDnsSecondary.fill("300.51.100.53");
  assert.equal(await cliPreview("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await cliStep("02-ha-node-b.md", 2).count(), 1);
  await haDnsSecondary.fill("");
  await haDnsPrimary.fill("");
  await haDnsTransport.selectOption("");
  await step(/Review & Export/);
  assert.deepEqual(Object.keys(await downloadBundle("lab-preview-a-review-partial.zip")).sort(),
    ["00-preflight-readonly.txt", "review-checklist.md"]);
  await haPreviewPanel.getByRole("button", { name: /^Đi tới Interfaces/ }).press("Enter");
  await expectFocus("field-deployment.haPrepReviewed");
  await page.getByRole("checkbox", { name: /Hai máy mới cùng FG-201G/ }).check();
  await step(/Review & Export/);
  await haPreviewPanel.getByRole("button", { name: "Thiết lập HA", exact: true }).click();
  const showHaGuide = haPreviewPanel.getByRole("button", { name: "Xem cấu hình node A", exact: true });
  await showHaGuide.press("Enter");
  const haGuide = page.getByRole("dialog", { name: "01-ha-node-a.md", exact: true });
  const guideText = await haGuide.getByLabel("Nội dung 01-ha-node-a.md", { exact: true }).textContent();
  assert.match(guideText, /set hostname "lab-preview-a"[\s\S]*set hbdev "ha" 150 "port16" 100[\s\S]*set priority 201/);
  assert.doesNotMatch(guideText, /^\s*set password\b/m);
  await page.keyboard.press("Escape");
  await haGuide.waitFor({ state: "hidden" });
  assert.equal(await showHaGuide.evaluate((button) => document.activeElement === button), true);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-1800F");
  await firmware.selectOption("7.6.6");
  await hostname.fill("lab-ha-a");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  const haConfirmed = page.getByRole("checkbox", { name: /Đã đối chiếu hai thiết bị mới cùng model/ });
  await nodeB.fill("lab-ha-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("lab-edge");
  await page.getByLabel("Group ID", { exact: true }).fill("24");
  await page.getByLabel("Cổng WAN trên cả hai node", { exact: true }).selectOption("port1");
  await page.getByLabel("Cổng LAN trên cả hai node", { exact: true }).selectOption("port2");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-baseline.cli").count(), 0);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  await reviewIssue(/Đối chiếu hai thiết bị mới/).press("Enter");
  await expectFocus("field-deployment.reviewed");
  await haConfirmed.check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  assert.equal(await nodeB.inputValue(), "lab-ha-b");
  assert.equal(await haConfirmed.isChecked(), false);
  await haConfirmed.check();
  await step(/Review & Export/);
  const haPackage = await downloadBundle("lab-ha-a-review.zip");
  assert.deepEqual(Object.keys(haPackage).sort(), ["00-preflight-readonly.txt", "01-ha-node-a.md", "02-ha-node-b.md",
    "03-ha-cluster-baseline.cli", "04-ha-link-monitor.cli", "review-checklist.md"]);
  assert.match(haPackage["01-ha-node-a.md"], /set hostname "lab-ha-a"/);
  assert.match(haPackage["02-ha-node-b.md"], /set hostname "lab-ha-b"/);
  assert.doesNotMatch(haPackage["03-ha-cluster-baseline.cli"], /set hostname/);
  assert.match(haPackage["04-ha-link-monitor.cli"], /set monitor "port1" "port2"/);
  assert.match(haPackage["review-checklist.md"], /HA2[\s\S]*in-sync/);

  await step(/Thiết bị/);
  assert.equal(await topology.locator('option[value="fgcp-fortilink"]').count(), 0);
  await selectDevice(deviceModel, "FG-1801F");
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-fgcp-a");
  await topology.selectOption("fgcp-fortilink");
  await step(/Interfaces/);
  await nodeB.fill("lab-fgcp-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("64");
  await page.getByLabel("Model Switch A", { exact: true }).selectOption("FS-124G-FPOE");
  await page.getByLabel("Model Switch B", { exact: true }).selectOption("FS-148F");
  assert.equal(await page.getByLabel("Switch A nối FortiGate A · port25", { exact: true }).inputValue(), "port25");
  assert.equal(await page.getByLabel("Switch A nối FortiGate B · port25", { exact: true }).inputValue(), "port26");
  assert.equal(await page.getByLabel("Cổng ISL trên Switch A", { exact: true }).inputValue(), "port27");
  assert.equal(await page.getByLabel("Switch B nối FortiGate B · port26", { exact: true }).inputValue(), "port50");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  await reviewIssue(/Đối chiếu hai FortiGate, backup/).press("Enter");
  await expectFocus("field-deployment.haPrepReviewed");
  await page.getByRole("checkbox", { name: /Hai máy mới cùng FG-1801F/ }).check();
  await step(/Review & Export/);
  assert.match(await download("02-ha-node-b.md"), /lab-fgcp-b[\s\S]*FG-1801F, FortiOS 7\.6\.8 build 3744[\s\S]*set hbdev "ha1" 0 "ha2" 0/);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  await step(/Interfaces/);
  const fgcpSerialA = "FG181FTLAB000001";
  const fgcpSerialB = "FG181FTLAB000002";
  function fgcpStatus(side) {
    const sideName = `lab-fgcp-${side}`;
    const [primary, secondary] = side === "a" ? [fgcpSerialA, fgcpSerialB] : [fgcpSerialB, fgcpSerialA];
    return [`${sideName}(Primary) # get system status`, "Version: FortiGate-1801F v7.6.8,build3744,260710 (GA.M)",
      `Serial-Number: ${primary}`, `Hostname: ${sideName}`, "Operation Mode: NAT", "Current virtual domain: root",
      "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Virtual domain configuration: disable", "Current HA mode: a-p, primary",
      `${sideName}(Primary) # get system ha status`, "HA Health Status: OK", "Model: FortiGate-1801F", "Mode: HA A-P",
      "Group Name: FGCP-LAB", "Group ID: 64", "ses_pickup: enable, ses_pickup_delay=disable", "override: disable", "Configuration Status:",
      `${fgcpSerialA}(updated 2 seconds ago): in-sync`, `${fgcpSerialB}(updated 2 seconds ago): in-sync`, "HBDEV stats:",
      `${fgcpSerialA}(updated 2 seconds ago):`, "ha1: physical/10000full, up", "ha2: physical/10000full, up",
      `${fgcpSerialB}(updated 2 seconds ago):`, "ha1: physical/10000full, up", "ha2: physical/10000full, up",
      "number of member: 2", `lab-fgcp-a, ${fgcpSerialA}, HA cluster index = 1`, `lab-fgcp-b, ${fgcpSerialB}, HA cluster index = 0`,
      "number of vcluster: 1", "vcluster 1: work 169.254.0.2", `Primary: ${primary}, HA operating index = 0`,
      `Secondary: ${secondary}, HA operating index = 1`, `${sideName}(Primary) #`].join("\n");
  }
  const fgcpInput = page.getByLabel("Kết quả trạng thái FGCP", { exact: true });
  const fgcpRead = page.getByRole("button", { name: "Xác định Primary", exact: true });
  await fgcpInput.fill(fgcpStatus("a").replace("vcluster 1: work", "vcluster 1: standby"));
  await fgcpRead.click();
  await expectFocus("field-deployment.haObservation");
  assert.equal(await page.getByRole("button", { name: "Tải baseline trên Primary", exact: true }).count(), 0);
  await fgcpInput.fill(fgcpStatus("a"));
  await fgcpRead.click();
  await page.getByText("Primary lab-fgcp-a", { exact: true }).waitFor();
  await step(/Review & Export/);
  assert.match(await download("04-fgcp-enable-switch-controller.cli"), /set switch-controller enable/);
  assert.doesNotMatch(await download("03-ha-cluster-baseline.cli"), /set hostname|set monitor/);
  await step(/Interfaces/);
  const fgcpAggregateInput = page.getByLabel("Cấu hình aggregate từ Primary", { exact: true });
  const fgcpReadAggregate = page.getByRole("button", { name: "Đọc aggregate trên Primary", exact: true });
  function fgcpAggregate(side, applied) {
    return [`lab-fgcp-${side}(Primary) # show full-configuration system interface fortilink`, "config system interface", 'edit "fortilink"',
      'set vdom "root"', "set fortilink enable", "set type aggregate", "set ip 169.254.1.1 255.255.255.0", "set allowaccess ping fabric",
      ...(applied ? ['set member "port25" "port26"', "set auto-auth-extension-device disable", "set lacp-mode active", "set min-links 1",
        "set fortilink-neighbor-detect fortilink", "set fortilink-split-interface enable", "set lacp-ha-secondary enable"] : ['set member "port21"']),
      "next", "end", `lab-fgcp-${side}(Primary) #`].join("\n");
  }
  await fgcpAggregateInput.fill(fgcpAggregate("a", false));
  await fgcpReadAggregate.click();
  await expectFocus("field-deployment.prepReviewed");
  await page.locator('[id="field-deployment.prepReviewed"]').check();
  await step(/Review & Export/);
  assert.match(await download("05-fgcp-fortilink-split.cli"), /set member "port25" "port26"[\s\S]*set fortilink-split-interface enable/);
  await step(/Interfaces/);
  await fgcpInput.fill(fgcpStatus("b"));
  await fgcpRead.click();
  await page.getByText("Primary lab-fgcp-b", { exact: true }).waitFor();
  await fgcpAggregateInput.fill(fgcpAggregate("a", true));
  await fgcpReadAggregate.click();
  await expectFocus("field-deployment.aggregate");
  await fgcpAggregateInput.fill(fgcpAggregate("b", true));
  await fgcpReadAggregate.click();
  await page.getByLabel("Serial Switch A", { exact: true }).fill("S124FTTEST000001");
  await page.getByLabel("Serial Switch B", { exact: true }).fill("S148FTTEST000002");
  await page.getByLabel("VLAN chung trên FortiLink Split", { exact: true }).fill("20,USERS\n30,IOT");
  const fgcpPortsA = page.getByLabel("Dải access/trunk Switch A", { exact: true });
  await fgcpPortsA.fill("1-24,access,20\n26,access,30");
  await page.getByLabel("Dải access/trunk Switch B", { exact: true }).fill("22-24,trunk,20+30,30");
  await step(/Review & Export/);
  await reviewIssue(/Bỏ port26 khỏi dải access\/trunk/).press("Enter");
  await expectFocus("field-deployment.a.ports");
  assert.equal(await fgcpPortsA.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)), "26,access,30");
  await fgcpPortsA.fill("1-24,access,20");
  const fgcpSwitchInput = page.getByLabel("Kết quả kết nối hai FortiSwitch", { exact: true });
  const fgcpReadSwitches = page.getByRole("button", { name: "Đọc trạng thái hai FortiSwitch", exact: true });
  const fgcpSwitches = ["lab-fgcp-b(Primary) # execute switch-controller get-conn-status", "Managed-devices in current vdom root:",
    "FortiLink interface : fortilink", "SWITCH-ID VERSION STATUS FLAG ADDRESS JOIN-TIME SERIAL",
    "S124FTTEST000001 v7.6.8 (1164) Authorized/Up 2 169.254.1.2 Tue Jun 23 04:38:44 2026 S124FTTEST000001",
    "S148FTTEST000002 v7.6.8 (1164) Authorized/Up 2 169.254.1.3 Tue Jun 23 04:38:44 2026 S148FTTEST000002",
    "Managed-Switches: 2 (UP: 0 DOWN: 2 MAX: 196)", "lab-fgcp-b(Primary) #"].join("\n");
  await fgcpSwitchInput.fill(fgcpSwitches.replace("169.254.1.3", "192.0.2.2"));
  await fgcpReadSwitches.click();
  await expectFocus("field-deployment.observation");
  await fgcpSwitchInput.fill(fgcpSwitches);
  await fgcpReadSwitches.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /Đã đối chiếu model FS-124G-FPOE \(A\)/ }).check();
  await step(/Review & Export/);
  await page.locator(".file-list").getByText("Nạp một lần trên Primary lab-fgcp-b sau khi xác minh HA và hai FortiSwitch.", { exact: true }).waitFor();
  const fgcpPackage = await downloadBundle("lab-fgcp-a-review.zip");
  assert.deepEqual(Object.keys(fgcpPackage).sort(), ["00-preflight-readonly.txt", "06-fgcp-fortilink-vlans-ports.cli", "review-checklist.md"]);
  assert.match(fgcpPackage["06-fgcp-fortilink-vlans-ports.cli"], /edit "S124FTTEST000001"[\s\S]*edit "S148FTTEST000002"[\s\S]*set allowed-vlans "USERS" "quarantine"/);
  assert.match(fgcpPackage["review-checklist.md"], /Primary đã đọc là lab-fgcp-b/);
  const fgcpDraft = await saveDraft("lab-fgcp-a-draft.json");
  assert.doesNotMatch(fgcpDraft.toString("utf8"), /haObservation|169\.254|FG181FTLAB|Authorized\/Up|prepReviewed|reviewed/i);
  await stageDraft(fgcpDraft);
  await openDraft();
  assert.equal(await topology.inputValue(), "fgcp-fortilink");
  await step(/Interfaces/);
  assert.equal(await fgcpPortsA.inputValue(), "1-24,access,20");
  assert.equal(await page.getByLabel("Switch A nối FortiGate B · port25", { exact: true }).inputValue(), "port26");
  assert.equal(await page.getByRole("button", { name: "Tải VLAN và cổng hai switch", exact: true }).count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-60F");
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-branch-a");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  await nodeB.fill("lab-branch-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("64");
  const wanMonitor = page.getByLabel("Cổng WAN trên cả hai node", { exact: true });
  assert.equal(await wanMonitor.locator('option[value="internal4"]').count(), 0);
  await wanMonitor.selectOption("wan1");
  const branchPreparation = page.getByText("Đọc cấu hình từng node trước khi ghép", { exact: true });
  if (!await branchPreparation.evaluate((summary) => summary.parentElement.open)) await branchPreparation.click();
  function branchPrep(serial, attached, {
    product = "FortiGate-60F", release = "v7.6.8,build3744", lan = "internal",
    retained = ["internal1"], heartbeat = ["internal4", "internal5"], oob,
  } = {}) {
    const echo = (command) => `${product} # ${command}`;
    const ports = [...heartbeat, ...(oob ? [oob] : [])];
    const members = [...retained, ...(attached ? heartbeat : [])];
    const references = ports.flatMap((port) => [echo(`diagnose sys cmdb refcnt show system.interface.name ${port}`),
      attached && heartbeat.includes(port)
        ? `entry used in table system.virtual-switch:name '${lan}' entry port:name '${port}' (From 'global')`
        : "The total reference number is 0"]);
    return [echo("get system status"), `Version: ${product} ${release},261022 (GA.M)`,
      `Serial-Number: ${serial}`, `Hostname: ${product}`, "Operation Mode: NAT", "Current virtual domain: root",
      "Virtual domain configuration: disable", "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Current HA mode: standalone",
      echo("show system virtual-switch"), "config system virtual-switch", `edit "${lan}"`, 'set physical-switch "sw0"',
      "config port", ...members.flatMap((port) => [`edit "${port}"`, "next"]),
      "end", "next", "end", echo("show system switch-interface"), "config system switch-interface", "end",
      echo("show system interface"), "config system interface", `edit "${lan}"`, 'set vdom "root"', "set type hard-switch", "next",
      ...ports.flatMap((port) => [`edit "${port}"`, 'set vdom "root"', "set type physical", "next"]),
      "end", echo("show system dhcp server"), "config system dhcp server", "edit 1", `set interface "${lan}"`,
      "next", "end", ...references, echo("")].join("\n");
  }
  const branchA = "FG60FTST00000001";
  const branchB = "FG60FTST00000002";
  const nodePrepA = page.getByLabel("Kết quả chuẩn bị node A", { exact: true });
  const nodePrepB = page.getByLabel("Kết quả chuẩn bị node B", { exact: true });
  const readNodePrepA = page.getByRole("button", { name: "Đọc cấu hình node A", exact: true });
  const readNodePrepB = page.getByRole("button", { name: "Đọc cấu hình node B", exact: true });
  const branchReview = page.getByRole("checkbox", { name: /Hai máy mới cùng FG-60F/ });
  const branchCaptureA = branchPrep(branchA, true);
  const branchPreviewA = previewSection("01-ha-node-a.md");
  const branchPreviewB = previewSection("02-ha-node-b.md");
  const branchCleanup = branchPreviewA.getByRole("heading", { name: /Giải phóng cổng heartbeat/ });
  await nodePrepA.fill(branchCaptureA);
  await readNodePrepA.click();
  await branchCleanup.waitFor();
  await nodePrepA.fill(branchCaptureA.replace("entry used in table system.virtual-switch:name 'internal' entry port:name 'internal4' (From 'global')",
    "entry used in table firewall.policy:policyid '39' entry srcintf:name 'internal4' (From VDOM: 'root')"));
  await readNodePrepA.click();
  assert.equal(await nodePrepA.getAttribute("aria-invalid"), "true");
  assert.equal(await branchCleanup.count(), 0);
  await branchReview.check();
  assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);
  await nodePrepA.fill(branchCaptureA);
  await readNodePrepA.click();
  await page.getByText(/Tháo internal4, internal5 khỏi internal/).waitFor();
  assert.equal(await branchReview.isChecked(), false);
  await branchPreviewA.getByRole("button", { name: "Sao chép bước 1", exact: true }).click();
  assert.match(await page.evaluate(() => window.lastCopiedText), /config system virtual-switch[\s\S]*delete "internal4"[\s\S]*delete "internal5"/);
  assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);
  await nodePrepB.fill(branchPrep(branchA, false));
  await readNodePrepB.click();
  await page.getByText(/Serial trùng thiết bị còn lại/).first().waitFor();
  await nodePrepB.fill(branchPrep(branchB, false));
  await readNodePrepB.click();
  assert.equal(await branchReview.isChecked(), false);
  assert.equal(await branchCleanup.count(), 1);
  assert.doesNotMatch(await branchPreviewB.textContent(), /\bdelete /);
  assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);
  await branchReview.check();
  await step(/Review & Export/);
  const nodeGuideA = await download("01-ha-node-a.md");
  const nodeGuideB = await download("02-ha-node-b.md");
  assert.match(nodeGuideA, /FG60FTST00000001[\s\S]*delete "internal4"[\s\S]*delete "internal5"[\s\S]*set hbdev "internal4" 150 "internal5" 100/);
  assert.doesNotMatch(nodeGuideA, /config system dhcp|delete "internal1"/);
  assert.doesNotMatch(nodeGuideB, /delete "internal/);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  await step(/Interfaces/);
  function branchCluster(side) {
    return fgcpStatus(side).replaceAll("lab-fgcp", "lab-branch").replaceAll("FortiGate-1801F", "FortiGate-60F")
      .replaceAll(fgcpSerialA, branchA).replaceAll(fgcpSerialB, branchB)
      .replaceAll("ha1: physical/10000full", "internal4: physical/1000auto")
      .replaceAll("ha2: physical/10000full", "internal5: physical/1000auto");
  }
  await fgcpInput.fill(branchCluster("b"));
  await fgcpRead.click();
  await page.getByText("Primary lab-branch-b", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: /Các cổng đã Up trên cả hai node/ }).check();
  await step(/Review & Export/);
  assert.match(await download("04-ha-link-monitor.cli"), /set monitor "wan1"/);
  assert.doesNotMatch(await download("03-ha-cluster-baseline.cli"), /set hostname/);
  await step(/Interfaces/);
  await page.getByRole("button", { name: "Xóa kết quả FGCP", exact: true }).click();
  assert.equal(await branchCleanup.count(), 0);
  assert.equal(await nodePrepA.count(), 0);
  assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);
  await fgcpInput.fill(branchCluster("b"));
  await fgcpRead.click();
  await page.getByText("Primary lab-branch-b", { exact: true }).waitFor();
  await step(/Thiết bị/);
  await topology.selectOption("fgcp-fortilink");
  await step(/Interfaces/);
  await nodeB.fill("lab-branch-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("64");
  await page.getByLabel("Model Switch A", { exact: true }).selectOption("FS-108F");
  await page.getByLabel("Model Switch B", { exact: true }).selectOption("FS-108F-POE");
  assert.equal(await page.getByLabel("Switch A nối FortiGate A · a", { exact: true }).inputValue(), "port8");
  assert.equal(await page.getByLabel("Switch A nối FortiGate B · a", { exact: true }).inputValue(), "port7");
  assert.equal(await page.getByLabel("Cổng ISL trên Switch B", { exact: true }).inputValue(), "port6");
  await fgcpInput.fill(branchCluster("b"));
  await fgcpRead.click();
  await page.getByText("Primary lab-branch-b", { exact: true }).waitFor();
  await fgcpAggregateInput.fill(fgcpAggregate("b", false).replaceAll("lab-fgcp", "lab-branch").replace('set member "port21"', 'set member "a"'));
  await fgcpReadAggregate.click();
  await expectFocus("field-deployment.prepReviewed");
  await page.locator('[id="field-deployment.prepReviewed"]').check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  assert.match(await download("05-fgcp-fortilink-split.cli"), /set member "a" "b"[\s\S]*set fortilink-split-interface enable/);
  assert.match(await download("review-checklist.md"), /FortiLink và ISL RJ45 1G/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-100F");
  await firmware.selectOption("7.6.7");
  await hostname.fill("lab-100f-a");
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  const fortiBatch = page.locator("#forti-network-batch");
  await captureClipboard();
  assert.equal(await fortiBatch.getByRole("button", { name: "Áp dụng vào thiết kế", exact: true }).count(), 0);
  await fortiBatch.getByRole("button", { name: "Thêm cổng", exact: true }).click();
  const fortiPortRow = fortiBatch.getByRole("group", { name: "Dòng 1 · Cổng vật lý", exact: true });
  await fortiPortRow.getByLabel("Cổng hoặc dải cổng", { exact: true }).fill("wan2");
  await fortiPortRow.getByLabel("Alias", { exact: true }).fill("Uplink site");
  const fortiLiveCli = await copyCli("02-interfaces.cli");
  assert.match(fortiLiveCli, /edit "wan2"[\s\S]*set alias "Uplink site"/);
  const fortiLiveCidr = fortiPortRow.getByLabel("IPv4/CIDR", { exact: true });
  await fortiLiveCidr.fill("192.0.2.999/24");
  assert.equal(await fortiPortRow.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.equal(await cliPreview("01-baseline.cli").count(), 1);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  assert.equal(await fortiPortRow.getByLabel("Cổng hoặc dải cổng", { exact: true }).inputValue(), "wan2");
  assert.equal(await fortiPortRow.getByLabel("Alias", { exact: true }).inputValue(), "Uplink site");
  assert.equal(await fortiLiveCidr.inputValue(), "192.0.2.999/24");
  await fortiLiveCidr.fill("");
  assert.equal(await copyCli("02-interfaces.cli"), fortiLiveCli);
  await fortiLiveCidr.fill("192.0.2.");
  await step(/Thiết bị/);
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  await nodeB.fill("lab-100f-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("64");
  await page.getByLabel("Cổng heartbeat 2", { exact: true }).selectOption("port12");
  await page.getByLabel("Priority heartbeat 2", { exact: true }).fill("80");
  await page.getByLabel("Priority node A", { exact: true }).fill("200");
  assert.equal(await fortiLiveCidr.inputValue(), "192.0.2.");
  assert.equal(await fortiPortRow.getByLabel("Alias", { exact: true }).inputValue(), "Uplink site");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  const sharedPort = fortiPortRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await fortiLiveCidr.fill("");
  await sharedPort.fill("port12");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  assert.equal(await sharedPort.inputValue(), "port12");
  assert.match(await copyCli("02-interfaces.cli"), /edit "port12"[\s\S]*set alias "Uplink site"/);
  await sharedPort.fill("wan2");
  assert.equal(await copyCli("02-interfaces.cli"), fortiLiveCli);
  await step(/Thiết bị/);
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  assert.equal(await sharedPort.inputValue(), "wan2");
  assert.equal(await page.getByLabel("Cổng heartbeat 2", { exact: true }).inputValue(), "port12");
  assert.match(await copyCli("02-interfaces.cli"), /edit "wan2"[\s\S]*set alias "Uplink site"/);
  await page.getByRole("checkbox", { name: /Hai máy mới cùng FG-100F/ }).check();
  await step(/Review & Export/);
  assert.match(await download("01-ha-node-a.md"), /7\.6\.7 build 3704[\s\S]*set hbdev "ha1" 150 "port12" 80[\s\S]*set priority 200/);
  const sharedBaselinePreview = await cliPreview("03-ha-cluster-baseline.cli").textContent();
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  const newHaTranscript = fgcpStatus("b").replaceAll("lab-fgcp", "lab-100f")
    .replaceAll("FortiGate-1801F", "FortiGate-100F").replace("v7.6.8,build3744", "v7.6.7,build3704")
    .replaceAll("ha1: physical/10000full", "ha1: physical/1000full")
    .replaceAll("ha2: physical/10000full", "port12: physical/1000full");
  await fgcpInput.fill(newHaTranscript);
  await fgcpRead.click();
  await page.getByText("Primary lab-100f-b", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: /Đã đối chiếu cổng và phụ thuộc trên FortiGate đích/ }).check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  assert.equal(await haPreviewPanel.getByRole("button", { name: "CLI", exact: true }).getAttribute("aria-pressed"), "true");
  assert.match(await download("02-interfaces.cli"), /edit "wan2"[\s\S]*set alias "Uplink site"/);
  const sharedBaselineFile = await download("03-ha-cluster-baseline.cli");
  assert.doesNotMatch(sharedBaselineFile, /set hostname/);
  assert.equal(sharedBaselinePreview, sharedBaselineFile);
  await step(/Interfaces/);
  await fortiBatch.getByRole("button", { name: "Thêm LACP", exact: true }).click();
  const fortiLagRow = fortiBatch.getByRole("group", { name: "Dòng 2 · LACP", exact: true });
  await fortiLagRow.getByLabel("Tên aggregate", { exact: true }).fill("lag-data");
  await fortiLagRow.getByLabel("Member hoặc dải cổng", { exact: true }).fill("port1-2");
  await fortiLagRow.getByLabel("Chế độ LACP", { exact: true }).selectOption("active");
  await fortiBatch.getByRole("button", { name: "Thêm VLAN", exact: true }).click();
  const fortiVlanRow = fortiBatch.getByRole("group", { name: "Dòng 3 · VLAN", exact: true });
  await fortiVlanRow.getByLabel("Tên VLAN", { exact: true }).fill("users");
  await fortiVlanRow.getByLabel("Interface cha", { exact: true }).selectOption("lag-data");
  await fortiVlanRow.getByLabel("VLAN ID", { exact: true }).fill("20");
  await fortiVlanRow.getByLabel("Alias", { exact: true }).fill("Users");
  await fortiVlanRow.getByLabel("IPv4/CIDR", { exact: true }).fill("192.0.2.1/24");
  await page.getByLabel("LACP trên Secondary", { exact: true }).selectOption("disable");
  const fgcpLiveCli = await copyCli("02-interfaces.cli");
  assert.match(fgcpLiveCli, /edit "lag-data"[\s\S]*set member "port1" "port2"[\s\S]*edit "users"[\s\S]*set interface "lag-data"/);
  assert.equal(await page.getByRole("checkbox", { name: "Kèm bảng cổng, LAN, DHCP và NTP từ cùng console Primary", exact: true }).isChecked(), true);
  await captureClipboard();
  const fgcpCommands = fgcpInput.locator("xpath=ancestor::fieldset[1]").locator(".readonly-commands")
    .filter({ hasText: "get system ha status" });
  await fgcpCommands.getByRole("button", { name: "Sao chép lệnh kiểm tra", exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopiedText?.trim()), [
    "get system status", "get system ha status", "show system interface", "show system virtual-switch",
    "show system switch-interface", "show system dhcp server", "show system ntp",
  ].join("\n"));
  const primaryPrompt = "lab-100f-b(Primary) #";
  const primaryConsole = [
    newHaTranscript.split("\n").slice(0, -1).join("\n"), `${primaryPrompt} show system interface`, "config system interface",
    ...["port1", "port2", "wan2"].flatMap((port) => [`edit "${port}"`, 'set vdom "root"', "set type physical", "next"]),
    "end", `${primaryPrompt} show system virtual-switch`, "config system virtual-switch", 'edit "lan"', 'set physical-switch "sw0"',
    "config port", 'edit "port1"', "next", 'edit "port3"', "next", "end", "next", "end",
    `${primaryPrompt} show system switch-interface`, "config system switch-interface", "end",
    `${primaryPrompt} show system dhcp server`, "config system dhcp server",
    "edit 7", 'set interface "port2"', "next", "edit 8", 'set interface "lan"', "next", "end",
    `${primaryPrompt} show system ntp`, "config system ntp", "set server-mode disable", "end", primaryPrompt,
  ].join("\n");
  await fgcpInput.fill(primaryConsole.replace(`${primaryPrompt} show system dhcp server`, "lab-100f-a(Secondary) # show system dhcp server"));
  await fgcpRead.click();
  assert.equal(await fgcpInput.getAttribute("aria-invalid"), "true");
  assert.equal(await page.getByText("Primary lab-100f-b", { exact: true }).count(), 0);
  assert.equal(await preparePorts.count(), 0);
  await fgcpInput.fill(primaryConsole);
  await fgcpRead.click();
  await page.getByText("Primary lab-100f-b", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Xem dữ liệu cổng và phương án dọn", exact: true }).click();
  assert.equal(await showOutput.isVisible(), true);
  assert.equal(await showOutput.inputValue(), "");
  await preparePorts.click();
  assert.equal(await page.getByLabel("ID DHCP server", { exact: true }).inputValue(), "7");
  const haCleanupConfirm = page.locator('[id="field-factory.confirmed"]');
  assert.equal(await haCleanupConfirm.isChecked(), false);
  await haCleanupConfirm.check();
  await page.getByRole("checkbox", { name: /Đã đối chiếu cổng và phụ thuộc trên FortiGate đích/ }).check();
  await step(/Review & Export/);
  const haCleanup = await download("00-factory-cleanup.cli");
  assert.match(haCleanup, /delete 7\b/);
  assert.match(haCleanup, /delete "port1"/);
  assert.doesNotMatch(haCleanup, /delete 8\b|delete "port3"|delete "lan"/);
  assert.equal(await download("02-interfaces.cli"), fgcpLiveCli);
  const sharedHaDraft = await saveDraft("lab-100f-a-draft.json");
  assert.match(sharedHaDraft.toString("utf8"), /"heartbeatPriority2":\s*"80"/);
  assert.doesNotMatch(sharedHaDraft.toString("utf8"), /sourceSerial|haObservation|haPrepReviewed/);
  await stageDraft(sharedHaDraft);
  await openDraft();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-VM64-KVM");
  assert.equal(await firmware.inputValue(), "7.6.7");
  await topology.selectOption("standalone");
  assert.equal(await topology.locator('option[value="fortigate-ha"]').count(), 1);
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-fgvm-a");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "3744");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  await nodeB.fill("lab-fgvm-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("VM-FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("74");
  const vmHeartbeat = page.getByLabel("vNIC heartbeat", { exact: true });
  assert.equal(await vmHeartbeat.inputValue(), "port4");
  await vmHeartbeat.selectOption("port3");
  await page.getByRole("button", { name: /Thêm cổng ảo/ }).click();
  const vmDataPort = page.getByLabel("Cổng ảo", { exact: true });
  assert.equal(await vmDataPort.locator('option[value="port3"]').count(), 0);
  await vmHeartbeat.selectOption("port4");
  assert.equal(await vmDataPort.locator('option[value="port3"]').count(), 1);
  assert.equal(await vmDataPort.locator('option[value="port4"]').count(), 0);
  await vmDataPort.selectOption("port2");
  const vmHeartbeatAddress = page.getByLabel("IPv4/CIDR heartbeat node A", { exact: true });
  await vmHeartbeatAddress.fill("198.51.100.1/30");
  await page.getByText(/198\.51\.100\.2/).first().waitFor();
  await page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true }).fill("203.0.113.2/29");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-ha-node-a.md").count(), 0);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  const vmFortiSerials = ["FGVM020000000001", "FGVM020000000002"];
  const vmFortiMacs = ["02:00:00:00:0a:04", "02:00:00:00:0b:04"];
  const vmFortiFactoryHost = "FortiGate-VM64-KVM";
  function vmFortiStatus(host, serial, haMode) {
    return ["Version: FortiGate-VM64-KVM v7.6.8,build3744,260710 (GA.M)", `Serial-Number: ${serial}`, `Hostname: ${host}`,
      "Firmware Signature: certified", "License Status: Valid", "VM Resources: 2 CPU/2 allowed, 4096 MB RAM", "Operation Mode: NAT",
      "Current virtual domain: root", "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Virtual domain configuration: disable",
      `Current HA mode: ${haMode}`];
  }
  function vmFortiPreparation(side) {
    const prompt = `${vmFortiFactoryHost} #`;
    return [`${prompt} get system status`, ...vmFortiStatus(vmFortiFactoryHost, vmFortiSerials[side], "standalone"),
      `${prompt} diagnose netlink interface list port4`, "if=port4 family=00 type=1 index=6 mtu=1500 link=0 master=0",
      "flags=up broadcast multicast", `Qdisc=mq hw_addr=${vmFortiMacs[side]} broadcast_addr=ff:ff:ff:ff:ff:ff`,
      `${prompt} show full-configuration system interface port4`, "config system interface", '    edit "port4"',
      '        set vdom "root"', "        set vrf 0", "        set mode static", "        set type physical", "        set status up",
      "        set ip 0.0.0.0 0.0.0.0", "        unset allowaccess", "        set secondary-IP disable", "        set dhcp-relay-service disable",
      "        config ipv6", "            set ip6-mode static", "            set ip6-address ::/0", "            unset ip6-allowaccess",
      "            set ip6-send-adv disable", "            set autoconf disable", "        end", "    next", "end",
      `${prompt} diagnose sys cmdb refcnt show system.interface.name port4`, "The total reference number is 0", prompt].join("\n");
  }
  function vmFortiJoined(side) {
    const host = side === 0 ? "lab-fgvm-a" : "lab-fgvm-b";
    const role = side === 0 ? "secondary" : "primary";
    const prompt = `${host} (${side === 0 ? "Secondary" : "Primary"}) #`;
    const primary = `Primary: ${vmFortiSerials[1]}, HA operating index = 0`;
    const secondary = `Secondary: ${vmFortiSerials[0]}, HA operating index = 1`;
    return [`${prompt} get system status`, ...vmFortiStatus(host, vmFortiSerials[side], `a-p, ${role}`),
      `${prompt} get system ha status`, "HA Health Status: OK", "Model: FortiGate-VM64-KVM", "Mode: HA A-P",
      "Group Name: VM-FGCP-LAB", "Group ID: 74", "Cluster state change time: 2026-07-10 01:23:45",
      "ses_pickup: enable, ses_pickup_delay=disable", "override: disable",
      `unicast_hb: peerip=198.51.100.${2 - side}, myip=198.51.100.${side + 1}, hasync_port='port4'`, "Configuration Status:",
      `${vmFortiSerials[1]}(updated 2 seconds ago): in-sync`, `${vmFortiSerials[0]}(updated 2 seconds ago): in-sync`, "HBDEV stats:",
      `${vmFortiSerials[1]}(updated 2 seconds ago):`, "port4: physical/1000auto, up",
      `${vmFortiSerials[0]}(updated 2 seconds ago):`, "port4: physical/1000auto, up", "number of member: 2",
      `lab-fgvm-a, ${vmFortiSerials[0]}, HA cluster index = 1`, `lab-fgvm-b, ${vmFortiSerials[1]}, HA cluster index = 0`,
      "number of vcluster: 1", `vcluster 1: ${side === 0 ? "standby" : "work"} 198.51.100.2`,
      ...(side === 0 ? [secondary, primary] : [primary, secondary]), `${prompt} show system interface port4`,
      "config system interface", 'edit "port4"', 'set vdom "root"', `set ip 198.51.100.${side + 1} 255.255.255.252`,
      "set type physical", "next", "end", prompt].join("\n");
  }

  await step(/Interfaces/);
  const vmFortiPrep = ["A", "B"].map((side) => page.getByLabel(`CLI chuẩn bị node ${side}`, { exact: true }));
  const vmFortiReadPrep = ["A", "B"].map((side) => page.getByRole("button", { name: `Đọc console ${side}`, exact: true }));
  const vmFortiPrepReview = page.getByRole("checkbox", { name: /Tôi đã đối chiếu MAC vNIC/ });
  await vmFortiPrep[0].fill(vmFortiPreparation(0));
  await vmFortiReadPrep[0].click();
  await page.getByText(new RegExp(vmFortiMacs[0])).first().waitFor();
  await vmFortiPrep[1].fill(vmFortiPreparation(1).replace(vmFortiSerials[1], vmFortiSerials[0]));
  await vmFortiReadPrep[1].click();
  assert.ok(!(await vmFortiPrepReview.count()) || await vmFortiPrepReview.isDisabled());
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-ha-node-a.md").count(), 0);
  assert.match(await cliStep("02-ha-node-b.md", 1).textContent(), /set ip 198\.51\.100\.2 255\.255\.255\.252/);
  assert.equal(await cliStep("02-ha-node-b.md", 2).textContent(), "config system ha\n    set mode a-p\n");
  assert.match(await cliStep("02-ha-node-b.md", 3).textContent(), /set unicast-hb-peerip 198\.51\.100\.1/);
  await haPreviewPanel.getByRole("button", { name: "Thiết lập HA", exact: true }).click();
  const vmHaDesign = haPreviewPanel.getByRole("region", { name: "FortiGate-VM HA Active/Passive", exact: true });
  assert.match(await vmHaDesign.innerText(), /198\.51\.100\.1\/30[\s\S]*198\.51\.100\.2\/30[\s\S]*port4 · Priority 50/);
  await step(/Interfaces/);
  await vmFortiPrep[1].fill(vmFortiPreparation(1));
  await vmFortiReadPrep[1].click();
  await page.getByText(new RegExp(vmFortiMacs[1])).first().waitFor();
  await vmFortiPrepReview.check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const vmFortiSetup = await downloadBundle("lab-fgvm-a-review-partial.zip");
  assert.match(vmFortiSetup["00-preflight-readonly.txt"], /diagnose netlink interface list port4[\s\S]*get system ha status/);
  assert.equal(vmFortiSetup["03-ha-cluster-baseline.cli"], undefined);
  assert.equal(vmFortiSetup["02-interfaces.cli"], undefined);
  assert.match(vmFortiSetup["01-ha-node-a.md"], /edit "port4"[\s\S]*set ip 198\.51\.100\.1 255\.255\.255\.252[\s\S]*set hostname "lab-fgvm-a"[\s\S]*set unicast-hb-peerip 198\.51\.100\.2/);
  assert.match(vmFortiSetup["02-ha-node-b.md"], /edit "port4"[\s\S]*set ip 198\.51\.100\.2 255\.255\.255\.252[\s\S]*set hostname "lab-fgvm-b"[\s\S]*set unicast-hb-peerip 198\.51\.100\.1/);
  for (const guide of [vmFortiSetup["01-ha-node-a.md"], vmFortiSetup["02-ha-node-b.md"]]) {
    assert.match(guide, /set hbdev "port4" 50[\s\S]*set unicast-hb enable/);
    assert.doesNotMatch(guide, /^\s*set password\b/m);
  }

  await step(/Interfaces/);
  const vmFortiHa = ["A", "B"].map((side) => page.getByLabel(`Kết quả FGCP node ${side}`, { exact: true }));
  const vmFortiIdentify = ["A", "B"].map((side) => page.getByRole("button", { name: `Đọc trạng thái node ${side}`, exact: true }));
  await vmFortiHa[0].fill(vmFortiJoined(0));
  await vmFortiIdentify[0].click();
  await vmFortiHa[1].fill(vmFortiJoined(1).replace("peerip=198.51.100.1", "peerip=198.51.100.3"));
  await vmFortiIdentify[1].click();
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  await vmFortiHa[1].fill(vmFortiJoined(1));
  await vmFortiIdentify[1].click();
  await page.getByText(/Primary đã đối chiếu.*lab-fgvm-b/).waitFor();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  const vmFortiBaseline = await download("03-ha-cluster-baseline.cli");
  assert.match(vmFortiBaseline, /config log memory setting/);
  assert.doesNotMatch(vmFortiBaseline, /set hostname|config system ha/);
  const vmFortiNetwork = await download("02-interfaces.cli");
  assert.match(vmFortiNetwork, /edit "port2"[\s\S]*set ip 203\.0\.113\.2 255\.255\.255\.248/);
  assert.doesNotMatch(vmFortiNetwork, /edit "port[14]"/);
  assert.match(await download("review-checklist.md"), /lab-fgvm-b/);
  const vmFortiDraft = await saveDraft("lab-fgvm-a-draft.json");
  assert.match(vmFortiDraft.toString("utf8"), /198\.51\.100\.1\/30/);
  assert.doesNotMatch(vmFortiDraft.toString("utf8"), /FGVM02000000000|02:00:00:00:0[ab]:04|haPrepReviewed|vmPreparation|vmStatus|virtualPortsReviewed/);
  await stageDraft(vmFortiDraft);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await vmHeartbeat.inputValue(), "port4");
  assert.equal(await vmHeartbeatAddress.inputValue(), "198.51.100.1/30");
  assert.equal(await vmDataPort.inputValue(), "port2");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-ha-node-a.md").count(), 0);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  await step(/Interfaces/);
  for (const side of [0, 1]) {
    await vmFortiHa[side].fill(vmFortiJoined(side));
    await vmFortiIdentify[side].click();
  }
  await page.getByText(/Primary đã đối chiếu.*lab-fgvm-b/).waitFor();
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").isEnabled(), true);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-VM64-HV");
  await topology.selectOption("standalone");
  await firmware.selectOption("7.6.7");
  assert.equal(await topology.locator('option[value="fortigate-ha"]').count(), 1);
  await firmware.selectOption("7.4.12");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "2902");
  await hostname.fill("lab-hv-a");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  await nodeB.fill("lab-hv-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("VM-FGCP-LAB");
  await groupId.fill("74");
  assert.equal(await vmHeartbeat.inputValue(), "port4");
  await vmHeartbeatAddress.fill("198.51.100.1/30");
  await page.getByText(/Hyper-V Server 2019.*Get-VMNetworkAdapter.*external vSwitch/).waitFor();
  await captureClipboard();
  for (const [side, file] of ["01-ha-node-a.md", "02-ha-node-b.md"].entries()) {
    assert.match(await cliStep(file, 1).textContent(), new RegExp(`set ip 198\\.51\\.100\\.${side + 1} 255\\.255\\.255\\.252`));
    const haSettings = await cliStep(file, 3).textContent();
    assert.match(haSettings, new RegExp(`set unicast-hb-peerip 198\\.51\\.100\\.${2 - side}`));
    await previewSection(file).getByRole("button", { name: "Sao chép bước 3", exact: true }).click();
    assert.equal(await page.evaluate(() => window.lastCopiedText), haSettings);
  }
  const hyperVBaseline = await copyCli("03-ha-cluster-baseline.cli");
  assert.match(hyperVBaseline, /config log memory setting/);
  await vmHeartbeatAddress.fill("198.51.100.0/30");
  assert.equal(await cliStep("01-ha-node-a.md", 3).count(), 0);
  assert.equal(await copyCli("03-ha-cluster-baseline.cli"), hyperVBaseline);
  await vmHeartbeatAddress.fill("198.51.100.1/30");
  assert.match(await cliStep("02-ha-node-b.md", 3).textContent(), /set unicast-hb-peerip 198\.51\.100\.1/);

  await page.getByRole("button", { name: /Thêm cổng ảo/ }).click();
  assert.equal(await vmDataPort.locator('option[value="port4"]').count(), 0);
  await vmDataPort.selectOption("port2");
  await page.getByLabel("IPv4/CIDR (tùy chọn)", { exact: true }).fill("203.0.113.2/29");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-ha-node-a.md").count(), 0);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);

  const asHyperV = (capture) => capture.replaceAll("FortiGate-VM64-KVM", "FortiGate-VM64-HV").replaceAll("lab-fgvm-", "lab-hv-")
    .replaceAll("v7.6.8,build3744", "v7.4.12,build2902");
  await step(/Interfaces/);
  await vmFortiPrep[0].fill(vmFortiPreparation(0));
  await vmFortiReadPrep[0].click();
  await page.getByText(/Kết quả cần đúng FG-VM64-HV/).waitFor();
  for (const side of [0, 1]) {
    await vmFortiPrep[side].fill(asHyperV(vmFortiPreparation(side)));
    await vmFortiReadPrep[side].click();
  }
  await vmFortiPrepReview.check();
  await step(/Review & Export/);
  assert.match(await download("01-ha-node-a.md"), /set hostname "lab-hv-a"[\s\S]*set unicast-hb-peerip 198\.51\.100\.2/);
  assert.match(await download("02-ha-node-b.md"), /set hostname "lab-hv-b"[\s\S]*set unicast-hb-peerip 198\.51\.100\.1/);

  await step(/Interfaces/);
  await vmFortiHa[0].fill(asHyperV(vmFortiJoined(0)));
  await vmFortiIdentify[0].click();
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  await vmFortiHa[1].fill(asHyperV(vmFortiJoined(1)));
  await vmFortiIdentify[1].click();
  await page.getByText(/Primary đã đối chiếu.*lab-hv-b/).waitFor();
  await page.getByLabel("Xác nhận ánh xạ vNIC", { exact: true }).selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("03-ha-cluster-baseline.cli"), hyperVBaseline);
  assert.equal(await download("02-interfaces.cli"), vmFortiNetwork);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-201G");
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-isolated");
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  await openPortSelection(page);
  await page.getByRole("button", { name: /Thêm cổng vật lý/i }).click();
  await page.getByLabel("Cổng vật lý", { exact: true }).selectOption("port9");
  await page.getByLabel("Alias (tùy chọn)", { exact: true }).fill("Standalone uplink");
  await fortiBatch.getByRole("button", { name: "Thêm cổng", exact: true }).click();
  await fortiPortRow.getByLabel("Cổng hoặc dải cổng", { exact: true }).fill("port10");
  await fortiLiveCidr.fill("203.0.113.");
  await step(/Thiết bị/);
  assert.equal(await topology.locator('option[value="fortilink-managed"]').isEnabled(), true);
  await topology.selectOption("fortilink-managed");
  await step(/Interfaces/);
  const separateVlans = page.getByLabel("VLAN trên FortiLink", { exact: true });
  await page.getByLabel("Model FortiSwitch", { exact: true }).selectOption("FS-124F");
  await separateVlans.fill("991,STORAGE");
  assert.equal(await fortiBatch.count(), 0);
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  assert.equal(await fortiLiveCidr.inputValue(), "203.0.113.");
  assert.equal(await page.getByLabel("Alias (tùy chọn)", { exact: true }).inputValue(), "Standalone uplink");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await fortiLiveCidr.fill("203.0.113.10/24");
  const standaloneOnlyCli = await copyCli("02-interfaces.cli");
  assert.match(standaloneOnlyCli, /set alias "Standalone uplink"/);
  assert.match(standaloneOnlyCli, /edit "port10"[\s\S]*set ip 203\.0\.113\.10/);
  assert.doesNotMatch(standaloneOnlyCli, /991|STORAGE/);
  await step(/Thiết bị/);
  await topology.selectOption("fortilink-managed");
  await step(/Interfaces/);
  assert.equal(await separateVlans.inputValue(), "991,STORAGE");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await step(/Thiết bị/);
  await firmware.selectOption("7.6.6");
  await hostname.fill("lab-fortilink");
  await topology.selectOption("fortilink-managed");
  await step(/Interfaces/);
  await page.getByLabel("Model FortiSwitch", { exact: true }).selectOption("FS-124F");
  await page.getByLabel("Member FortiLink trên FortiGate", { exact: true }).selectOption("x1");
  const switchUplink = page.getByLabel("Cổng nối FortiLink trên FortiSwitch", { exact: true });
  assert.equal(await switchUplink.locator('option[value="port1"]').count(), 0);
  await switchUplink.selectOption("port25");
  const initialLink = page.getByRole("checkbox", { name: /Đã đối chiếu FortiGate standalone VDOM root/ });
  const onlineSwitch = page.getByRole("checkbox", { name: /Đã kiểm tra đúng model và cổng hai đầu/ });
  await initialLink.check();
  await step(/Review & Export/);
  const controller = await download("02-fortilink-controller.cli");
  assert.match(controller, /set switch-controller enable[\s\S]*set auto-auth-extension-device disable/);
  assert.doesNotMatch(controller, /delete|set member|config system dhcp server/);
  assert.equal(await downloadButton("03-fortilink-vlans-ports.cli").count(), 0);
  await step(/Interfaces/);
  const managedPorts = page.getByLabel("Dải access/trunk trên FortiSwitch", { exact: true });
  await page.getByLabel("VLAN trên FortiLink", { exact: true }).fill("20,USERS\n30,IOT");
  await managedPorts.fill("1-24,access,20\n25,trunk,20+30,30");
  await page.getByLabel("Serial của FortiSwitch trong bảng managed-switch", { exact: true }).fill("S124FTTEST000001");
  await onlineSwitch.check();
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-fortilink-controller.cli").count(), 0);
  assert.equal(await downloadButton("03-fortilink-vlans-ports.cli").count(), 0);
  await reviewIssue(/Bỏ port25 khỏi dải access\/trunk/).click();
  await expectFocus("field-deployment.ports");
  assert.equal(await managedPorts.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)), "25,trunk,20+30,30");
  await managedPorts.fill("1-22,access,20\n23-24,trunk,20+30,30");
  assert.equal(await onlineSwitch.isChecked(), false);
  const savedManaged = await saveDraft("lab-fortilink-draft.json");
  assert.equal(JSON.parse(savedManaged).version, 2);
  await stageDraft(savedManaged);
  await openDraft();
  assert.equal(await topology.inputValue(), "fortilink-managed");
  await step(/Interfaces/);
  assert.equal(await managedPorts.inputValue(), "1-22,access,20\n23-24,trunk,20+30,30");
  assert.equal(await initialLink.isChecked(), false);
  await onlineSwitch.check();
  await step(/Review & Export/);
  const managedPackage = await downloadBundle("lab-fortilink-review.zip");
  assert.deepEqual(Object.keys(managedPackage).sort(), ["00-preflight-readonly.txt", "03-fortilink-vlans-ports.cli", "review-checklist.md"]);
  const managedCli = managedPackage["03-fortilink-vlans-ports.cli"];
  assert.match(managedCli, /set interface "fortilink"[\s\S]*edit "S124FTTEST000001"[\s\S]*edit "port1"[\s\S]*set vlan "USERS"/);
  assert.match(managedCli, /edit "port24"\n\s+set vlan "IOT"/);
  assert.doesNotMatch(managedCli, /edit "port25"|fsw-wan1-admin|set switch-controller/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

  await step(/Interfaces/);
  const directSwitchEditor = await openSwitchEditor();
  const directLiveRow = await directSwitchEditor.add("Cổng");
  const directLivePort = directLiveRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await directLivePort.fill("25");
  await directLiveRow.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  assert.equal(await directLiveRow.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("03-fortilink-vlans-ports.cli").count(), 0);
  await directLivePort.fill("26");
  assert.equal(await onlineSwitch.isChecked(), false);
  const directLiveCli = await copyCli("03-fortilink-vlans-ports.cli");
  assert.match(directLiveCli, /edit "port26"\n\s+set vlan "USERS"/);
  const directLagRow = await directSwitchEditor.add("LACP");
  await directLagRow.getByLabel("Tên nhóm LACP", { exact: true }).fill("server-a");
  await directLagRow.getByLabel("Cổng hoặc dải cổng", { exact: true }).fill("27-28");
  await directLagRow.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  const directLagCli = await copyCli("03-fortilink-vlans-ports.cli");
  assert.match(directLagCli, /edit "server-a"\s+set type trunk\s+set mode lacp-active\s+set members "port27" "port28"/);
  assert.doesNotMatch(directLagCli, /edit "port27"|edit "port28"|set mclag enable/);
  await onlineSwitch.check();
  await step(/Review & Export/);
  assert.equal(await download("03-fortilink-vlans-ports.cli"), directLagCli);
  assert.match(await download("00-preflight-readonly.txt"), /trunk status S124FTTEST000001 server-a/);
  await step(/Interfaces/);
  await directLagRow.getByRole("button", { name: "Xóa mục 2 · LACP", exact: true }).click();
  await directLiveRow.getByRole("button", { name: "Xóa mục 1 · Cổng", exact: true }).click();

  await step(/Thiết bị/);
  await topology.selectOption("fortilink-split");
  await step(/Interfaces/);
  await page.getByLabel("VLAN chung trên FortiLink Split", { exact: true }).fill("40,BRANCH");
  await step(/Thiết bị/);
  await topology.selectOption("fortilink-managed");
  await step(/Interfaces/);
  assert.equal(await managedPorts.inputValue(), "1-22,access,20\n23-24,trunk,20+30,30");
  assert.equal(await onlineSwitch.isChecked(), false);
  await step(/Thiết bị/);
  await topology.selectOption("fortilink-split");
  await step(/Interfaces/);
  assert.equal(await page.getByLabel("VLAN chung trên FortiLink Split", { exact: true }).inputValue(), "40,BRANCH");
  await step(/Thiết bị/);
  await firmware.selectOption("7.6.7");
  assert.equal(await topology.locator('option[value="fortilink-split"]').isDisabled(), true);
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-split");
  assert.equal(await topology.inputValue(), "fortilink-split");
  await step(/Interfaces/);
  await page.getByLabel("Serial Switch A", { exact: true }).fill("s124fttest000001");
  await page.getByLabel("Model Switch A", { exact: true }).selectOption("FS-124F");
  await page.getByLabel("Model Switch B", { exact: true }).selectOption("FS-148F-POE");
  assert.equal(await page.getByLabel("Switch A nối FortiGate x1", { exact: true }).inputValue(), "port25");
  assert.equal(await page.getByLabel("Cổng ISL trên Switch A", { exact: true }).inputValue(), "port26");
  assert.equal(await page.getByLabel("Switch B nối FortiGate x2", { exact: true }).inputValue(), "port49");
  assert.equal(await page.getByLabel("Cổng ISL trên Switch B", { exact: true }).inputValue(), "port50");
  await page.getByLabel("Serial Switch B", { exact: true }).fill("S148FTTEST000002");
  assert.equal(await page.getByLabel("Serial Switch A", { exact: true }).inputValue(), "S124FTTEST000001");
  const aggregate = page.getByLabel("Kết quả cấu hình aggregate fortilink", { exact: true });
  const readAggregate = page.getByRole("button", { name: "Đối chiếu aggregate", exact: true });
  const splitAggregate = ["FortiGate-201G # show full-configuration system interface fortilink", "config system interface",
    '    edit "fortilink"', '        set vdom "root"', "        set type aggregate", "        set fortilink enable",
    '        set member "x1" "x2"', "        set allowaccess ping fabric", "        set ip 169.254.1.1 255.255.255.0",
    "    next", "end", "FortiGate-201G #"].join("\n");
  await aggregate.fill(splitAggregate.replace('"x2"', '"x3"'));
  await readAggregate.click();
  await expectFocus("field-deployment.aggregateState");
  assert.equal(await page.getByRole("button", { name: "Tải cấu hình controller", exact: true }).count(), 0);
  await aggregate.fill(splitAggregate);
  await readAggregate.click();
  await expectFocus("field-deployment.prepReviewed");
  await page.getByRole("checkbox", { name: /FortiGate standalone và FortiLink chưa quản lý switch/ }).check();
  const [splitDownload] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Tải cấu hình controller", exact: true }).click()]);
  assert.equal(splitDownload.suggestedFilename(), "02-fortilink-split-controller.cli");
  assert.equal(await splitDownload.failure(), null);
  const splitController = await readFile(await splitDownload.path(), "utf8");
  assert.match(splitController, /set lacp-mode active\n\s*set min-links 1\n\s*set fortilink-neighbor-detect fortilink\n\s*set fortilink-split-interface enable/);
  assert.doesNotMatch(splitController, /set member|config system dhcp server|set ip|delete|purge/);
  const splitVlans = page.getByLabel("VLAN chung trên FortiLink Split", { exact: true });
  await splitVlans.fill("20,USERS\n30,IOT");
  const splitPortsA = page.getByLabel("Dải access/trunk Switch A", { exact: true });
  const splitPortsB = page.getByLabel("Dải access/trunk Switch B", { exact: true });
  const splitLive = await enterSwitchRows([
    { type: "Cổng", portsA: "1-24", mode: "access", vlan: "20" },
  ], { fortilink: true });
  const splitRangeA = splitLive.group(1, "Cổng").getByLabel("Cổng switch A", { exact: true });
  assert.equal(await splitRangeA.inputValue(), "1-24");
  assert.equal(await splitPortsA.inputValue(), "");
  await splitPortsB.fill("1-23,access,30\n24-28,trunk,20+30,30\n50,access,30");
  await step(/Review & Export/);
  await reviewIssue(/Bỏ port50 khỏi dải access\/trunk/).click();
  await expectFocus("field-deployment.b.ports");
  assert.equal(await splitPortsB.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)), "50,access,30");
  await splitPortsB.fill("1-23,access,30\n24-28,trunk,20+30,30");
  const pairResult = ["lab-split # execute switch-controller get-conn-status", "Managed-devices in current vdom root:",
    "FortiLink interface : fortilink", "SWITCH-ID VERSION STATUS FLAG ADDRESS JOIN-TIME SERIAL",
    "S148FTTEST000002 v7.6.8 (1164) Authorized/Up 2 169.254.1.3 Tue Jun 23 04:38:44 2026 S148FTTEST000002",
    "S124FTTEST000001 v7.6.8 (1164) Authorized/Up 2 169.254.1.2 Tue Jun 23 04:38:44 2026 S124FTTEST000001",
    "Flags: 2=L2", "Managed-Switches: 2 (UP: 2 DOWN: 0 MAX: 96)", "lab-split #"].join("\n");
  const pairField = page.getByLabel("Kết quả kết nối hai FortiSwitch", { exact: true });
  const readPair = page.getByRole("button", { name: "Đọc trạng thái hai FortiSwitch", exact: true });
  const splitReview = page.getByRole("checkbox", { name: /Đã đối chiếu model FS-124F \(A\)/ });
  await pairField.fill(pairResult.replace("Authorized/Up", "Authorized/Down"));
  await readPair.click();
  assert.equal(await splitReview.count(), 0);
  assert.equal(await page.getByRole("button", { name: "Tải cấu hình controller", exact: true }).count(), 0);
  await pairField.fill(pairResult);
  await readPair.click();
  assert.equal(await splitReview.count(), 0);
  const appliedSplit = splitAggregate.replaceAll("FortiGate-201G #", "lab-split #").replace("    next", [
    "        set status up", "        set switch-controller-mgmt-vlan 4094",
    "        set auto-auth-extension-device disable", "        set lacp-mode active",
    "        set min-links 1", "        set fortilink-neighbor-detect fortilink", "        set fortilink-split-interface enable", "    next",
  ].join("\n"));
  await aggregate.fill(appliedSplit.replace("detect fortilink", "detect lldp"));
  await readAggregate.click();
  assert.equal(await splitReview.count(), 0);
  await aggregate.fill(appliedSplit);
  await readAggregate.click();
  await pairField.fill(pairResult);
  await readPair.click();
  await expectFocus("field-deployment.reviewed");
  await splitReview.check();
  await splitPortsB.fill("1-23,access,30\n24-29,trunk,20+30,30");
  assert.equal(await splitReview.isChecked(), false);
  const splitLiveRow = await splitLive.add("Cổng");
  await splitLiveRow.getByLabel("Cổng switch B", { exact: true }).fill("48");
  await splitLiveRow.getByLabel("VLAN chính", { exact: true }).selectOption("30");
  const splitLiveCli = await copyCli("03-fortilink-split-vlans-ports.cli");
  assert.match(splitLiveCli.split('    edit "S148FTTEST000002"')[1], /edit "port48"\n\s+set vlan "IOT"/);
  assert.doesNotMatch(splitLiveCli.split('    edit "S148FTTEST000002"')[0], /edit "port48"/);
  await splitReview.check();
  await step(/Review & Export/);
  const splitPackage = await downloadBundle("lab-split-review.zip");
  assert.deepEqual(Object.keys(splitPackage).sort(), ["00-preflight-readonly.txt", "03-fortilink-split-vlans-ports.cli", "review-checklist.md"]);
  const [splitA, splitB] = splitPackage["03-fortilink-split-vlans-ports.cli"].split('    edit "S148FTTEST000002"');
  assert.match(splitA, /edit "USERS"[\s\S]*edit "S124FTTEST000001"[\s\S]*edit "port24"\n\s+set vlan "USERS"/);
  assert.match(splitB, /edit "port29"\n\s+set vlan "IOT"[\s\S]*set untagged-vlans "quarantine"\n\s*set allowed-vlans "USERS" "quarantine"/);
  assert.doesNotMatch(splitA, /edit "port(?:25|26)"/);
  assert.doesNotMatch(splitB, /edit "port(?:49|50)"/);
  const savedSplit = await saveDraft("lab-split-draft.json");
  assert.doesNotMatch(savedSplit.toString("utf8"), /169\.254|Authorized\/Up|aggregateState|observation|reviewed/i);
  await stageDraft(savedSplit);
  await openDraft();
  assert.equal(await topology.inputValue(), "fortilink-split");
  await step(/Interfaces/);
  assert.equal(await splitPortsA.inputValue(), "");
  assert.equal(await splitRangeA.inputValue(), "1-24");
  assert.equal(await splitLiveRow.getByLabel("Cổng switch B", { exact: true }).inputValue(), "48");
  assert.equal(await page.getByRole("button", { name: "Tải VLAN và cổng hai switch", exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-40F");
  assert.equal(await firmware.inputValue(), "7.6.8");
  await hostname.fill("lab-direct");
  await topology.selectOption("fortilink-managed");
  await step(/Interfaces/);
  const directModel = page.getByLabel("Model FortiSwitch", { exact: true });
  assert.equal(await directModel.locator('option[value="FS-424E-FIBER"]').count(), 0);
  await directModel.selectOption("FS-248E-POE");
  assert.equal(await page.getByLabel("Member FortiLink trên FortiGate", { exact: true }).inputValue(), "a");
  assert.equal(await page.getByLabel("Cổng nối FortiLink trên FortiSwitch", { exact: true }).inputValue(), "port48");
  const directAggregate = page.getByLabel("Cấu hình aggregate FortiLink", { exact: true });
  const readDirectAggregate = page.getByRole("button", { name: "Đọc aggregate FortiLink", exact: true });
  const directController = page.getByRole("button", { name: "Tải cấu hình controller", exact: true });
  const directBase = splitAggregate.replaceAll("FortiGate-201G #", "lab-direct #").replace('"x1" "x2"', '"a"');
  await directAggregate.fill(directBase.replace('set member "a"', 'set member "a" "lan1"'));
  await readDirectAggregate.click();
  assert.equal(await directController.count(), 0);
  await directAggregate.fill(directBase);
  await readDirectAggregate.click();
  await expectFocus("field-deployment.linkReviewed");
  await initialLink.check();
  const [directDownload] = await Promise.all([page.waitForEvent("download"), directController.click()]);
  assert.equal(directDownload.suggestedFilename(), "02-fortilink-controller.cli");
  assert.match(await readFile(await directDownload.path(), "utf8"), /set fortilink-split-interface disable/);
  await directAggregate.fill(directBase.replace("    next", [
    "        set fortilink-split-interface disable", "        set auto-auth-extension-device disable", "    next",
  ].join("\n")));
  await readDirectAggregate.click();
  const directSerial = page.getByLabel("Serial của FortiSwitch trong bảng managed-switch", { exact: true });
  assert.equal(await directSerial.inputValue(), "");
  const directFswRows = await enterSwitchRows([
    sampleSwitchVlans[0],
    { type: "Cổng", portsA: "1-48", mode: "access", vlan: "20" },
  ], { paired: false, fortilink: true });
  const directFswRange = directFswRows.group(2, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  assert.equal(await directFswRows.group(2, "Cổng").getAttribute("aria-invalid"), "true");
  await directFswRange.fill("1-47");
  assert.equal(await directFswRows.group(2, "Cổng").getAttribute("aria-invalid"), null);
  assert.equal(await page.getByLabel("VLAN trên FortiLink", { exact: true }).inputValue(), "");
  assert.equal(await managedPorts.inputValue(), "");
  const directConn = page.getByLabel("Kết quả kết nối FortiSwitch", { exact: true });
  const readDirect = page.getByRole("button", { name: "Đọc trạng thái FortiSwitch", exact: true });
  const directOutput = [
    "lab-direct # execute switch-controller get-conn-status", "Managed-devices in current vdom root:",
    "FortiLink interface : fortilink", "SWITCH-ID VERSION STATUS FLAG ADDRESS JOIN-TIME SERIAL",
    "S248ETST00000001 v7.6.8 (1164) Authorized/Up 2 169.254.1.2 Tue Jun 23 04:38:44 2026 S248ETST00000001",
    "Managed-Switches: 1 (UP: 1 DOWN: 0 MAX: 24)", "lab-direct #",
  ].join("\n");
  await directConn.fill(directOutput.replace("169.254.1.2", "192.0.2.2"));
  await readDirect.click();
  assert.equal(await onlineSwitch.count(), 0);
  assert.equal(await directSerial.inputValue(), "");
  await directSerial.fill("S248ETST00000002");
  await directConn.fill(directOutput);
  await readDirect.click();
  await page.getByText(/Đối chiếu SWITCH-ID và SERIAL với serial đã khai báo/).waitFor();
  assert.equal(await directSerial.inputValue(), "S248ETST00000002");
  await directSerial.fill("");
  await directConn.fill(directOutput);
  await readDirect.click();
  await expectFocus("field-deployment.switchReviewed");
  assert.equal(await directSerial.inputValue(), "S248ETST00000001");
  assert.equal(await onlineSwitch.isChecked(), false);
  await onlineSwitch.check();
  const directFswPlanned = await copyCli("03-fortilink-vlans-ports.cli");
  assert.match(directFswPlanned, /edit "port47"/);
  await directFswRange.fill("1-48");
  await onlineSwitch.check();
  assert.equal(await cliPreview("03-fortilink-vlans-ports.cli").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Tải VLAN và cổng", exact: true }).count(), 0);
  await directFswRange.fill("1-47");
  assert.equal(await copyCli("03-fortilink-vlans-ports.cli"), directFswPlanned);
  await onlineSwitch.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const directPackage = await downloadBundle("lab-direct-review.zip");
  assert.doesNotMatch(directPackage["03-fortilink-vlans-ports.cli"], /edit "port48"|edit "mgmt"/);
  assert.match(directPackage["03-fortilink-vlans-ports.cli"], /edit "port47"[\s\S]*set untagged-vlans "quarantine"/);
  const directDraft = await saveDraft("lab-direct-draft.json");
  assert.doesNotMatch(directDraft.toString("utf8"), /169\.254|Authorized\/Up|"aggregate"|"observation"|linkReviewed|switchReviewed/);
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-60F");
  assert.equal(await firmware.inputValue(), "7.6.8");
  assert.equal(await topology.inputValue(), "fortilink-managed");
  await topology.selectOption("fortilink-split");
  await step(/Interfaces/);
  await page.getByLabel("Model Switch A", { exact: true }).selectOption("FS-108F");
  await page.getByLabel("Model Switch B", { exact: true }).selectOption("FS-108F-POE");
  assert.equal(await page.getByLabel("Switch A nối FortiGate a", { exact: true }).inputValue(), "port8");
  assert.equal(await page.getByLabel("Switch B nối FortiGate b", { exact: true }).inputValue(), "port8");
  assert.equal(await page.getByLabel("Cổng ISL trên Switch B", { exact: true }).inputValue(), "port7");
  await page.setViewportSize({ width: 1320, height: 900 });

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-201G");
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-mclag");
  await topology.selectOption("fortilink-mclag");
  await step(/Interfaces/);
  const mclagModel = page.getByLabel("Model của cặp FortiSwitch", { exact: true });
  assert.equal(await mclagModel.locator('option[value="FS-124F"]').count(), 0);
  await mclagModel.selectOption("FS-424E");
  await page.getByLabel("Serial Switch A", { exact: true }).fill("S424ETST00000001");
  await page.getByLabel("Serial Switch B", { exact: true }).fill("S424ETST00000002");
  assert.equal(await page.getByLabel("Cổng ICL-2 trên Switch A", { exact: true }).inputValue(), "port27");
  await page.getByLabel("Cổng ICL-2 trên Switch B", { exact: true }).selectOption("port28");
  const mclagVlans = page.getByLabel("VLAN chung trên FortiLink MCLAG", { exact: true });
  await mclagVlans.fill("20,USERS\n30,IOT");
  const mclagRows = await enterSwitchRows([
    { type: "Cổng", portsA: "1-24", portsB: "1-24", mode: "access", vlan: "20" },
  ], { fortilink: true });
  const mclagB = mclagRows.group(1, "Cổng").getByLabel("Cổng switch B", { exact: true });
  const mclagNet = "05-fortilink-mclag-vlans-ports.cli";
  const mclagEnable = "04-fortilink-mclag-enable.cli";
  assert.match(await copyCli(mclagNet), /edit "S424ETST00000002"[\s\S]*edit "port24"/);
  await mclagB.fill("1-24+28");
  assert.equal(await cliPreview(mclagNet).count(), 0);
  await mclagB.fill("1-24");
  assert.equal(await cliPreview(mclagEnable).count(), 0);
  const mclagDataLag = await mclagRows.add("LACP");
  assert.equal(await mclagDataLag.getByLabel("Phạm vi nhóm LACP", { exact: true }).inputValue(), "mclag");
  await mclagDataLag.getByLabel("Tên nhóm LACP", { exact: true }).fill("server-ab");
  await mclagDataLag.getByLabel("Cổng switch A", { exact: true }).fill("28");
  await mclagDataLag.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  assert.equal(await cliPreview(mclagNet).count(), 0);
  await mclagDataLag.getByLabel("Cổng switch B", { exact: true }).fill("27");
  const mclagPortCli = await copyCli(mclagNet);
  assert.equal(mclagPortCli.match(/set mclag enable/g)?.length, 2);
  assert.match(mclagPortCli, /edit "server-ab"[\s\S]*set members "port28"[\s\S]*edit "server-ab"[\s\S]*set members "port27"/);

  const mclagAggregate = appliedSplit.replaceAll("lab-split #", "lab-mclag #");
  const mclagPair = pairResult.replaceAll("lab-split #", "lab-mclag #")
    .replaceAll("S124FTTEST000001", "S424ETST00000001").replaceAll("S148FTTEST000002", "S424ETST00000002");
  const mclagPorts = [
    { serial: "S424ETST00000001", ports: "port26 port27", numeric: "26-27" },
    { serial: "S424ETST00000002", ports: "port26 port28", numeric: "26,28" },
  ];
  const mclagTranscript = (command, lines) => [`lab-mclag # ${command}`, ...lines, "lab-mclag #"].join("\n");
  const iclCapture = mclagTranscript("diagnose switch-controller switch-info mclag icl", ["Vdom: root",
    ...mclagPorts.flatMap(({ serial, numeric }, index) => [
      `Managed Switch : ${serial} 0`, "_FlInK1_ICL0_", `icl-ports ${numeric}`,
      `local-serial-number ${serial}`, `peer-serial-number ${mclagPorts[1 - index].serial}`,
      "Local uptime 0 days 0h:2m:6s", "Peer uptime 0 days 0h:2m:3s",
      "MCLAG-STP-mac 02:ab:cd:11:22:33", "split-brain Disabled", "Counters",
      "received keepalive packets 40", "transmited keepalive packets 42",
    ]),
  ]);
  const consistencyCapture = mclagTranscript("diagnose switch-controller switch-info mclag peer-consistency-check", ["Vdom: root",
    ...mclagPorts.flatMap(({ serial, ports }, index) => [
      `Managed Switch : ${serial} 0`, "mclag-trunk-name peer-config lacp-state stp-state local-ports remote-ports",
      `_FlInK1_ICL0_* OK UP OK ${ports} ${mclagPorts[1 - index].ports}`,
    ]),
  ]);
  const mclagRead = async (label, button, data) => {
    await page.getByLabel(label, { exact: true }).fill(data);
    await page.getByRole("button", { name: button, exact: true }).click();
  };
  const readIcl = (data) => mclagRead("Trạng thái ICL hai switch", "Đọc ICL", data);
  const readConsistency = (data) => mclagRead("Kết quả consistency của hai switch", "Đọc consistency", data);
  await mclagRead("Kết quả cấu hình aggregate fortilink", "Đối chiếu aggregate", mclagAggregate);
  await mclagRead("Kết quả kết nối hai FortiSwitch", "Đọc trạng thái hai FortiSwitch", mclagPair);
  assert.match(await copyCli("03-fortilink-mclag-icl.cli"), /edit "port28"\n\s+set lldp-profile "default-auto-mclag-icl"/);
  await readIcl(iclCapture.replace("icl-ports 26,28", "icl-ports 26-27"));
  assert.equal(await page.getByRole("button", { name: "Đọc consistency", exact: true }).count(), 0);
  await readIcl(iclCapture);
  await readConsistency(consistencyCapture.replace("OK UP OK", "OK DOWN OK"));
  assert.equal(await cliPreview(mclagEnable).count(), 0);
  await readConsistency(consistencyCapture);
  const iclReview = page.locator('[id="field-deployment.iclReviewed"]');
  await iclReview.check();
  assert.match(await copyCli(mclagEnable), /set fortilink-split-interface disable/);
  await mclagRead("Kết quả cấu hình aggregate fortilink", "Đối chiếu aggregate",
    mclagAggregate.replace("split-interface enable", "split-interface disable"));
  assert.equal(await cliPreview(mclagEnable).count(), 0);
  await mclagRead("Kết quả kết nối hai FortiSwitch", "Đọc trạng thái hai FortiSwitch", mclagPair);
  await readIcl(iclCapture);
  await readConsistency(consistencyCapture);
  await iclReview.check();
  const lagCapture = mclagTranscript("diagnose netlink aggregate name fortilink", [
    "status: up", "ports: 2", "min-links: 1", "LACP mode: active", "aggregator ID: 1", "partner key: 17",
    "partner MAC address: 02:ab:cd:11:22:33",
    ...["x1", "x2"].flatMap((port) => [`member: ${port}`, "link status: up", "LACP state: established", "actor state: ASAIEE",
      "partner state: ASAIEE", "partner port number/key/priority: 1 17 255", "partner system: 65535 02:ab:cd:11:22:33",
      "aggregator ID: 1", "MUX state: COLLECTING_DISTRIBUTING 4"]),
  ]);
  await mclagRead("Trạng thái LACP hai uplink FortiLink", "Đọc LACP", lagCapture);
  await page.locator('[id="field-deployment.reviewed"]').check();
  await step(/Review & Export/);
  assert.equal(await download(mclagNet), mclagPortCli);
  const mclagDraft = await saveDraft("lab-mclag-draft.json");
  assert.doesNotMatch(mclagDraft.toString("utf8"), /iclVerified|lagVerified|Authorized\/Up|169\.254/);
  await stageDraft(mclagDraft);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await mclagB.inputValue(), "1-24");
  assert.equal(await mclagDataLag.getByLabel("Phạm vi nhóm LACP", { exact: true }).inputValue(), "mclag");
  assert.equal(await copyCli(mclagNet), mclagPortCli);
  assert.equal(await cliPreview(mclagEnable).count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-100F");
  await firmware.selectOption("7.6.8");
  await hostname.fill("lab-fgmc-a");
  await topology.selectOption("fgcp-fortilink-mclag");
  await step(/Interfaces/);
  await nodeB.fill("lab-fgmc-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("64");
  await mclagModel.selectOption("FS-424E");
  await page.getByLabel("Serial Switch A", { exact: true }).fill("S424ETST00000001");
  await page.getByLabel("Serial Switch B", { exact: true }).fill("S424ETST00000002");
  assert.equal(await page.getByLabel("Switch B nối FortiGate B · x2", { exact: true }).inputValue(), "port26");
  assert.equal(await page.getByLabel("Cổng ICL-2 trên Switch B", { exact: true }).inputValue(), "port28");
  await mclagVlans.fill("20,USERS\n30,IOT");
  await page.getByLabel("Dải access/trunk Switch A", { exact: true }).fill("1-24,access,20");
  await page.getByLabel("Dải access/trunk Switch B", { exact: true }).fill("1-24,trunk,20+30,30");
  const fgcpMclagNetwork = "08-fgcp-fortilink-mclag-vlans-ports.cli";
  const fgcpMclagEnable = "07-fgcp-fortilink-mclag-enable.cli";
  const plannedFgcpMclag = await copyCli(fgcpMclagNetwork);
  assert.match(plannedFgcpMclag, /edit "S424ETST00000002"[\s\S]*edit "port24"\n\s+set vlan "IOT"/);
  assert.equal(await cliPreview(fgcpMclagEnable).count(), 0);
  const fgcpMclagStatus = (side) => fgcpStatus(side).replaceAll("lab-fgcp", "lab-fgmc").replaceAll("FortiGate-1801F", "FortiGate-100F")
    .replaceAll("physical/10000full", "physical/1000full");
  const fromHaMclag = (capture, side) => capture.replaceAll("lab-mclag #", `lab-fgmc-${side}(Primary) #`);
  const fgcpMclagAggregate = (side, active) => fromHaMclag(mclagAggregate, side).replace("    next", "    set lacp-ha-secondary enable\n    next")
    .replace("set fortilink-split-interface enable", `set fortilink-split-interface ${active ? "disable" : "enable"}`);
  const fgcpMclagIcl = iclCapture.replaceAll("icl-ports 26-27", "icl-ports 27-28").replaceAll("icl-ports 26,28", "icl-ports 27-28");
  const fgcpMclagConsistency = consistencyCapture.replaceAll("port26 port27", "port27 port28").replaceAll("port26 port28", "port27 port28");
  await fgcpInput.fill(fgcpMclagStatus("a"));
  await fgcpRead.click();
  await page.getByText("Primary lab-fgmc-a", { exact: true }).waitFor();
  await fgcpAggregateInput.fill(fgcpMclagAggregate("a", false));
  await fgcpReadAggregate.click();
  const fgcpMclagBootstrap = "05-fgcp-fortilink-split.cli";
  assert.match(await copyCli(fgcpMclagBootstrap), /set fortilink-split-interface enable\n\s*set lacp-ha-secondary enable/);
  await step(/Review & Export/);
  assert.equal(await downloadButton(fgcpMclagBootstrap).count(), 0);
  await step(/Interfaces/);
  await mclagRead("Kết quả kết nối hai FortiSwitch", "Đọc trạng thái hai FortiSwitch", fromHaMclag(mclagPair, "a"));
  assert.equal(await cliPreview(fgcpMclagBootstrap).count(), 0);
  assert.match(await copyCli("06-fgcp-fortilink-mclag-icl.cli"), /edit "port28"\n\s+set lldp-profile "default-auto-mclag-icl"/);
  await readIcl(fromHaMclag(fgcpMclagIcl, "a"));
  await readConsistency(fromHaMclag(fgcpMclagConsistency, "a"));
  await iclReview.check();
  assert.match(await copyCli(fgcpMclagEnable), /set fortilink-split-interface disable/);

  await fgcpInput.fill(fgcpMclagStatus("b"));
  await fgcpRead.click();
  await page.getByText("Primary lab-fgmc-b", { exact: true }).waitFor();
  assert.equal(await cliPreview(fgcpMclagEnable).count(), 0);
  assert.equal(await cliPreview("05-fgcp-fortilink-split.cli").count(), 0);
  await fgcpAggregateInput.fill(fgcpMclagAggregate("b", true));
  await fgcpReadAggregate.click();
  await mclagRead("Kết quả kết nối hai FortiSwitch", "Đọc trạng thái hai FortiSwitch", fromHaMclag(mclagPair, "b"));
  await readIcl(fromHaMclag(fgcpMclagIcl, "a"));
  assert.equal(await page.getByRole("button", { name: "Đọc consistency", exact: true }).count(), 0);
  await readIcl(fromHaMclag(fgcpMclagIcl, "b"));
  await readConsistency(fromHaMclag(fgcpMclagConsistency, "b"));
  await iclReview.check();
  await mclagRead("Trạng thái LACP hai uplink FortiLink", "Đọc LACP", fromHaMclag(lagCapture, "b"));
  await page.locator('[id="field-deployment.reviewed"]').check();
  await step(/Review & Export/);
  assert.equal(await download(fgcpMclagNetwork), plannedFgcpMclag);
  await page.locator(".file-list").getByText(/Nạp trên Primary lab-fgmc-b sau khi đối chiếu ICL/).waitFor();
  const fgcpMclagDraft = await saveDraft("lab-fgmc-a-draft.json");
  assert.doesNotMatch(fgcpMclagDraft.toString("utf8"), /mclagPrimarySerial|haObservation|lagVerified|169\.254|Authorized\/Up/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-401G");
  assert.equal(await firmware.inputValue(), "7.6.8");
  for (const mode of ["fortigate-ha", "fortilink-managed", "fortilink-split", "fortilink-mclag", "fgcp-fortilink", "fgcp-fortilink-mclag"]) {
    assert.equal(await topology.locator(`option[value="${mode}"]`).isEnabled(), true);
  }
  await hostname.fill("lab-401g-a");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  await nodeB.fill("lab-401g-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await groupId.fill("64");
  const rackHeartbeat1 = page.getByLabel("Cổng heartbeat 1", { exact: true });
  const rackHeartbeat2 = page.getByLabel("Cổng heartbeat 2", { exact: true });
  assert.equal(await rackHeartbeat1.inputValue(), "ha");
  assert.equal(await rackHeartbeat2.inputValue(), "lan6");
  assert.equal(await rackHeartbeat2.locator('option[value="lan7"],option[value="x1"],option[value="port16"]').count(), 0);
  await rackHeartbeat2.selectOption("lan5");
  await previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 2", exact: true }).click();
  assert.match(await page.evaluate(() => window.lastCopiedText), /set hbdev "ha" 150 "lan5" 100/);
  await rackHeartbeat2.selectOption("lan6");
  await page.getByText("Quản trị OOB từng node", { exact: true }).click();
  await page.getByLabel("Cổng quản trị OOB", { exact: true }).selectOption("mgmt");
  await page.getByLabel("IPv4/CIDR OOB node A", { exact: true }).fill("192.0.2.11/24");
  const oobB = page.getByLabel("IPv4/CIDR OOB node B", { exact: true });
  await oobB.fill("192.0.2.11/24");
  assert.equal(await oobB.getAttribute("aria-invalid"), "true");
  await oobB.fill("192.0.2.12/24");
  await page.getByLabel("Gateway OOB (tùy chọn)", { exact: true }).fill("192.0.2.1");
  const oobSteps = haPreviewPanel.getByRole("heading", { name: /Dành cổng cho quản trị OOB/ });
  assert.equal(await oobSteps.count(), 0);
  const rackPrepReview = page.getByRole("checkbox", { name: /Hai máy mới cùng FG-401G/ });
  await rackPrepReview.check();
  assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);

  const rackSerialA = "FG401GST00000001";
  const rackSerialB = "FG401GST00000002";
  const rackPrep = (serial, attached) => branchPrep(serial, attached, {
    product: "FortiGate-401G", lan: "lan", retained: ["lan1", "lan5"], heartbeat: ["lan6"], oob: "mgmt",
  });
  await nodePrepA.fill(rackPrep(rackSerialA, true));
  await page.getByRole("button", { name: "Đọc cấu hình node A", exact: true }).click();
  await page.getByText(/Tháo lan6 khỏi lan/).waitFor();
  await nodePrepB.fill(rackPrep(rackSerialB, false));
  await readNodePrepB.click();
  assert.equal(await oobSteps.count(), 2);
  await previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 4", exact: true }).click();
  assert.match(await page.evaluate(() => window.lastCopiedText), /edit "mgmt"\n\s+set ip 192\.0\.2\.12 255\.255\.255\.0/);
  await rackPrepReview.check();
  await previewSection("01-ha-node-a.md").getByRole("button", { name: "Sao chép bước 1", exact: true }).click();
  const fg401gCleanup = await page.evaluate(() => window.lastCopiedText);
  assert.match(fg401gCleanup, /config system virtual-switch[\s\S]*delete "lan6"/);
  assert.doesNotMatch(fg401gCleanup, /delete "lan[1-5]"|config system dhcp/);
  await step(/Review & Export/);
  assert.match(await download("01-ha-node-a.md"), /B0479[\s\S]*delete "lan6"/);
  assert.match(await download("02-ha-node-b.md"), /set ip 192\.0\.2\.12 255\.255\.255\.0[\s\S]*set gateway 192\.0\.2\.1/);
  const rackChecks = await download("00-preflight-readonly.txt");
  assert.match(rackChecks, /^diagnose debug SMC-DATE$/m);
  assert.match(rackChecks, /^diagnose sys cmdb refcnt show system\.interface\.name lan6\ndiagnose sys cmdb refcnt show system\.interface\.name mgmt$/m);
  assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
  await step(/Interfaces/);
  const rackStatus = fgcpStatus("b").replaceAll("lab-fgcp", "lab-401g").replaceAll("FortiGate-1801F", "FortiGate-401G")
    .replaceAll(fgcpSerialA, rackSerialA).replaceAll(fgcpSerialB, rackSerialB)
    .replaceAll("ha1: physical/10000full", "ha: physical/2500full")
    .replaceAll("ha2: physical/10000full", "lan6: physical/5000full");
  await fgcpInput.fill(rackStatus.replace("lan6: physical/5000full", "lan6: physical/10000full"));
  await fgcpRead.click();
  assert.equal(await page.getByRole("button", { name: "Tải baseline trên Primary", exact: true }).count(), 0);
  await fgcpInput.fill(rackStatus);
  await fgcpRead.click();
  await page.getByText("Primary lab-401g-b", { exact: true }).waitFor();
  assert.equal(await oobB.isDisabled(), true);
  assert.equal(await oobSteps.count(), 0);
  await page.getByRole("button", { name: "Xóa kết quả FGCP", exact: true }).click();
  assert.equal(await oobB.isDisabled(), true);
  assert.equal(await oobSteps.count(), 0);
  await fgcpInput.fill(rackStatus);
  await fgcpRead.click();
  await page.getByText("Primary lab-401g-b", { exact: true }).waitFor();
  await step(/Review & Export/);
  assert.match(await download("03-ha-cluster-baseline.cli"), /set diskfull overwrite/);

  await chooseVendor("cisco");
  await selectDevice(deviceModel, "C9300-24T");
  await firmware.selectOption("17.18.4");
  await hostname.fill("lab-stack");
  assert.equal(await topology.inputValue(), "standalone");
  await step(/Baseline/);
  const sshStackSetup = page.getByLabel("SSH và truy cập VTY", { exact: true });
  await sshStackSetup.selectOption("ready");
  await step(/Interfaces/);
  const stackVlans = page.getByLabel("VLAN và SVI", { exact: true });
  const stackPorts = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  const stackLacp = page.getByLabel("Nhóm LACP", { exact: true });
  await stackVlans.fill("99,STANDALONE");
  const standaloneUplink = page.getByLabel("Module trên switch", { exact: true });
  await standaloneUplink.selectOption("C9300-NM-2Q");
  await stackPorts.fill("FortyGigabitEthernet1/1/1-2,trunk,99,99");
  const standaloneUplinkCli = await copyCli("02-interfaces.cli");
  assert.match(standaloneUplinkCli, /interface Fo1\/1\/1[\s\S]*interface Fo1\/1\/2/);
  await page.getByText("Đối chiếu module trước khi tải CLI mạng", { exact: true }).click();
  await page.getByLabel("Kết quả show inventory của uplink module").fill(["lab-stack#show inventory",
    'NAME: "Switch 1", DESCR: "C9300-24T"', "PID: C9300-24T , VID: V01 , SN: TESTCHASSIS1",
    'NAME: "Switch 1 FRU Uplink Module 1", DESCR: "2x40G Uplink Module"', "PID: C9300-NM-2Q , VID: V01 , SN: TESTMOD1", "lab-stack#"].join("\n"));
  await page.getByRole("button", { name: "Đọc uplink module", exact: true }).click();
  await page.getByRole("checkbox", { name: "Đã đối chiếu Fo1/1/1, Fo1/1/2 ở chế độ nguyên cổng" }).check();
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), standaloneUplinkCli);
  await step(/Interfaces/);
  await stackPorts.fill("Fo1/1/2,access,99");
  assert.match(await copyCli("02-interfaces.cli"), /interface Fo1\/1\/2/);
  await step(/Review & Export/);
  assert.equal(await viewFileButton("02-interfaces.cli").count(), 0);
  await reviewIssue(/Đối chiếu Fo1\/1\/2 đang ở chế độ nguyên cổng/).click();
  await expectFocus("field-platform.uplinkNative");
  await stackPorts.fill("Gi1/0/22,access,99");
  await standaloneUplink.selectOption("");
  await stackLacp.fill("1,active,Gi1/0/1+Gi1/0/2,access,99");
  await step(/Thiết bị/);
  await firmware.selectOption("17.18.5");
  assert.equal(await firmware.inputValue(), "17.18.5");
  assert.equal(await deviceChangeDialog.count(), 0);
  await step(/Baseline/);
  assert.equal(await sshStackSetup.inputValue(), "");
  await step(/Interfaces/);
  assert.equal(await stackVlans.inputValue(), "99,STANDALONE");
  assert.equal(await stackPorts.inputValue(), "Gi1/0/22,access,99");
  assert.equal(await stackLacp.inputValue(), "1,active,Gi1/0/1+Gi1/0/2,access,99");
  await step(/Thiết bị/);
  await firmware.selectOption("17.18.4");
  await topology.selectOption("cisco-stackwise");
  await step(/Baseline/);
  assert.equal(await sshStackSetup.inputValue(), "");
  await step(/Interfaces/);
  assert.equal(await stackPorts.inputValue(), "");
  await stackVlans.fill("20,USERS,192.0.2.1/24\n30,IOT");
  await stackPorts.fill("1-24,access,20");
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-stack-baseline.cli").count(), 0);
  assert.match(await reviewIssue(/Dán nhóm lệnh từ cùng console/).innerText(), /Cần thực hiện/);
  assert.match(await reviewIssue(/Chỉ rõ member/).innerText(), /Lỗi/);
  assert.match(await download("review-checklist.md"), /StackWise 1 \| StackWise 2/);
  await viewFileButton("00-preflight-readonly.txt").click();
  assert.match(await preflightDialog.locator("#export-dialog-detail").textContent(), /nhóm lệnh cạnh ô đọc tại Interfaces/);
  assert.equal(await preflightDialog.getByRole("button", { name: "Sao chép lệnh đối chiếu", exact: true }).count(), 1);
  const stackPreflight = await preflightDialog.getByLabel("Nội dung 00-preflight-readonly.txt").textContent();
  await preflightDialog.getByRole("button", { name: "Mở Interfaces", exact: true }).press("Enter");
  await expectFocus("field-deployment.observation");
  const stackProofGroup = page.getByRole("group", { name: "Xác minh hai member StackWise", exact: true });
  const commandsForStackProof = await stackProofGroup.getByLabel("Lệnh show chỉ đọc", { exact: true }).textContent();
  assert.ok(stackPreflight.startsWith(`${commandsForStackProof}\nshow inventory\n`));
  await step(/Review & Export/);
  await reviewIssue(/Chỉ rõ member/).press("Enter");
  await expectFocus("field-platform.ports");
  assert.equal(await stackPorts.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)), "1-24,access,20");
  await stackPorts.fill("");
  const stackLive = await enterSwitchRows([
    { type: "Cổng", portsA: "2:24-25", mode: "access", vlan: "20" },
  ], { paired: false });
  const stackLiveRow = stackLive.group(1, "Cổng");
  const stackRange = stackLiveRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await stackLive.editor.locator(".switch-feedback").filter({ hasText: /Gi2\/0\/25 chưa hỗ trợ/ }).waitFor();
  assert.equal(await cliPreview("02-stack-interfaces.cli").count(), 0);
  await stackRange.fill("");
  await stackLiveRow.getByText("Chọn cổng từ danh mục", { exact: true }).click();
  await stackLiveRow.getByLabel("Cổng đầu", { exact: true }).selectOption("Gi2/0/1");
  assert.equal(await stackLiveRow.getByLabel("Cổng cuối", { exact: true }).locator('option[value="Gi1/0/2"]').count(), 0);
  await stackRange.fill("2:1-20");
  assert.match(await copyCli("02-stack-interfaces.cli"), /interface Gi2\/0\/20\n/);
  await stackPorts.fill("1:21,trunk,20+30,30");
  await stackLacp.fill("10,active,1:23+2:23,trunk,20+30,30");

  const detail = `LAB#show switch detail
Switch/Stack Mac Address : 0200.0000.0001 - Local Mac Address
Mac persistency wait time: Indefinite
                                               H/W   Current
Switch#   Role    Mac Address     Priority Version  State
-------------------------------------------------------------------
*1       Active   0200.0000.0001     1      V01     Ready
 2       Standby  0200.0000.0002     1      V01     Ready

         Stack Port Status             Neighbors
Switch#  Port 1     Port 2           Port 1   Port 2
--------------------------------------------------------
 1          OK        OK               2        2
 2          OK        OK               1        1
LAB#`;
  function stackProof(model = "C9300-24T", speed = 480, image = "CAT9K_IOSXE", hostname = "lab-stack") {
    const ports = model.includes("9200L") ? 28 : 24;
    return [
      detail.replaceAll("LAB#", `${hostname}#`),
      "show version", "Switch Ports Model SW Version SW Image Mode", "------ ----- ----- ---------- -------- ----",
      `* 1 ${ports} ${model} 17.18.04 ${image} INSTALL`, `2 ${ports} ${model} 17.18.04 ${image} INSTALL`,
      `${hostname}#show switch stack-ring speed`, `Stack Ring Speed : ${speed}G`, "Stack Ring Configuration: Full", "Stack Ring Protocol : StackWise",
      `${hostname}#show redundancy states`, "my state = 13 -ACTIVE", "peer state = 8 -STANDBY HOT",
      "Redundancy Mode (Operational) = sso", "Redundancy Mode (Configured) = sso", "Communications = Up", `${hostname}#`,
    ].join("\n").replace(`${hostname}#\nshow version`, `${hostname}#show version`);
  }
  const stackResult = page.getByLabel("Kết quả xác minh StackWise", { exact: true });
  const stackRead = page.getByRole("button", { name: "Đọc trạng thái stack", exact: true });
  const stackConfirm = page.getByRole("checkbox", { name: /Đã đối chiếu serial, cấp license của từng member/ });
  await stackResult.fill(stackProof().replace("OK        OK               2        2", "OK        Down             2        None"));
  await stackRead.click();
  await expectFocus("field-deployment.observation");
  await page.getByText(/Cổng StackWise 1\/2 cần trạng thái OK/).waitFor();
  assert.equal(await stackConfirm.count(), 0);
  await stackResult.fill(stackProof());
  await stackRead.click();
  await expectFocus("field-deployment.reviewed");
  assert.equal(await stackResult.inputValue(), "");
  assert.equal(await stackConfirm.isChecked(), false);
  await stackConfirm.check();
  await step(/Review & Export/);
  const stackPackage = await downloadBundle("lab-stack-review.zip");
  assert.deepEqual(Object.keys(stackPackage).sort(), ["00-preflight-readonly.txt", "01-stack-baseline.cli",
    "02-stack-interfaces.cli", "review-checklist.md"]);
  assert.match(stackPackage["01-stack-baseline.cli"], /^configure terminal\nhostname lab-stack/m);
  assert.match(stackPackage["02-stack-interfaces.cli"], /interface Gi2\/0\/20\n switchport\n switchport mode access/);
  assert.match(stackPackage["02-stack-interfaces.cli"], /interface Gi1\/0\/23[\s\S]*interface Gi2\/0\/23[\s\S]*interface Port-channel10/);
  assert.doesNotMatch(stackPackage["02-stack-interfaces.cli"], /STANDALONE|Gi1\/0\/22|vlan 99/);
  assert.doesNotMatch(JSON.stringify(stackPackage), /0200\.0000\.0001/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Interfaces/);
  const moduleA = page.getByLabel("Uplink module member 1", { exact: true });
  const moduleB = page.getByLabel("Uplink module member 2", { exact: true });
  await moduleA.selectOption("C9300-NM-8X");
  await moduleB.selectOption("C9300-NM-4G");
  await stackPorts.fill("1:21,trunk,20+30,30\nTe1/1/7-8,trunk,20+30,30\nGi2/1/4,access,20");
  const moduleCli = await copyCli("02-stack-interfaces.cli");
  assert.match(moduleCli, /interface Te1\/1\/8[\s\S]*interface Gi2\/1\/4/);
  await step(/Review & Export/);
  await reviewIssue(/Đối chiếu member 1 · C9300-NM-8X.*member 2 · C9300-NM-4G/).click();
  await expectFocus("field-deployment.observation");
  const stackInventory = ["lab-stack#show inventory",
    'NAME: "Switch 1", DESCR: "C9300-24T"', "PID: C9300-24T , VID: V01 , SN: TESTCHASSIS1",
    'NAME: "Switch 1 FRU Uplink Module 1", DESCR: "8x10G Uplink Module"', "PID: C9300-NM-8X , VID: V01 , SN: TESTMOD1",
    'NAME: "Switch 2", DESCR: "C9300-24T"', "PID: C9300-24T , VID: V01 , SN: TESTCHASSIS2",
    'NAME: "Switch 2 FRU Uplink Module 1", DESCR: "4x1G Uplink Module"', "PID: C9300-NM-4G , VID: V01 , SN: TESTMOD2", "lab-stack#"].join("\n");
  const stackWithInventory = stackProof().replace(/lab-stack#$/, stackInventory);
  await stackResult.fill(stackWithInventory.replace("PID: C9300-NM-4G", "PID: C9300-NM-4M"));
  await stackRead.click();
  await stackConfirm.check();
  await step(/Review & Export/);
  assert.match(await reviewIssue(/member 2 · C9300-NM-4G \(đã đọc C9300-NM-4M\)/).innerText(), /Cần thực hiện/);
  assert.equal(await downloadButton("01-stack-baseline.cli").isEnabled(), true);
  assert.equal(await copyCli("02-stack-interfaces.cli"), moduleCli);
  await step(/Interfaces/);
  await stackResult.fill(stackWithInventory);
  await stackRead.click();
  await page.getByRole("status").filter({ hasText: /PID đã khớp member 1.*member 2/ }).waitFor();
  await stackConfirm.check();
  await step(/Review & Export/);
  assert.equal(await download("02-stack-interfaces.cli"), moduleCli);
  const savedModules = await saveDraft("lab-stack-draft.json");
  assert.doesNotMatch(savedModules.toString("utf8"), /TESTCHASSIS|TESTMOD|catalystUplinkObservation/);
  assert.equal(draftDesign(savedModules).platform.uplinkModule2, "C9300-NM-4G");
  await step(/Interfaces/);
  await moduleB.selectOption("C9300-NM-8X");
  assert.equal(await cliPreview("02-stack-interfaces.cli").count(), 0);
  await stackPorts.fill("1:21,trunk,20+30,30");
  await moduleA.selectOption("");
  await moduleB.selectOption("");
  await stackResult.fill("LAB#show switch detail");
  assert.equal(await stackConfirm.count(), 0);
  await stackRead.click();
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-stack-baseline.cli").count(), 0);
  await reviewIssue(/Dán nhóm lệnh từ cùng console/).click();
  await expectFocus("field-deployment.observation");
  assert.equal(await stackResult.getAttribute("aria-invalid"), "false");
  await stackResult.fill(stackProof());
  await stackRead.click();
  await stackConfirm.check();
  const savedStack = await saveDraft("lab-stack-draft.json");
  assert.doesNotMatch(savedStack.toString("utf8"), /observation|reviewed|0200\.0000/);
  await stageDraft(savedStack);
  await openDraft();
  assert.equal(await topology.inputValue(), "cisco-stackwise");
  await step(/Interfaces/);
  assert.equal(await stackPorts.inputValue(), "1:21,trunk,20+30,30");
  assert.equal(await stackRange.inputValue(), "2:1-20");
  assert.equal(await stackConfirm.count(), 0);
  await stackResult.fill(stackProof());
  await stackRead.click();
  await stackConfirm.check();
  await step(/Review & Export/);
  assert.deepEqual(await downloadBundle("lab-stack-review.zip"), stackPackage);
  await step(/Interfaces/);
  const pendingStackRow = await (await openSwitchEditor()).add("Cổng");
  const pendingStackRange = pendingStackRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await pendingStackRange.fill("2:99");
  await pendingStackRow.getByLabel("VLAN chính", { exact: true }).selectOption("20");
  assert.equal(await cliPreview("02-stack-interfaces.cli").count(), 0);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  assert.equal(await stackPorts.inputValue(), "Gi1/0/22,access,99");
  assert.equal(await page.locator("[data-design-row]").count(), 0);
  await step(/Thiết bị/);
  await topology.selectOption("cisco-stackwise");
  await step(/Interfaces/);
  assert.equal(await stackRange.inputValue(), "2:1-20");
  assert.equal(await pendingStackRange.inputValue(), "2:99");
  assert.equal(await cliPreview("02-stack-interfaces.cli").count(), 0);
  await pendingStackRange.fill("2:22");
  assert.match(await copyCli("02-stack-interfaces.cli"), /interface Gi2\/0\/22\n/);
  await pendingStackRow.getByRole("button", { name: "Xóa mục 2 · Cổng", exact: true }).click();
  assert.equal(await stackLacp.inputValue(), "10,active,1:23+2:23,trunk,20+30,30");
  assert.equal(await stackConfirm.count(), 0);

  await step(/Thiết bị/);
  await page.setViewportSize({ width: 390, height: 844 });
  await deviceModel.focus();
  await deviceModel.selectOption("C9200L-24P-4X");
  await deviceChangeDialog.waitFor();
  assert.match(await deviceChangeDialog.innerText(), /C9300-24T[\s\S]*C9200L-24P-4X/);
  assert.equal(await deviceChangeDialog.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth), true);
  const cancelDeviceChange = deviceChangeDialog.getByRole("button", { name: "Hủy", exact: true });
  assert.equal(await cancelDeviceChange.evaluate((button) => button === document.activeElement), true);
  const [oldDeviceDraft] = await Promise.all([page.waitForEvent("download"),
    deviceChangeDialog.getByRole("button", { name: "Tải bản nháp hiện tại", exact: true }).click()]);
  assert.equal(oldDeviceDraft.suggestedFilename(), "lab-stack-draft.json");
  const oldDeviceWorkspace = readWorkspaceDraft(await readFile(await oldDeviceDraft.path(), "utf8"));
  const oldDeviceDesign = oldDeviceWorkspace.project;
  assert.equal(oldDeviceDesign.device.model, "C9300-24T");
  assert.equal(oldDeviceDesign.deployment.ports, "1:21,trunk,20+30,30");
  assert.equal(oldDeviceWorkspace.values["switch-rows"][0].portsA, "2:1-20");
  await page.keyboard.press("Escape");
  await deviceChangeDialog.waitFor({ state: "hidden" });
  await expectFocus("field-device.model");
  assert.equal(await deviceModel.inputValue(), "C9300-24T");
  await deviceModel.selectOption("C9200L-24P-4X");
  await cancelDeviceChange.click();
  await deviceChangeDialog.waitFor({ state: "hidden" });
  assert.equal(await deviceModel.inputValue(), "C9300-24T");
  await step(/Interfaces/);
  assert.equal(await stackLacp.inputValue(), "10,active,1:23+2:23,trunk,20+30,30");
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C9200L-24P-4X");
  assert.equal(await hostname.inputValue(), "lab-stack");
  await page.setViewportSize({ width: 1320, height: 900 });
  await firmware.selectOption("17.18.4");
  await hostname.fill("lab-9200");
  assert.equal(await topology.inputValue(), "cisco-stackwise");
  await step(/Interfaces/);
  const [wiring] = await Promise.all([page.waitForEvent("download"),
    page.getByRole("button", { name: "Tải sơ đồ và checklist StackWise", exact: true }).click()]);
  assert.match(await readFile(await wiring.path(), "utf8"), /StackWise-80[\s\S]*C9200L-STACK-KIT[\s\S]*STACK-T4/);
  assert.equal(await stackVlans.inputValue(), "");
  assert.equal(await stackPorts.inputValue(), "");
  assert.equal(await stackLacp.inputValue(), "");
  await stackVlans.fill("20,USERS\n30,IOT");
  await stackPorts.fill("2:1-24,access,20");
  await stackLacp.fill("10,active,Te1/1/1+Te2/1/1,trunk,20+30,30");
  const c9200Proof = stackProof("C9200L-24P-4X", 80, "CAT9K_LITE_IOSXE", "lab-9200");
  for (const badProof of [c9200Proof.replace("80G", "40G"), c9200Proof.replace("STANDBY HOT", "STANDBY COLD"),
    c9200Proof.replace("2 28 C9200L-24P-4X", "2 28 C9200L-24T-4X")]) {
    await stackResult.fill(badProof);
    await stackRead.click();
    assert.equal(await stackConfirm.count(), 0);
  }
  await stackResult.fill(c9200Proof);
  await stackRead.click();
  await expectFocus("field-deployment.reviewed");
  await stackConfirm.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const stack9200 = await downloadBundle("lab-9200-review.zip");
  assert.match(stack9200["02-stack-interfaces.cli"], /interface Gi2\/0\/24[\s\S]*interface Te1\/1\/1[\s\S]*interface Te2\/1\/1[\s\S]*channel-group 10 mode active/);
  await page.setViewportSize({ width: 1320, height: 900 });

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C9300X-24Y");
  await firmware.selectOption("17.18.4");
  await hostname.fill("lab-stack-1t");
  await page.getByText(/StackWise-1T cho hai switch/).waitFor();
  await step(/Interfaces/);
  await stackVlans.fill("20,USERS\n30,IOT");
  await stackPorts.fill("2:1-20,access,20");
  await stackLacp.fill("10,active,1:23+2:23,trunk,20+30,30");
  const c9300xProof = stackProof("C9300X-24Y", 1000, "CAT9K_IOSXE", "lab-stack-1t")
    .replace("Stack Ring Protocol : StackWise", "Stack Ring Protocol : StackWise\nStack Ring Next-boot Speed: 1000G");
  await stackResult.fill(c9300xProof.replace("Next-boot Speed: 1000G", "Next-boot Speed: 480G"));
  await stackRead.click();
  assert.equal(await stackConfirm.count(), 0);
  await stackResult.fill(c9300xProof);
  await stackRead.click();
  await stackConfirm.check();
  await step(/Review & Export/);
  const stack9300x = await downloadBundle("lab-stack-1t-review.zip");
  assert.match(stack9300x["02-stack-interfaces.cli"], /interface Twe2\/0\/20[\s\S]*interface Twe1\/0\/23[\s\S]*interface Twe2\/0\/23/);
  assert.match(stack9300x["review-checklist.md"], /StackWise-1T/);

  // Use the documented tableless show version format and make member 2 Active.
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C9500-24Y4C");
  await firmware.selectOption("17.18.5");
  await hostname.fill("lab-c9500");
  await topology.selectOption("standalone");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /^configure terminal\nhostname lab-c9500/);
  await step(/Thiết bị/);
  await topology.selectOption("cisco-stackwise-virtual");
  await page.getByRole("button", { name: "Đến Interfaces", exact: true }).press("Enter");
  const svlSetup = page.getByRole("group", { name: "Thiết kế StackWise Virtual", exact: true });
  const svlDomain = svlSetup.getByLabel("Domain ID", { exact: true });
  const svlWiring = svlSetup.getByRole("region", { name: "Sơ đồ đấu dây SVL và DAD" });
  assert.match(await svlWiring.innerText(), /Hu1\/0\/25[\s\S]*Hu2\/0\/25[\s\S]*Twe2\/0\/24/);
  await svlDomain.fill("40");
  await svlSetup.getByText("Chỉnh cổng và priority", { exact: true }).click();
  await svlSetup.getByLabel("SVL 2 trên B", { exact: true }).selectOption("Hu1/0/25");
  await svlSetup.getByLabel("SVL 1 trên B", { exact: true }).selectOption("Hu1/0/26");
  await svlSetup.getByLabel("Fast Hello DAD trên B", { exact: true }).selectOption("Twe1/0/23");
  assert.match(await svlWiring.innerText(), /Hu1\/0\/25[\s\S]*Hu2\/0\/26[\s\S]*Hu1\/0\/26[\s\S]*Hu2\/0\/25[\s\S]*Twe2\/0\/23/);

  await step(/Review & Export/);
  assert.equal(await downloadButton("03-svl-baseline.cli").count(), 0);
  await reviewIssue(/đọc hai console độc lập/).press("Enter");
  await expectFocus("field-deployment.preparation.a");
  const svlPrepA = svlSetup.getByLabel("CLI chuẩn bị chassis A", { exact: true });
  const svlPrepB = svlSetup.getByLabel("CLI chuẩn bị chassis B", { exact: true });
  const prepCapture = standaloneSvlCapture(false);
  await svlPrepA.fill(prepCapture);
  await svlSetup.getByRole("button", { name: "Đọc chassis A", exact: true }).click();
  await svlPrepB.fill(prepCapture);
  await svlSetup.getByRole("button", { name: "Đọc chassis B", exact: true }).click();
  await svlSetup.getByText(/cùng serial/).waitFor();
  await svlPrepB.fill(prepCapture.replace(svlSerialA, svlSerialB));
  await svlSetup.getByRole("button", { name: "Đọc chassis B", exact: true }).click();
  await svlSetup.getByRole("checkbox", { name: /Đã sao lưu hai switch/ }).check();
  await step(/Review & Export/);
  const svlPrepBundle = await downloadBundle("lab-c9500-review-partial.zip");
  assert.match(svlPrepBundle["02-svl-member-b-setup.cli"], /interface Hu1\/0\/26[\s\S]*interface Hu1\/0\/25[\s\S]*interface Twe1\/0\/23/);
  assert.doesNotMatch(svlPrepBundle["02-svl-member-b-setup.cli"], /^(?:reload|write memory)/m);
  assert.match(svlPrepBundle["review-checklist.md"], /serial LAB00000002[\s\S]*đang khởi động lại/);
  assert.ok(!svlPrepBundle["03-svl-baseline.cli"]);

  await step(/Interfaces/);
  await stackVlans.fill("20,USERS\n30,IOT");
  await stackPorts.fill("2:1-12,access,20");
  await stackLacp.fill("10,active,1:21+2:21,trunk,20+30,30");
  await svlSetup.getByRole("button", { name: "Đã ghép cặp? Xác minh Active", exact: true }).press("Enter");
  await expectFocus("field-deployment.observation");
  const svlEvidence = page.getByRole("group", { name: "Xác minh cặp StackWise Virtual", exact: true });
  const svlCaptureInput = svlEvidence.getByLabel("CLI xác minh StackWise Virtual", { exact: true });
  const svlRead = svlEvidence.getByRole("button", { name: "Đọc trạng thái StackWise Virtual", exact: true });
  const svlReview = svlEvidence.getByRole("checkbox", { name: /Đã đối chiếu hai serial/ });
  const swSvl = joinedSvlCapture(2, false);
  await svlCaptureInput.fill(swSvl.replace("Twe2/0/23 up", "Twe2/0/23 down"));
  await svlRead.click();
  assert.equal(await svlReview.count(), 0);
  await svlCaptureInput.fill(swSvl);
  await svlRead.press("Enter");
  await expectFocus("field-deployment.reviewed");
  assert.match(await svlEvidence.innerText(), /Member 2 Active · member 1 Standby/);
  assert.equal(await svlSetup.getByText("Đọc hai console để dựng cặp mới", { exact: true }).count(), 0);
  await svlReview.check();
  await step(/Review & Export/);
  const svlReadyBundle = await downloadBundle("lab-c9500-review.zip");
  assert.match(svlReadyBundle["03-svl-baseline.cli"], /hostname lab-c9500/);
  assert.match(svlReadyBundle["04-svl-interfaces.cli"], /interface Twe2\/0\/12[\s\S]*interface Twe1\/0\/21[\s\S]*interface Twe2\/0\/21[\s\S]*interface Port-channel10/);
  assert.ok(!svlReadyBundle["02-svl-member-b-setup.cli"]);
  const svlDraft = await saveDraft("lab-c9500-draft.json");
  assert.doesNotMatch(svlDraft.toString("utf8"), /LAB0000000|observation|reviewed/);

  await step(/Interfaces/);
  await stackPorts.fill("2:22-23,access,20");
  await step(/Review & Export/);
  assert.equal(await downloadButton("04-svl-interfaces.cli").count(), 0);
  assert.match(await download("03-svl-baseline.cli"), /hostname lab-c9500/);
  await reviewIssue(/dành riêng cho Fast Hello DAD/).press("Enter");
  await expectFocus("field-platform.ports");
  await svlEvidence.getByRole("button", { name: "Xóa trạng thái đã đọc", exact: true }).click();
  await step(/Review & Export/);
  assert.equal(await download("00-preflight-readonly.txt"), svlReadyBundle["00-preflight-readonly.txt"]);
  await stageDraft(svlDraft);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await stackPorts.inputValue(), "2:1-12,access,20");
  assert.equal(await svlReview.count(), 0);
  await svlCaptureInput.fill(swSvl);
  await svlRead.click();
  await svlReview.check();
  await step(/Review & Export/);
  assert.deepEqual(await downloadBundle("lab-c9500-review.zip"), svlReadyBundle);

  await step(/Thiết bị/);
  await hostname.fill("lab-c9500-shared");
  await step(/Interfaces/);
  assert.equal(await svlReview.isChecked(), false);
  await svlReview.check();
  await step(/Review & Export/);
  assert.match(await download("03-svl-baseline.cli"), /hostname lab-c9500-shared/);
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C9500-48Y4C");
  await step(/Interfaces/);
  assert.match(await svlWiring.innerText(), /Hu1\/0\/49[\s\S]*Hu2\/0\/50[\s\S]*Twe2\/0\/48/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await svlWiring.evaluate((table) => table.scrollWidth <= table.clientWidth), true);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C9500X-28C8D");
  await topology.selectOption("standalone");
  await hostname.fill("lab-c9500x");
  await step(/Review & Export/);
  assert.match(await download("01-baseline.cli"), /^configure terminal\nhostname lab-c9500x/);
  await step(/Thiết bị/);
  await topology.selectOption("cisco-stackwise-virtual");
  await step(/Interfaces/);
  assert.match(await svlWiring.innerText(), /Hu1\/0\/34[\s\S]*Hu2\/0\/35[\s\S]*Hu2\/0\/36/);

  await step(/Thiết bị/);
  const c9500xModel = "C9500X-60L4D";
  await selectDevice(deviceModel, c9500xModel);
  await hostname.fill("lab-c9500x-60");
  await step(/Interfaces/);
  assert.match(await svlWiring.innerText(), /Fou1\/0\/31[\s\S]*Fou2\/0\/34[\s\S]*Fif2\/0\/64/);
  await svlDomain.fill("40");
  await svlSetup.getByText("Chỉnh cổng và priority", { exact: true }).click();
  const secondLinkA = svlSetup.getByLabel("SVL 2 trên A", { exact: true });
  const dadPortA = svlSetup.getByLabel("Fast Hello DAD trên A", { exact: true });
  assert.equal(await dadPortA.locator('option[value="Fou1/0/32"]').count(), 0);
  await secondLinkA.selectOption("Fif1/0/63");
  assert.equal(await secondLinkA.getAttribute("aria-invalid"), "true");
  await secondLinkA.selectOption("Fou1/0/34");
  assert.notEqual(await secondLinkA.getAttribute("aria-invalid"), "true");

  await svlSetup.getByText("Đọc hai console để dựng cặp mới", { exact: true }).click();
  const svlxPrepCapture = svlxStandalone(c9500xModel);
  await svlPrepA.fill(svlxPrepCapture);
  await svlSetup.getByRole("button", { name: "Đọc chassis A", exact: true }).click();
  await svlPrepB.fill(svlxPrepCapture.replace(svlSerialA, svlSerialB));
  await svlSetup.getByRole("button", { name: "Đọc chassis B", exact: true }).click();
  await svlSetup.getByRole("checkbox", { name: /Đã sao lưu hai switch/ }).check();
  await step(/Review & Export/);
  const svlxPrepBundle = await downloadBundle("lab-c9500x-60-review-partial.zip");
  for (const name of ["01-svl-member-a-setup.cli", "02-svl-member-b-setup.cli"]) {
    assert.match(svlxPrepBundle[name], /interface Fou1\/0\/31[\s\S]*interface Fou1\/0\/34[\s\S]*interface Fif1\/0\/64/);
    assert.doesNotMatch(svlxPrepBundle[name], /^(?:reload|write memory)/m);
  }
  assert.ok(!svlxPrepBundle["03-svl-baseline.cli"]);

  await step(/Interfaces/);
  await stackVlans.fill("20,USERS\n4094,UPLINK");
  await stackPorts.fill("2:29-32,access,20\n2:63-64,access,20");
  await step(/Review & Export/);
  assert.match(await reviewIssue(/Fou2\/0\/31 dành riêng cho SVL 1/).innerText(), /Dòng 1/);
  await reviewIssue(/Fif2\/0\/64 dành riêng cho Fast Hello DAD/).press("Enter");
  await expectFocus("field-platform.ports");
  await stackPorts.fill("2:29-30+2:32-33,access,4094");
  await stackLacp.fill("126,active,1:61+2:61,trunk,20+4094,4094");
  const swSvlx = svlxJoined(c9500xModel, 2);
  await svlCaptureInput.fill(swSvlx.replace("P-Bundled", "P-Pending"));
  await svlRead.click();
  assert.equal(await svlReview.count(), 0);
  await svlCaptureInput.fill(swSvlx);
  await svlRead.press("Enter");
  await expectFocus("field-deployment.reviewed");
  assert.match(await svlEvidence.innerText(), /Member 2 Active · member 1 Standby · SVL Up\/Bundled/);
  await svlReview.check();
  await step(/Review & Export/);
  const svlxReadyBundle = await downloadBundle("lab-c9500x-60-review.zip");
  assert.deepEqual(Object.keys(svlxReadyBundle).sort(), [
    "00-preflight-readonly.txt", "03-svl-baseline.cli", "04-svl-interfaces.cli", "review-checklist.md",
  ]);
  assert.match(svlxReadyBundle["03-svl-baseline.cli"], /hostname lab-c9500x-60/);
  assert.match(svlxReadyBundle["review-checklist.md"], /Member 2 Active, member 1 Standby/);
  const svlxNetwork = svlxReadyBundle["04-svl-interfaces.cli"];
  assert.match(svlxNetwork, /^vlan 4094$/m);
  assert.match(svlxNetwork, /interface Fif2\/0\/29[\s\S]*interface Fif2\/0\/30[\s\S]*interface Fou2\/0\/32[\s\S]*interface Fou2\/0\/33/);
  assert.match(svlxNetwork, /interface Fif1\/0\/61[\s\S]*interface Fif2\/0\/61[\s\S]*interface Port-channel126/);
  assert.doesNotMatch(svlxNetwork, /^interface (?:Fou[12]\/0\/(?:31|34)|Fif[12]\/0\/64)$/m);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C1300-24P-4X");
  await firmware.selectOption("4.1.9.94");
  await hostname.fill("lab-c1300");
  assert.equal(await topology.locator('option[value="cisco-stackwise"]').count(), 0);
  await topology.selectOption("c1300-stack");
  await step(/Interfaces/);
  const setup1300 = page.getByRole("group", { name: "Chuẩn bị ghép hai Catalyst 1300" });
  const prepare1300 = setup1300.getByRole("checkbox", { name: /Đã kiểm tra hai switch C1300-24P-4X/ });
  assert.equal(await setup1300.getByRole("button", { name: "Tải CLI cho unit 1" }).count(), 0);
  await prepare1300.check();
  const [setupDownload1300] = await Promise.all([page.waitForEvent("download"),
    setup1300.getByRole("button", { name: "Tải CLI cho unit 2" }).click()]);
  assert.equal(setupDownload1300.suggestedFilename(), "02-c1300-unit-2.cli");
  assert.equal(await readFile(await setupDownload1300.path(), "utf8"), "configure terminal\nstack configuration links te3-4 unit-id 2\nend\n");
  await page.setViewportSize({ width: 390, height: 844 });
  await step(/Review & Export/);
  await viewFileButton("02-c1300-unit-2.cli").click();
  const setupDialog1300 = page.getByRole("dialog", { name: "02-c1300-unit-2.cli", exact: true });
  assert.match(await setupDialog1300.getByText(/Chỉ nạp qua console switch độc lập/).textContent(), /unit 2/);
  assert.equal(await setupDialog1300.getByLabel("Nội dung 02-c1300-unit-2.cli").textContent(),
    await readFile(await setupDownload1300.path(), "utf8"));
  assert.ok(await setupDialog1300.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth));
  await setupDialog1300.getByRole("button", { name: "Đóng", exact: true }).click();
  await step(/Interfaces/);
  await page.setViewportSize({ width: 1320, height: 900 });
  await stackVlans.fill("20,USERS,192.0.2.1/24\n30,NATIVE");
  await page.getByLabel("Định tuyến giữa các SVI", { exact: true }).selectOption("enabled");
  const c1300Live = await enterSwitchRows([
    { type: "Cổng", portsA: "te1/0/3", mode: "access", vlan: "20" },
  ], { paired: false });
  const c1300Range = c1300Live.group(1, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  await c1300Live.editor.locator(".switch-feedback").filter({ hasText: /Cổng te1\/0\/3 chưa hỗ trợ/ }).waitFor();
  assert.equal(await cliPreview("02-stack-interfaces.cli").count(), 0);
  await c1300Range.fill("2:1-24");
  await stackLacp.fill("1,te1/0/1+te2/0/1,trunk,20+30,30");
  const live1300 = await copyCli("02-stack-interfaces.cli");
  assert.match(live1300, /interface range gi2\/0\/1-24[\s\S]*channel-group 1 mode auto/);
  const c1300Console = [
    "switch00a001#show stack", "Topology is Chain", "Unit Id MAC Address Role Network Uplink", "Port Port", "Type Type",
    "------- ------------------- ---------- ------- ------", "1 02:00:00:00:a0:01 active gi te", "2 02:00:00:00:a0:02 standby gi te",
    "switch00a001#show stack links details", "Unit Id Link Status Speed Neighbor Unit Id Neighbor Link Neighbor Mac Address",
    "------- ------- ------ ----- -------- -------- -------------------",
    "1 te3 Active 10G 2 te3 02:00:00:00:a0:02", "1 te4 Active 10G 2 te4 02:00:00:00:a0:02",
    "2 te3 Active 10G 1 te3 02:00:00:00:a0:01", "2 te4 Active 10G 1 te4 02:00:00:00:a0:01", "Topology is Chain",
    "switch00a001#show system", "System Description: C1300-24P-4X", "Unit Type", "---- -----------------",
    "1 C1300-24P-4X", "2 C1300-24P-4X",
    "switch00a001#show software versions unit 1", "Active-image version: 4.1.9.94", "Unit 1 Bootloader version: U-Boot 2013.01",
    "switch00a001#show software versions unit 2", "Active-image version: 4.1.9.94", "Unit 2 Bootloader version: U-Boot 2013.01", "switch00a001#",
  ].join("\n");
  const c1300Result = page.getByLabel("Kết quả xác minh Catalyst 1300", { exact: true });
  const read1300 = page.getByRole("button", { name: "Đọc trạng thái Catalyst 1300", exact: true });
  const confirm1300 = page.getByRole("checkbox", { name: /Đã đối chiếu serial của hai unit/ });
  await c1300Result.fill(c1300Console.replace("2 te4 Active 10G 1 te4 02:00:00:00:a0:01", "2 te4 Down NA NA NA NA"));
  await read1300.click();
  await expectFocus("field-deployment.observation");
  await page.getByText(/te4 của unit 2 cần Active ở 10G/).waitFor();
  assert.equal(await confirm1300.count(), 0);
  assert.equal(await setup1300.getByRole("button", { name: "Tải CLI cho unit 2" }).count(), 0);
  await c1300Result.fill(c1300Console.replace("Unit 2 Bootloader version:", "In-active-image version: 4.1.7.26 (active after reboot)\nUnit 2 Bootloader version:"));
  await read1300.click();
  await page.getByText(/Unit 2 đang chọn image khác/).waitFor();
  assert.equal(await confirm1300.count(), 0);
  await c1300Result.fill(c1300Console);
  await read1300.click();
  await expectFocus("field-deployment.reviewed");
  assert.equal(await prepare1300.count(), 0);
  await confirm1300.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const stack1300 = await downloadBundle("lab-c1300-review.zip");
  assert.equal(stack1300["02-stack-interfaces.cli"], live1300);
  assert.deepEqual(Object.keys(stack1300).sort(), ["00-preflight-readonly.txt", "01-stack-baseline.cli", "02-stack-interfaces.cli", "review-checklist.md"]);
  assert.match(stack1300["02-stack-interfaces.cli"], /interface range gi2\/0\/1-24[\s\S]*interface te1\/0\/1\n channel-group 1 mode auto[\s\S]*interface te2\/0\/1[\s\S]*interface port-channel 1\n shutdown/);
  assert.match(stack1300["02-stack-interfaces.cli"], /interface vlan 20\n ip address 192\.0\.2\.1 255\.255\.255\.0/);
  assert.doesNotMatch(JSON.stringify(stack1300), /02:00:00:00:a0|reload\n/);
  const saved1300 = await saveDraft("lab-c1300-draft.json");
  assert.doesNotMatch(saved1300.toString("utf8"), /observation|prepReviewed|reviewed|02:00:00:00:a0/);
  await stageDraft(saved1300);
  await openDraft();
  assert.equal(await topology.inputValue(), "c1300-stack");
  await step(/Interfaces/);
  assert.equal(await c1300Range.inputValue(), "2:1-24");
  assert.equal(await confirm1300.count(), 0);
  assert.equal(await prepare1300.isChecked(), false);
  await page.setViewportSize({ width: 1320, height: 900 });

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "C1300X-24P-4X");
  assert.equal(await firmware.inputValue(), "4.10.3.26");
  await hostname.fill("lab-c1300x");
  await topology.selectOption("c1300-stack");
  await step(/Interfaces/);
  const setup1300x = page.getByRole("group", { name: "Chuẩn bị ghép hai Catalyst 1300X" });
  await setup1300x.getByText(/Stack Connection Speed After Reset/).waitFor();
  await setup1300x.getByRole("checkbox", { name: /tốc độ stack sau reboot là 25G/ }).check();
  await step(/Review & Export/);
  assert.match(await download("01-c1300-unit-1.cli"), /stack configuration links te3-4 unit-id 1/);
  assert.match(await download("review-checklist.md"), /SFP28 25G/);
  await step(/Interfaces/);
  await stackVlans.fill("20,USERS");
  await stackPorts.fill("2:1-24,access,20");
  const c1300xConsole = c1300Console.replaceAll("C1300-24P-4X", "C1300X-24P-4X").replaceAll("4.1.9.94", "4.10.3.26");
  const c1300xResult = page.getByLabel("Kết quả xác minh Catalyst 1300X", { exact: true });
  const read1300x = page.getByRole("button", { name: "Đọc trạng thái Catalyst 1300X", exact: true });
  await c1300xResult.fill(c1300xConsole);
  await read1300x.click();
  await page.getByText(/te3 của unit 1 cần Active ở 25G/).waitFor();
  await c1300xResult.fill(c1300xConsole.replaceAll("10G", "25G"));
  await read1300x.click();
  await confirm1300.check();
  await step(/Review & Export/);
  const stack1300x = await downloadBundle("lab-c1300x-review.zip");
  assert.match(stack1300x["02-stack-interfaces.cli"], /interface range gi2\/0\/1-24/);
  assert.match(stack1300x["review-checklist.md"], /hai đường stack 25G Active/);

  await chooseVendor("juniper");
  await selectDevice(deviceModel, "EX4400-24T");
  await firmware.selectOption("25.2R2-S1");
  await hostname.fill("lab-vc");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  const vcSerial0 = page.getByLabel("Serial member 0", { exact: true });
  const vcSerial1 = page.getByLabel("Serial member 1", { exact: true });
  const vcSplitPolicy = page.getByLabel("Khi mất toàn bộ đường VCP", { exact: true });
  const vcPrepReview = page.getByRole("checkbox", { name: /Hai switch còn độc lập/ });
  const setupDownload = page.getByRole("button", { name: "Tải tệp preprovision", exact: true });
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("disable");
  assert.equal(await setupDownload.count(), 0);
  await vcPrepReview.check();
  const [vcPrepFile] = await Promise.all([page.waitForEvent("download"), setupDownload.click()]);
  assert.equal(vcPrepFile.suggestedFilename(), "01-vc-preprovision.cli");
  assert.match(await readFile(await vcPrepFile.path(), "utf8"), /member 1 serial-number LAB000000002 role routing-engine\nset virtual-chassis no-split-detection$/m);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20 192.0.2.1/24\nVOICE 30");
  const vcPorts = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  const vcLive = await enterSwitchRows([
    { type: "Cổng", portsA: "1:0-24", mode: "access", vlan: "20" },
  ], { paired: false });
  const vcRange = vcLive.group(1, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  await vcLive.editor.locator(".switch-feedback").filter({ hasText: /Member 1 · Cổng 24 chưa hỗ trợ/ }).waitFor();
  assert.equal(await cliPreview("03-vc-interfaces.cli").count(), 0);
  await vcRange.fill("1:0-21");
  assert.match(await copyCli("03-vc-interfaces.cli"), /set interfaces ge-1\/0\/21 unit 0 family ethernet-switching/);
  await vcPorts.fill("ae0 trunk USERS,VOICE");
  const vcLags = page.getByLabel("Nhóm LACP", { exact: true });
  await vcLags.fill("ae0 active 0:22 1:22");

  const vcStatus = `{master:0}
admin@lab-vc> show virtual-chassis status | no-more
Preprovisioned Virtual Chassis
Virtual Chassis ID: 0200.0000.abcd
Virtual Chassis Mode: Enabled
                                             Mstr          Mixed Route Neighbor List
Member ID  Status Serial No     Model        prio Role     Mode  Mode ID  Interface
0 (FPC 0)  Prsnt  LAB000000001   ex4400-24t   129  Master*    N      VC  1 vcp-255/1/0
                                                                       1 vcp-255/1/1
                                                                       1 vcp-255/1/2
                                                                       1 vcp-255/1/3
1 (FPC 1)  Prsnt  LAB000000002   ex4400-24t   129  Backup     N      VC  0 vcp-255/1/0
                                                                       0 vcp-255/1/1
                                                                       0 vcp-255/1/2
                                                                       0 vcp-255/1/3

{master:0}
admin@lab-vc>`;
  const vcEvidence = page.getByLabel("Kết quả show virtual-chassis status", { exact: true });
  const vcRead = page.getByRole("button", { name: "Đọc trạng thái Virtual Chassis", exact: true });
  const vcConfirm = page.getByRole("checkbox", { name: /Đã kiểm tra cả hai chạy Junos OS 25\.2R2-S1/ });
  await vcEvidence.fill(vcStatus.replaceAll(/^ +[01] vcp-255\/1\/[23]\n/gm, ""));
  await vcRead.click();
  await expectFocus("field-deployment.observation");
  await page.getByText(/Member 0 thiếu VCP.*1\/2.*1\/3/).waitFor();
  assert.equal(await vcConfirm.count(), 0);
  assert.equal(await setupDownload.count(), 0);
  await vcEvidence.fill(vcStatus.replace("LAB000000001", "LAB000000003"));
  await vcRead.click();
  await page.getByText(/Serial của member 0 chưa khớp/).waitFor();
  await vcEvidence.fill(vcStatus);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  assert.equal(await vcEvidence.inputValue(), "");
  await vcConfirm.check();
  await step(/Review & Export/);
  const vcBundle = await downloadBundle("lab-vc-review.zip");
  assert.deepEqual(Object.keys(vcBundle).sort(), ["00-preflight-readonly.txt", "02-vc-baseline.cli", "03-vc-interfaces.cli", "review-checklist.md"]);
  assert.match(vcBundle["02-vc-baseline.cli"], /set chassis redundancy graceful-switchover\nset system commit synchronize\nset protocols layer2-control nonstop-bridging/);
  assert.match(vcBundle["03-vc-interfaces.cli"], /delete interfaces ge-0\/0\/22 unit 0[\s\S]*delete interfaces ge-1\/0\/22 unit 0[\s\S]*set interfaces ae0 unit 0 family ethernet-switching interface-mode trunk/);
  assert.doesNotMatch(JSON.stringify(vcBundle), /LAB00000000[12]|0200\.0000\.abcd/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const vcDraft = await saveDraft("lab-vc-draft.json");
  assert.doesNotMatch(vcDraft.toString("utf8"), /observation|prepReviewed|primaryMember|0200\.0000\.abcd/);
  await stageDraft(vcDraft);
  await openDraft();
  assert.equal(await topology.inputValue(), "juniper-virtual-chassis");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-vc-baseline.cli").count(), 0);
  await reviewIssue(/Dán kết quả show virtual-chassis status/).press("Enter");
  await expectFocus("field-deployment.observation");
  assert.equal(await vcSerial1.inputValue(), "LAB000000002");
  assert.equal(await vcSplitPolicy.inputValue(), "disable");
  assert.equal(await vcLags.inputValue(), "ae0 active 0:22 1:22");
  await vcEvidence.fill(vcStatus);
  await vcRead.click();
  await vcConfirm.check();
  await step(/Review & Export/);
  assert.deepEqual(await downloadBundle("lab-vc-review.zip"), vcBundle);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "EX3400-48P");
  await firmware.selectOption("23.2R2-S7");
  await hostname.fill("lab-ex3400");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("keep");
  await vcPrepReview.check();
  await page.getByText(/Dùng hai cáp QSFP\+ 40G trên VCP 0 và 1 ở mặt sau/).waitFor();
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20\nVOICE 30");
  await vcPorts.fill("1:0-45 access USERS\nae10 trunk USERS,VOICE");
  await vcLags.fill("ae10 active 0:47 1:47");
  const ex3400Status = vcStatus.replaceAll("lab-vc", "lab-ex3400").replaceAll("ex4400-24t", "ex3400-48p")
    .replace(/^ +[01] vcp-255\/1\/[23]\n/gm, "");
  const ex3400Links = ` show virtual-chassis vc-port all-members | no-more
fpc0:
--------------------------------------------------------------------------
Interface   Type            Trunk   Status      Speed       Neighbor
  or                        ID                  (mbps)      ID  Interface
PIC / Port
1/0         Configured      5       Up          40000       1   vcp-255/1/0
1/1         Configured      5       Up          40000       1   vcp-255/1/1
fpc1:
--------------------------------------------------------------------------
Interface   Type            Trunk   Status      Speed       Neighbor
  or                        ID                  (mbps)      ID  Interface
PIC / Port
1/0         Configured      7       Up          40000       0   vcp-255/1/0
1/1         Configured      7       Up          40000       0   vcp-255/1/1
{master:0}
admin@lab-ex3400>`;
  const ex3400Evidence = page.getByLabel("Kết quả kiểm tra Virtual Chassis và VCP", { exact: true });
  const ex3400Confirm = page.getByRole("checkbox", { name: /Đã kiểm tra cả hai chạy Junos OS 23\.2R2-S7, VCP đều Up 40G/ });
  await ex3400Evidence.fill(ex3400Status);
  await vcRead.click();
  await page.getByText(/Dán cả hai lệnh theo thứ tự/).waitFor();
  assert.equal(await ex3400Confirm.count(), 0);
  await ex3400Evidence.fill(ex3400Status + ex3400Links.replace("40000", "10000"));
  await vcRead.click();
  await page.getByText(/Kiểm tra hai VCP QSFP\+ 40G Up, cùng nhóm trunk trên mỗi member/).waitFor();
  await ex3400Evidence.fill(ex3400Status + ex3400Links);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await ex3400Confirm.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Review & Export/);
  const ex3400Bundle = await downloadBundle("lab-ex3400-review.zip");
  assert.match(ex3400Bundle["03-vc-interfaces.cli"], /set protocols rstp interface ae10[\s\S]*delete protocols rstp interface ge-1\/0\/47[\s\S]*set protocols rstp interface ge-1\/0\/45/);
  assert.match(ex3400Bundle["review-checklist.md"], /hai cáp QSFP\+ 40G/);
  assert.doesNotMatch(ex3400Bundle["review-checklist.md"], /100G|HiGig/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "EX4100-48P");
  await firmware.selectOption("25.2R2-S1");
  await hostname.fill("lab-ex4100");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("keep");
  await page.getByText(/Dùng hai cáp SFP28 25G trên VCP 0 và 1 ở mặt trước/).waitFor();
  assert.match(await copyCli("01-vc-preprovision.cli"), /member 1 serial-number LAB000000002 role routing-engine/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20\nVOICE 30");
  await vcPorts.fill("1:0-45 access USERS\nae10 trunk USERS,VOICE");
  await vcLags.fill("ae10 active 0:47 1:47");
  const ex4100Network = await copyCli("03-vc-interfaces.cli");
  const ex4100Status = ex3400Status.replaceAll("lab-ex3400", "lab-ex4100").replaceAll("ex3400-48p", "ex4100-48p");
  const ex4100Links = ex3400Links.replaceAll("lab-ex3400", "lab-ex4100").replaceAll("40000", "25000")
    .replaceAll(/(1\/1 +Configured[^\n]+)\n/g, "$1\n1/2 -1 Down 25000\n1/3 -1 Down 25000\n");
  await ex3400Evidence.fill(ex4100Status + ex4100Links.replace("25000", "10000"));
  await vcRead.click();
  await page.getByText(/Kiểm tra hai VCP SFP28 25G Up/).waitFor();
  assert.equal(await page.getByRole("checkbox", { name: /VCP đều Up 25G/ }).count(), 0);
  await ex3400Evidence.fill(ex4100Status + ex4100Links);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /Đã kiểm tra cả hai chạy Junos OS 25\.2R2-S1, VCP đều Up 25G/ }).check();
  await step(/Review & Export/);
  assert.equal(await download("03-vc-interfaces.cli"), ex4100Network);
  assert.match(await download("review-checklist.md"), /JNP-SFP-25G-DAC-1M/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "EX2300-48P");
  await firmware.selectOption("23.2R2-S7");
  await hostname.fill("lab-ex2300");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("keep");
  const uplinkA = page.getByLabel("Uplink VCP A", { exact: true });
  const uplinkB = page.getByLabel("Uplink VCP B", { exact: true });
  const convertUplinks = "01-vc-uplinks.cli";
  await uplinkA.selectOption("1");
  assert.equal(await uplinkA.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview(convertUplinks).count(), 0);
  await uplinkB.selectOption("3");
  const converted = await copyCli(convertUplinks);
  assert.equal(converted, "request virtual-chassis vc-port set pic-slot 1 port 1 local\nrequest virtual-chassis vc-port set pic-slot 1 port 3 local\n");
  assert.match(await copyCli("02-vc-baseline.cli"), /graceful-switchover\nset system commit synchronize\n$/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20\nVOICE 30");
  await enterSwitchRows([{ type: "Cổng", portsA: "1:44-47", mode: "access", vlan: "20" }], { paired: false });
  const ex2300Network = await copyCli("03-vc-interfaces.cli");
  assert.match(ex2300Network, /set interfaces ge-1\/0\/47 unit 0 family ethernet-switching interface-mode access/);
  const prepLicense = page.getByRole("checkbox", { name: /Đã kiểm tra hai EX2300-48P.*license Virtual Chassis/ });
  await prepLicense.check();
  await step(/Review & Export/);
  const ex2300Prep = await downloadBundle("lab-ex2300-review-partial.zip");
  assert.equal(ex2300Prep[convertUplinks], converted);
  assert.equal(ex2300Prep["02-vc-baseline.cli"], undefined);
  assert.match(ex2300Prep["review-checklist.md"], /License Virtual Chassis[\s\S]*\| B \| VCP 3 \| VCP 3 \|/);
  await step(/Interfaces/);
  const ex2300Status = ex3400Status.replaceAll("lab-ex3400", "lab-ex2300").replaceAll("ex3400-48p", "ex2300-48p")
    .replaceAll("vcp-255/1/1", "vcp-255/1/3").replaceAll("vcp-255/1/0", "vcp-255/1/1");
  const ex2300Links = ex3400Links.replaceAll("lab-ex3400", "lab-ex2300").replaceAll("40000", "10000")
    .replaceAll("1/1", "1/3").replaceAll("1/0", "1/1");
  const ex2300Confirm = page.getByRole("checkbox", { name: /VCP đều Up 10G và license Virtual Chassis/ });
  await ex3400Evidence.fill(ex2300Status + ex2300Links.replace("10000", "1000"));
  await vcRead.click();
  await page.getByText(/Kiểm tra hai VCP SFP\+ 10G Up/).waitFor();
  assert.equal(await ex2300Confirm.count(), 0);
  await ex3400Evidence.fill(ex2300Status + ex2300Links);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await uplinkA.selectOption("2");
  assert.equal(await ex2300Confirm.count(), 0);
  assert.match(await copyCli(convertUplinks), /pic-slot 1 port 2 local/);
  await uplinkA.selectOption("1");
  await ex3400Evidence.fill(ex2300Status + ex2300Links);
  await vcRead.click();
  await ex2300Confirm.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Review & Export/);
  const ex2300Bundle = await downloadBundle("lab-ex2300-review.zip");
  assert.equal(ex2300Bundle["03-vc-interfaces.cli"], ex2300Network);
  assert.match(ex2300Bundle["02-vc-baseline.cli"], /graceful-switchover\nset system commit synchronize\n$/);
  assert.equal(ex2300Bundle[convertUplinks], undefined);

  for (const [model, hostnameValue, last, convert] of [
    ["EX4000-8P", "lab-ex4000-8p", 7, true], ["EX4100-F-12P", "lab-ex4100-f", 11, false],
  ]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await firmware.selectOption("25.4R1-S1");
    await hostname.fill(hostnameValue);
    await topology.selectOption("juniper-virtual-chassis");
    await step(/Interfaces/);
    await vcSerial0.fill("LAB000000001");
    await vcSerial1.fill("LAB000000002");
    await vcSplitPolicy.selectOption("keep");
    let convertedPorts;
    if (convert) {
      await page.getByText("Hai đường VCP dùng cổng 1/2 và 1/3 trên mỗi switch.", { exact: true }).waitFor();
      assert.equal(await uplinkA.count(), 0);
      await page.getByText(/AE từ ae0 đến ae127, 2–8 cổng đồng tốc.*0:6 1:6/).waitFor();
      convertedPorts = await copyCli(convertUplinks);
      assert.match(convertedPorts, /pic-slot 1 port 2 local\n.*pic-slot 1 port 3 local\n$/);
    } else {
      await page.getByText(/Dùng hai cáp SFP\+ 10G trên VCP 0 và 1 ở mặt trước/).waitFor();
      assert.equal(await cliPreview(convertUplinks).count(), 0);
    }
    await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
    await vcPorts.fill(`1:0-${last} access USERS`);
    const candidate = await copyCli("03-vc-interfaces.cli");
    assert.match(candidate, new RegExp(`set interfaces ge-1/0/${last} unit 0 family ethernet-switching`));
    await step(/Review & Export/);
    assert.deepEqual(Object.keys(await downloadBundle(`${hostnameValue}-review-partial.zip`)).sort(), ["00-preflight-readonly.txt", "review-checklist.md"]);
    await step(/Interfaces/);
    const confirmNew = page.getByRole("checkbox", { name: /Đã kiểm tra hai .* chạy Junos OS 25\.4R1-S1/ });
    await confirmNew.check();
    if (convert) {
      await step(/Review & Export/);
      const preparation = await downloadBundle(`${hostnameValue}-review-partial.zip`);
      assert.equal(preparation[convertUplinks], convertedPorts);
      assert.doesNotMatch(preparation["review-checklist.md"], /license Virtual Chassis/);
      await step(/Interfaces/);
    }
    const status = ex3400Status.replaceAll("lab-ex3400", hostnameValue).replaceAll("ex3400-48p", model.toLowerCase());
    const links = ex3400Links.replaceAll("lab-ex3400", hostnameValue).replaceAll("40000", "10000");
    const both = status + links;
    const checked = convert ? both.replaceAll("1/0", "1/2").replaceAll("1/1", "1/3") : both;
    if (convert) {
      await ex3400Evidence.fill(both);
      await vcRead.click();
      await page.getByText(/nằm ngoài profile EX4000-8P/).waitFor();
    }
    await ex3400Evidence.fill(checked);
    await vcRead.click();
    await expectFocus("field-deployment.reviewed");
    await page.getByRole("checkbox", { name: /VCP đều Up 10G/ }).check();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.setViewportSize({ width: 1320, height: 900 });
    await step(/Review & Export/);
    const result = await downloadBundle(`${hostnameValue}-review.zip`);
    assert.equal(result["03-vc-interfaces.cli"], candidate);
    assert.match(result["02-vc-baseline.cli"], /set protocols layer2-control nonstop-bridging\n$/);
    assert.equal(result[convertUplinks], undefined);
  }

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "EX4300-48P");
  await firmware.selectOption("21.4R3-S11");
  await hostname.fill("lab-ex4300");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("keep");
  await page.getByText(/Dùng hai cáp QSFP\+ 40G trên VCP 0 và 1 ở mặt sau/).waitFor();
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await vcPorts.fill("1:44-47 access USERS");
  const ex4300Network = await copyCli("03-vc-interfaces.cli");
  assert.match(ex4300Network, /set interfaces ge-1\/0\/47 unit 0 family ethernet-switching/);
  await step(/Review & Export/);
  assert.deepEqual(Object.keys(await downloadBundle("lab-ex4300-review-partial.zip")).sort(), ["00-preflight-readonly.txt", "review-checklist.md"]);
  await step(/Interfaces/);
  const ex4300Status = ex3400Status.replaceAll("lab-ex3400", "lab-ex4300").replaceAll("ex3400-48p", "ex4300-48p");
  const ex4300Links = ex3400Links.replaceAll("lab-ex3400", "lab-ex4300")
    .replaceAll(/(1\/1 +Configured[^\n]+)\n/g, "$1\n1/2 Configured Absent\n1/3 Configured Absent\n");
  await ex3400Evidence.fill(ex4300Status + ex4300Links);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /VCP đều Up 40G trên đúng hai cổng PIC 1/ }).check();
  await step(/Review & Export/);
  assert.equal(await download("03-vc-interfaces.cli"), ex4300Network);
  assert.match(await download("review-checklist.md"), /EX-QSFP-40GE-DAC-50CM/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "EX4400-48F");
  await firmware.selectOption("25.2R2-S1");
  await hostname.fill("lab-ex4400-48f");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("keep");
  await page.getByText(/QSFP28 100G trên hai cổng vật lý 0 và 1 của PIC 1 ở mặt sau/).waitFor();
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await enterSwitchRows([{ type: "Cổng", portsA: "1:34-37", mode: "access", vlan: "20" }], { paired: false });
  const ex4400Fiber = await copyCli("03-vc-interfaces.cli");
  assert.match(ex4400Fiber, /set interfaces ge-1\/0\/35 unit 0[\s\S]*set interfaces xe-1\/0\/36 unit 0/);
  await page.getByLabel("Kết quả show virtual-chassis status", { exact: true }).fill(vcStatus
    .replaceAll("lab-vc", "lab-ex4400-48f").replaceAll("ex4400-24t", "ex4400-48f"));
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /VCP đều Up 50G/ }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Review & Export/);
  assert.equal(await download("03-vc-interfaces.cli"), ex4400Fiber);
  assert.match(await download("review-checklist.md"), /\| B \| PIC 1\/1 \(VCP logic 2, 3\) \| PIC 1\/1 \(VCP logic 2, 3\) \|/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "EX4400-24X");
  await firmware.selectOption("25.2R2-S1");
  await hostname.fill("lab-ex4400-24x");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("keep");
  const speed = page.getByLabel("Tốc độ hai đường VCP", { exact: true });
  assert.equal(await speed.inputValue(), "100G");
  const hgoeFile = "01-vc-set-hgoe.cli";
  const hgoeCandidate = await copyCli(hgoeFile);
  assert.equal(hgoeCandidate, "request virtual-chassis mode hgoe\n");
  assert.equal(await cliPreview(convertUplinks).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Tải CLI bật HGoE", exact: true }).count(), 0);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await vcPorts.fill("1:20-23 access USERS");
  const hgoeNetwork = await copyCli("03-vc-interfaces.cli");
  assert.match(hgoeNetwork, /set interfaces xe-1\/0\/23 unit 0 family ethernet-switching/);
  await vcPrepReview.check();
  await step(/Review & Export/);
  const hgoePrep = await downloadBundle("lab-ex4400-24x-review-partial.zip");
  assert.equal(hgoePrep[hgoeFile], hgoeCandidate);
  assert.equal(hgoePrep["02-vc-baseline.cli"], undefined);
  assert.match(hgoePrep["review-checklist.md"], /QSFP28 100G[\s\S]*\| B \| PIC 1\/1 \(HGoE\)[\s\S]*request system reboot/);
  await step(/Interfaces/);
  const hgoeStatus = ex3400Status.replaceAll("lab-ex3400", "lab-ex4400-24x").replaceAll("ex3400-48p", "ex4400-24x");
  const hgoeLinks40 = ex3400Links.replaceAll("lab-ex3400", "lab-ex4400-24x");
  const hgoeLinks100 = hgoeLinks40.replaceAll("40000", "100000");
  await ex3400Evidence.fill(hgoeStatus + hgoeLinks100);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /VCP đều Up 100G và show virtual-chassis mode all-members báo HGoE/ }).check();
  await speed.selectOption("40G");
  assert.equal(await page.getByRole("checkbox", { name: /VCP đều Up 100G/ }).count(), 0);
  assert.equal(await ex3400Evidence.inputValue(), "");
  await ex3400Evidence.fill(hgoeStatus + hgoeLinks100);
  await vcRead.click();
  await page.getByText(/Kiểm tra hai VCP QSFP\+ 40G Up/).waitFor();
  await ex3400Evidence.fill(hgoeStatus + hgoeLinks40);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /VCP đều Up 40G và show virtual-chassis mode all-members báo HGoE/ }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Review & Export/);
  const hgoeFinal = await downloadBundle("lab-ex4400-24x-review.zip");
  assert.equal(hgoeFinal[hgoeFile], undefined);
  assert.equal(hgoeFinal["03-vc-interfaces.cli"], hgoeNetwork);
  assert.match(hgoeFinal["review-checklist.md"], /QSFP\+ 40G[\s\S]*QFX-QSFP-DAC-1M/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "QFX5120-32C");
  await firmware.selectOption("25.4R1-S1");
  await hostname.fill("lab-qfx-vc");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("disable");
  assert.equal(await uplinkA.inputValue(), "30");
  assert.equal(await uplinkB.inputValue(), "31");
  assert.equal(await uplinkA.locator('option[value="31"]').isDisabled(), true);
  await speed.selectOption("40G");
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await vcPorts.fill("1:28-29 access USERS");
  const qfxNetwork = await copyCli("03-vc-interfaces.cli");
  assert.match(qfxNetwork, /set interfaces et-1\/0\/28 unit 0[\s\S]*set protocols rstp interface et-1\/0\/29/);
  await uplinkA.selectOption("28");
  assert.equal(await cliPreview("03-vc-interfaces.cli").count(), 0);
  await uplinkA.selectOption("26");
  assert.equal(await copyCli("03-vc-interfaces.cli"), qfxNetwork);
  assert.equal(await copyCli(convertUplinks),
    "request virtual-chassis vc-port set pic-slot 0 port 26 local\nrequest virtual-chassis vc-port set pic-slot 0 port 31 local\n");
  assert.match(await copyCli("02-vc-baseline.cli"), /set protocols layer2-control nonstop-bridging/);
  const qfxGuided = await enterSwitchRows([{ type: "Cổng", portsA: "0:26", mode: "access", vlan: "20" }], { paired: false });
  assert.equal(await cliPreview("03-vc-interfaces.cli").count(), 0);
  await qfxGuided.group(1, "Cổng").getByRole("button", { name: "Xóa mục 1 · Cổng", exact: true }).click();
  assert.equal(await copyCli("03-vc-interfaces.cli"), qfxNetwork);
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-vc-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  await ex3400Evidence.fill(pic0VcCapture("QFX5120-32C", [26, 31], 100000, 1, "lab-qfx-vc"));
  await vcRead.click();
  await page.getByText(/Kiểm tra hai VCP QSFP\+ 40G Up/).waitFor();
  await ex3400Evidence.fill(pic0VcCapture("QFX5120-32C", [26, 31], 40000, 1, "lab-qfx-vc"));
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /VCP đều Up 40G trên đúng hai cổng PIC 0/ }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Review & Export/);
  const qfxFinal = await downloadBundle("lab-qfx-vc-review.zip");
  assert.equal(qfxFinal["03-vc-interfaces.cli"], qfxNetwork);
  assert.match(qfxFinal["review-checklist.md"], /\| A \| PIC 0\/26 \| PIC 0\/26 \|/);
  assert.match(qfxFinal["review-checklist.md"], /non-FIPS/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "QFX5100-96S");
  await firmware.selectOption("21.4R3-S10");
  await hostname.fill("lab-qfx5100-96s");
  await topology.selectOption("juniper-virtual-chassis");
  await step(/Interfaces/);
  await vcSerial0.fill("LAB000000001");
  await vcSerial1.fill("LAB000000002");
  await vcSplitPolicy.selectOption("disable");
  await uplinkB.selectOption("103");
  assert.equal(await speed.count(), 0);
  assert.equal(await uplinkB.locator('option[value="104"]').count(), 0);
  assert.match(await copyCli(convertUplinks), /pic-slot 0 port 96 local\n.*pic-slot 0 port 103 local\n$/);
  await page.getByLabel("VLAN và IRB", { exact: true }).fill("USERS 20");
  await vcPorts.fill("1:102-103 access USERS");
  assert.equal(await cliPreview("03-vc-interfaces.cli").count(), 0);
  await vcPorts.fill("1:101-102 access USERS");
  const qfx5100Network = await copyCli("03-vc-interfaces.cli");
  assert.match(qfx5100Network, /delete interfaces et-1\/0\/102 unit 0 family ethernet-switching vlan members default\n/);
  assert.doesNotMatch(qfx5100Network, /et-1\/0\/103/);
  const qfx96Capture = pic0VcCapture("QFX5100-96S-8Q", [96, 103], 40000, 0, "lab-qfx5100-96s")
    .replace("localre:", "fpc0:").replaceAll("\n-\n", "\n-------\n");
  await ex3400Evidence.fill(qfx96Capture);
  await vcRead.click();
  await expectFocus("field-deployment.reviewed");
  await page.getByRole("checkbox", { name: /VCP đều Up 40G trên đúng hai cổng PIC 0/ }).check();
  await step(/Review & Export/);
  const qfx5100Final = await downloadBundle("lab-qfx5100-96s-review.zip");
  assert.equal(qfx5100Final["03-vc-interfaces.cli"], qfx5100Network);
  assert.match(qfx5100Final["00-preflight-readonly.txt"], /show chassis system-mode/);
  assert.match(qfx5100Final["review-checklist.md"], /chế độ default[\s\S]*\| B \| PIC 0\/103 \| PIC 0\/103 \|/);

  await chooseVendor("aruba");
  await selectDevice(deviceModel, "JL725A");
  await firmware.selectOption("10.16.1060");
  await hostname.fill("lab-vsf");
  await topology.selectOption("aruba-vsf");
  await step(/Interfaces/);
  const vsfAutoStack = "00-vsf-auto-stack.cli";
  const vsfNetwork = "03-vsf-interfaces.cli";
  const vsfSetupCli = await copyCli(vsfAutoStack);
  assert.match(vsfSetupCli, /^configure terminal\nvsf start-auto-stacking\n/);
  assert.doesNotMatch(vsfSetupCli, /^y(?:es)?$/im);
  await page.getByLabel("Serial member 1 (tùy chọn)", { exact: true }).fill("LABVSF000001");
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS\n30 VOICE");
  const vsfLags = page.getByLabel("LACP (mỗi dòng một nhóm)", { exact: true });
  const vsfLive = await enterSwitchRows([
    { type: "Cổng", portsA: "2:24-25", mode: "access", vlan: "20" },
  ], { paired: false });
  const vsfRange = vsfLive.group(1, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  await vsfLive.editor.locator(".switch-feedback").filter({ hasText: /Cổng 2\/1\/25 dành cho VSF/ }).waitFor();
  assert.equal(await cliPreview("03-vsf-interfaces.cli").count(), 0);
  await vsfRange.fill("2:1-23");
  assert.match(await copyCli("03-vsf-interfaces.cli"), /interface 2\/1\/23\n vlan access 20/);
  await vsfLags.fill("10 active 1:24,2:24 trunk 20 tagged 20,30");
  await page.getByLabel("SVI IPv4 (tùy chọn)", { exact: true }).fill("30 192.0.2.30/24");

  const vsfText = `lab-vsf# show vsf detail
VSF Stack
  MAC Address : 02:00:00:00:00:10
  Secondary : 2
  Topology : Ring
  Status : No Split
  Split Detection Method : None
  Software Version : ML.10.16.1060
  Location

Member ID : 1
MAC Address : 02:00:00:00:00:11
Type : JL724A
Status : Conductor
Serial Number : LABVSF000001
VSF link 1 : Up, connected to peer member 2, link 1
VSF link 2 : Up, connected to peer member 2, link 2

Member ID : 2
MAC Address : 02:00:00:00:00:12
Type : JL724A
Status : Standby
Serial Number : LABVSF000002
VSF link 1 : Up, connected to peer member 1, link 1
VSF link 2 : Up, connected to peer member 1, link 2
lab-vsf#`;
  const vsfStatus = page.getByLabel("Kết quả show vsf detail", { exact: true });
  const vsfRead = page.getByRole("button", { name: "Đọc trạng thái VSF", exact: true });
  const vsfSplitStatus = page.getByLabel("Kết quả VSF link và split detection", { exact: true });
  const vsfSplitRead = page.getByRole("button", { name: "Đọc cổng VSF và split detection", exact: true });
  const vsfReview = page.getByRole("checkbox", { name: /Đã đối chiếu serial, tốc độ/ });
  const vsfPoeText = vsfText.replaceAll("JL724A", "JL725A");
  function vsfProtection(host, splitState = "Up", lower = 25, detail = vsfPoeText.replaceAll("lab-vsf", host)) {
    const detailLines = detail.replace("Method : None", "Method : mgmt").split("\n");
    assert.equal(detailLines.pop(), `${host}#`);
    return [
      ...detailLines,
      `${host}# show vsf link`,
      "VSF Member 1",
      "                      Link       Peer    Peer",
      "                      Link State Member  Link    Interfaces",
      "                      ---- ---------- ------- ------ ---------------------------",
      `                      1    up         2       1      1/1/${lower + 1}`,
      `                      2    up         2       2      1/1/${lower}`,
      "",
      "VSF Member 2",
      "                      Link       Peer    Peer",
      "                      Link State Member  Link    Interfaces",
      "                      ---- ---------- ------- ------ ---------------------------",
      `                      1    up         1       1      2/1/${lower}`,
      `                      2    up         1       2      2/1/${lower + 1}`,
      `${host}# show vsf split-detection status`,
      "Split Detection Method : mgmt",
      `Split Detection Operational Status : ${splitState}`,
      `${host}#`,
    ].join("\n");
  }
  await vsfStatus.fill(vsfPoeText.replace("Topology : Ring", "Topology : Chain"));
  await vsfRead.click();
  await page.getByText(/Secondary 2, Topology Ring/).waitFor();
  await vsfStatus.fill(vsfPoeText);
  await vsfRead.click();
  await expectFocus("field-deployment.splitUp");
  assert.equal(await cliPreview(vsfAutoStack).count(), 0);
  await step(/Review & Export/);
  assert.match(await download("01-vsf-split-detect.cli"), /^configure terminal\nvsf split-detect mgmt\nend\n$/);
  assert.match(await download("review-checklist.md"), /1\/1\/26 \| 2\/1\/25/);
  assert.equal(await downloadButton("03-vsf-interfaces.cli").count(), 0);
  await reviewIssue(/Thiết lập split detection/).press("Enter");
  await expectFocus("field-deployment.splitUp");
  await vsfSplitStatus.fill(vsfProtection("lab-vsf", "Down (Mgmt interface admin state is down)"));
  await vsfSplitRead.click();
  await page.getByText(/Operational Status cần Up/).waitFor();
  assert.equal(await vsfReview.count(), 0);
  await vsfSplitStatus.fill(vsfProtection("other"));
  await vsfSplitRead.click();
  await page.getByText(/console khác/).waitFor();
  await vsfSplitStatus.fill(vsfProtection("lab-vsf", "Up", 25, vsfPoeText.replace("LABVSF000002", "LABVSF009002")));
  await vsfSplitRead.click();
  await page.getByText(/Serial của hai member khác/).waitFor();
  assert.equal(await vsfReview.count(), 0);
  await vsfSplitStatus.fill(vsfProtection("lab-vsf").replace("2/1/26", "2/1/28"));
  await vsfSplitRead.click();
  await page.getByText(/Cổng VSF chưa đúng bảng đấu dây/).waitFor();
  assert.equal(await vsfReview.count(), 0);
  await vsfSplitStatus.fill(vsfProtection("lab-vsf"));
  await vsfSplitRead.click();
  await expectFocus("field-deployment.reviewed");
  await vsfReview.press("Space");
  await step(/Review & Export/);
  const vsfBundle = await downloadBundle("lab-vsf-review.zip");
  assert.deepEqual(Object.keys(vsfBundle).sort(), ["00-preflight-readonly.txt", "02-vsf-baseline.cli", "03-vsf-interfaces.cli", "review-checklist.md"]);
  assert.match(vsfBundle["03-vsf-interfaces.cli"], /interface 1\/1\/24\n lag 10[\s\S]*interface 2\/1\/24\n lag 10[\s\S]*interface 2\/1\/23\n vlan access 20/);
  assert.match(vsfBundle["03-vsf-interfaces.cli"], /interface vlan 30\n ip address 192\.0\.2\.30\/24/);
  assert.doesNotMatch(JSON.stringify(vsfBundle), /LABVSF00000[12]|02:00:00:00:00:1[012]/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const savedVsf = await saveDraft("lab-vsf-draft.json");
  assert.doesNotMatch(savedVsf.toString("utf8"), /observation|splitUp|reviewed|consoleHost/);
  await stageDraft(savedVsf);
  await openDraft();
  assert.equal(await topology.inputValue(), "aruba-vsf");
  await step(/Interfaces/);
  assert.equal(await vsfLags.inputValue(), "10 active 1:24,2:24 trunk 20 tagged 20,30");
  assert.equal(await vsfSplitStatus.count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "R8Q68A");
  await topology.selectOption("standalone");
  await selectDevice(firmware, "10.13.1000");
  assert.equal(await topology.locator('option[value="aruba-vsf"]').count(), 0);
  await selectDevice(firmware, "10.16.1060");
  await hostname.fill("lab-vsf-6200m");
  await topology.selectOption("aruba-vsf");
  await step(/Interfaces/);
  assert.equal(await copyCli(vsfAutoStack), vsfSetupCli);
  await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS");
  const vsf6200mPorts = page.getByLabel("Cổng access, trunk hoặc shutdown", { exact: true });
  await vsf6200mPorts.fill("2:24-26 access 20");
  assert.equal(await cliPreview(vsfNetwork).count(), 0);
  await vsf6200mPorts.fill("2:22-24 access 20");
  await vsfLags.fill("10 active 1:23,2:21 access 20");
  const vsf6200mNetwork = await copyCli(vsfNetwork);
  assert.match(vsf6200mNetwork, /interface 1\/1\/23\n lag 10[\s\S]*interface 2\/1\/21\n lag 10/);
  assert.match(vsf6200mNetwork, /interface 2\/1\/24\n vlan access 20/);
  const vsf6200mDetail = vsfText.replaceAll("lab-vsf", "lab-vsf-6200m").replaceAll("JL724A", "R8Q68A").replace("Method : None", "Method : mgmt");
  await vsfStatus.fill(vsf6200mDetail);
  await vsfRead.click();
  await vsfSplitStatus.fill(vsfProtection("lab-vsf-6200m", "Up", 25, vsf6200mDetail));
  await vsfSplitRead.click();
  await expectFocus("field-deployment.reviewed");
  await vsfReview.check();
  await step(/Review & Export/);
  const vsf6200mBundle = await downloadBundle("lab-vsf-6200m-review.zip");
  assert.equal(vsf6200mBundle[vsfNetwork], vsf6200mNetwork);
  assert.match(vsf6200mBundle["review-checklist.md"], /6200M \(R8Q68A\)[\s\S]*\| A \| 1\/1\/26 \| 2\/1\/25/);

  for (const [sku, lower] of [["JL658A", 25], ["JL659A", 49]]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, sku);
    await firmware.selectOption("10.16.1060");
    const host = `lab-vsf-${sku.toLowerCase()}`;
    await hostname.fill(host);
    await topology.selectOption("aruba-vsf");
    await step(/Interfaces/);
    assert.equal(await copyCli(vsfAutoStack), vsfSetupCli);
    await page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true }).fill("20 USERS");
    await vsf6200mPorts.fill(`2:${lower - 2}-${lower} access 20`);
    assert.equal(await cliPreview(vsfNetwork).count(), 0);
    await vsf6200mPorts.fill(`2:${lower - 2}-${lower - 1} access 20`);
    await vsfLags.fill(`10 active 1:${lower + 2},2:${lower + 2} access 20`);
    const network = await copyCli(vsfNetwork);
    assert.match(network, new RegExp(`interface 2/1/${lower - 1}\\n no routing\\n vlan access 20`));
    assert.match(network, new RegExp(`interface 1/1/${lower + 2}\\n lag 10[\\s\\S]*interface 2/1/${lower + 2}\\n lag 10`));
    await step(/Review & Export/);
    assert.equal(await downloadButton(vsfNetwork).count(), 0);
    await step(/Interfaces/);
    const detail = vsfText.replaceAll("lab-vsf", host).replaceAll("JL724A", sku)
      .replace("ML.10.16.1060", "FL.10.16.1060").replace("Method : None", "Method : mgmt");
    await vsfStatus.fill(detail);
    await vsfRead.click();
    await vsfSplitStatus.fill(vsfProtection(host, "Up", lower, detail));
    await vsfSplitRead.click();
    await expectFocus("field-deployment.reviewed");
    await vsfReview.check();
    await step(/Review & Export/);
    assert.equal(await download(vsfNetwork), network);
    assert.match(await download("review-checklist.md"), new RegExp(`6300M \\(${sku}\\)[\\s\\S]*R0M46A[\\s\\S]*1/1/${lower + 1} \\| 2/1/${lower}`));
  }

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "JL679A");
  await firmware.selectOption("10.16.1060");
  await hostname.fill("lab-vsf-6100");
  await topology.selectOption("aruba-vsf");
  await step(/Interfaces/);
  const chainSetupFile = "00-vsf-chain-setup.cli";
  const chainLinkFile = "00-vsf-conductor-link.cli";
  const chainMadFile = "01-vsf-split-detect.cli";
  const chainSetupCli = await copyCli(chainSetupFile);
  const chainLinkCli = await copyCli(chainLinkFile);
  assert.match(chainSetupCli, /vsf member 2\n type JL679A\n link 1 2\/1\/13,2\/1\/14[\s\S]*vsf secondary-member 2\n$/i);
  assert.match(chainLinkCli, /vsf member 1\n link 1 1\/1\/14,1\/1\/13/);
  assert.doesNotMatch(chainSetupCli, /vsf member 1|1\/1\/1[34]/);
  assert.doesNotMatch(chainLinkCli, /vsf member 2|vsf secondary-member|2\/1\/1[34]/);
  assert.doesNotMatch(chainSetupCli + chainLinkCli, /link 2|start-auto-stacking|^y(?:es)?$/im);
  assert.equal(await page.getByRole("button", { name: "Tải CLI khai báo member 2", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Tải CLI cấu hình link member 1", exact: true }).count(), 0);
  assert.equal(await cliPreview(chainMadFile).count(), 0);
  const chainVlan = page.getByLabel("MAD VLAN ID", { exact: true });
  const chainMad1 = page.getByLabel("Cổng MAD của member 1", { exact: true });
  const chainMad2 = page.getByLabel("Cổng MAD của member 2", { exact: true });
  assert.equal(await chainMad1.locator('option[value="1/1/13"]').count(), 0);
  assert.equal(await chainMad2.locator('option[value="2/1/15"]').count(), 0);
  await chainMad1.selectOption("1/1/1");
  await chainMad2.selectOption("2/1/1");
  await chainVlan.fill("1");
  assert.equal(await cliPreview(chainMadFile).count(), 0);
  await chainVlan.fill("207");
  const chainMadCli = await copyCli(chainMadFile);
  assert.match(chainMadCli, /^configure terminal\nvlan 207\n/);
  assert.match(chainMadCli, /interface 1\/1\/1[\s\S]*vlan access 207[\s\S]*interface 2\/1\/1[\s\S]*vlan access 207[\s\S]*vsf split-detect vlan 207/);
  assert.doesNotMatch(chainMadCli, /split-detect mgmt/);

  const chainVlans = page.getByLabel("VLAN (mỗi dòng một mục)", { exact: true });
  const chainPorts = page.getByLabel("Cổng access, trunk hoặc shutdown", { exact: true });
  await chainVlans.fill("20 USERS");
  await chainPorts.fill("2:1-4 access 20");
  assert.equal(await cliPreview(vsfNetwork).count(), 0);
  await chainPorts.fill("2:2-4 access 20");
  await chainVlans.fill("20 USERS\n207 CLASH");
  assert.equal(await cliPreview(vsfNetwork).count(), 0);
  await chainVlans.fill("20 USERS");
  await vsfLags.fill("10 active 1:4,2:5 access 20");
  const chainNetCli = await copyCli(vsfNetwork);
  assert.match(chainNetCli, /interface 1\/1\/4\n lag 10[\s\S]*interface 2\/1\/5\n lag 10/);
  assert.match(chainNetCli, /interface 2\/1\/4\n vlan access 20/);
  assert.doesNotMatch(chainNetCli, /interface 2\/1\/1\b|vlan 207\b/);
  await page.getByRole("checkbox", { name: /Đã đối chiếu hai switch cùng SKU JL679A/ }).check();
  await step(/Review & Export/);
  assert.equal(await download(chainSetupFile), chainSetupCli);
  assert.equal(await download(chainLinkFile), chainLinkCli);
  assert.equal(await downloadButton(chainMadFile).count(), 0);
  assert.equal(await downloadButton(vsfNetwork).count(), 0);
  await step(/Interfaces/);

  const chainHost = "lab-vsf-6100";
  const chainDetail = vsfText.replaceAll("lab-vsf", chainHost).replaceAll("JL724A", "JL679A")
    .replace("Topology : Ring", "Topology : Chain").replace("Software Version : ML", "Software Version : PL")
    .replace("Secondary : 2", "Operational Port Speed : 1G\n  Secondary : 2")
    .replace(/^VSF link 2 : Up.*$/gm, "VSF link 2 : Down");
  await vsfStatus.fill(chainDetail);
  await vsfRead.click();
  await expectFocus("field-deployment.splitUp");
  assert.equal(await cliPreview(chainSetupFile).count(), 0);
  assert.equal(await cliPreview(chainLinkFile).count(), 0);
  const chainLinkHeader = "Port State Status Code Peer Interface Peer System MAC Peer Product Type";
  const chainProtection = [
    chainDetail.replace("Split Detection Method : None", "Split Detection Method : vlan\n  Split Detection VLAN : 207")
      .slice(0, -(`${chainHost}#`.length + 1)),
    `${chainHost}# show vsf link detail`,
    "VSF Member: 1", "Link 1", "Description: link 1 connected to member 2", chainLinkHeader,
    "------- -------- ----------- -------------- ------------------ -----------------",
    "1/1/14 up S 2/1/13 02:00:00:00:00:12 JL679A",
    "1/1/13 up S 2/1/14 02:00:00:00:00:12 JL679A",
    "VSF Member: 2", "Link 1", "Description: link 1 connected to member 1", chainLinkHeader,
    "------- -------- ----------- -------------- ------------------ -----------------",
    "2/1/13 up S 1/1/14 02:00:00:00:00:11 JL679A",
    "2/1/14 up S 1/1/13 02:00:00:00:00:11 JL679A",
    `${chainHost}# show vsf split-detection status`, "Split Detection Method : vlan", "Split Detection VLAN : 207",
    "Split Detection VLAN Interfaces : 1/1/1,2/1/1", "Split Detection Operational Status : Up", `${chainHost}#`,
  ].join("\n");
  await vsfSplitStatus.fill(chainProtection.replace("Split Detection VLAN Interfaces : 1/1/1,2/1/1", "Split Detection VLAN Interfaces : 1/1/1,2/1/2"));
  await vsfSplitRead.click();
  await page.getByText(/Cổng split detection chưa khớp hai cổng MAD/).waitFor();
  assert.equal(await vsfReview.count(), 0);
  await vsfSplitStatus.fill(chainProtection);
  await vsfSplitRead.click();
  await expectFocus("field-deployment.reviewed");
  await vsfReview.check();
  await step(/Review & Export/);
  const chainBundle = await downloadBundle("lab-vsf-6100-review.zip");
  assert.equal(chainBundle[vsfNetwork], chainNetCli);
  assert.match(chainBundle["review-checklist.md"], /JL679A[\s\S]*1\/1\/14[\s\S]*2\/1\/13/);
  assert.equal(chainBundle[chainSetupFile], undefined);
  assert.equal(chainBundle[chainLinkFile], undefined);
  assert.equal(chainBundle[chainMadFile], undefined);
  await step(/Interfaces/);
  await chainMad2.selectOption("2/1/6");
  assert.equal(await cliPreview(vsfNetwork).count(), 0);
  assert.equal(await cliPreview(chainMadFile).count(), 0);
  await vsfStatus.fill(`${chainHost}# show vsf detail`);
  assert.equal(await cliPreview(vsfNetwork).count(), 0);
  assert.equal(await cliPreview(chainMadFile).count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton(vsfNetwork).count(), 0);
  await step(/Interfaces/);
  await chainMad2.selectOption("2/1/1");
  assert.equal(await copyCli(vsfNetwork), chainNetCli);
  assert.equal(await vsfReview.count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton(vsfNetwork).count(), 0);
  const chainDraft = await saveDraft("lab-vsf-6100-draft.json");
  assert.doesNotMatch(chainDraft.toString("utf8"), /observation|splitUp|prepReviewed|consoleHost/);
  await stageDraft(chainDraft);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await chainVlan.inputValue(), "207");
  assert.equal(await chainMad1.inputValue(), "1/1/1");
  await step(/Review & Export/);
  assert.equal(await downloadButton(vsfNetwork).count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "JL624A");
  await firmware.selectOption("10.16.1060");
  await hostname.fill("lab-vsx-a");
  await topology.selectOption("aruba-vsx");
  await step(/Interfaces/);
  const vsxPeer = page.getByLabel("Hostname Secondary", { exact: true });
  await vsxPeer.fill("lab-vsx-b");
  await page.getByLabel("System MAC của cặp VSX", { exact: true }).fill("02:00:00:00:01:00");
  await page.getByLabel("IPv4/31 keepalive của Primary", { exact: true }).fill("192.0.2.0/31");
  await page.getByText("Secondary dùng 192.0.2.1/31 trên cùng liên kết.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Tải setup Primary", exact: true }).count(), 0);
  await page.getByRole("checkbox", { name: /cùng profile L3-agg hoặc L3-core/ }).check();
  await step(/Review & Export/);
  const vsxPrimarySetup = await download("01-vsx-primary-setup.cli");
  const vsxSecondarySetup = await download("02-vsx-secondary-setup.cli");
  assert.match(vsxPrimarySetup, /hostname lab-vsx-a[\s\S]*role primary[\s\S]*keepalive peer 192\.0\.2\.1 source 192\.0\.2\.0 vrf VSXKA/);
  assert.match(vsxSecondarySetup, /hostname lab-vsx-b[\s\S]*role secondary[\s\S]*keepalive peer 192\.0\.2\.0 source 192\.0\.2\.1 vrf VSXKA/);
  assert.doesNotMatch(vsxPrimarySetup, /aaa authentication|^profile |^boot /m);
  assert.equal(await downloadButton("05-vsx-primary-network.cli").count(), 0);
  await step(/Interfaces/);
  const vsxRows = await enterSwitchRows([
    ...sampleSwitchVlans,
    { type: "Cổng", portsA: "15", portsB: "16", mode: "access", vlan: "20" },
    { type: "LACP", id: "11", portsA: "5-6", portsB: "7-8", mode: "trunk", vlan: "20", tagged: "30", nativeTagged: true },
  ]);
  await captureClipboard();
  const directVsxA = await copyCli("05-vsx-primary-network.cli");
  const directVsxB = await copyCli("06-vsx-secondary-network.cli");
  assert.match(directVsxA, /interface 1\/1\/15\n/);
  assert.match(directVsxB, /interface 1\/1\/16\n/);
  assert.doesNotMatch(directVsxA, /interface 1\/1\/16\n/);
  assert.doesNotMatch(directVsxB, /interface 1\/1\/15\n/);
  const vsxPrimaryPorts = page.getByLabel("Cổng riêng trên Primary", { exact: true });
  const vsxSecondaryPorts = page.getByLabel("Cổng riêng trên Secondary", { exact: true });
  const vsxLags = page.getByLabel("Multi-chassis LAG", { exact: true });
  const vsxExtra = await vsxRows.add("Cổng");
  const vsxRange = vsxExtra.getByLabel("Cổng peer B", { exact: true });
  await vsxExtra.getByLabel("VLAN chính", { exact: true }).selectOption("30");
  await vsxRange.fill("41");
  await vsxRows.editor.locator(".switch-feedback").filter({ hasText: /Cổng 1\/1\/41 dành cho keepalive/ }).waitFor();
  assert.equal(await cliPreview("06-vsx-secondary-network.cli").count(), 0);
  await vsxRange.fill("11-12");
  assert.match(await copyCli("06-vsx-secondary-network.cli"), /interface 1\/1\/12\n no routing\n vlan access 30/);
  assert.equal(await vsxSecondaryPorts.inputValue(), "");
  await vsxPrimaryPorts.fill("7-10 access 20");
  await enterSwitchRows([
    { type: "LACP", id: "10", portsA: "1-2", portsB: "3-4", mode: "trunk", vlan: "20", tagged: "30" },
  ]);
  assert.equal(await vsxLags.inputValue(), "");
  const gateway = page.getByLabel("Active Gateway IPv4 (tùy chọn)", { exact: true });
  await gateway.fill("20 198.51.100.2/24 198.51.100.3/24 198.51.100.1 02:00:00:20:00:01");
  const vsxEvidence = page.getByLabel("Kết quả hai lệnh show vsx brief", { exact: true });
  const vsxRead = page.getByRole("button", { name: "Đọc trạng thái VSX", exact: true });
  const vsxConfirm = page.getByRole("checkbox", { name: /Đã lấy hai kết quả từ đúng cặp/ });
  function vsxBrief(role, lags = 0) {
    return `ISL State : In-Sync
Device State : Peer-Established
Keepalive State : Keepalive-Established
Device Role : ${role}
Number of Multi-chassis LAG interfaces : ${lags}`;
  }
  const vsxText = `lab-vsx-a# show vsx brief\n${vsxBrief("primary")}\nlab-vsx-a# show vsx brief vsx-peer\n${vsxBrief("secondary")}\nlab-vsx-a#`;
  await vsxEvidence.fill(vsxText.replace("Keepalive-Established", "Keepalive-Failed"));
  await vsxRead.click();
  await page.getByText(/Keepalive của peer primary cần Keepalive-Established/).waitFor();
  assert.equal(await vsxConfirm.count(), 0);
  await vsxEvidence.fill(vsxText);
  await vsxRead.click();
  await expectFocus("field-deployment.reviewed");
  await vsxConfirm.press("Space");
  await step(/Baseline/);
  await page.getByLabel("Máy chủ DNS (tùy chọn)", { exact: true }).fill("203.0.113.53");
  await step(/Review & Export/);
  assert.equal(await downloadButton("05-vsx-primary-network.cli").count(), 0);
  await reviewIssue(/Đối chiếu cấu hình thực tế của ISL/).press("Enter");
  await expectFocus("field-deployment.reviewed");
  await vsxConfirm.check();
  await step(/Review & Export/);
  const vsxBundle = await downloadBundle("lab-vsx-a-review.zip");
  assert.deepEqual(Object.keys(vsxBundle).sort(), ["00-preflight-readonly.txt", "03-vsx-primary-baseline.cli",
    "04-vsx-secondary-baseline.cli", "05-vsx-primary-network.cli", "06-vsx-secondary-network.cli", "review-checklist.md"]);
  const vsxPrimaryData = vsxBundle["05-vsx-primary-network.cli"];
  const vsxSecondaryData = vsxBundle["06-vsx-secondary-network.cli"];
  assert.match(vsxPrimaryData, /interface lag 10 multi-chassis[\s\S]*interface 1\/1\/1\n lag 10/);
  assert.match(vsxSecondaryData, /interface 1\/1\/3\n lag 10[\s\S]*interface 1\/1\/12\n no routing\n vlan access 30/);
  assert.match(vsxPrimaryData, /interface 1\/1\/5\n lag 11/);
  assert.match(vsxSecondaryData, /interface 1\/1\/7\n lag 11/);
  assert.match(vsxPrimaryData, /interface lag 11 multi-chassis\n no routing\n vlan trunk native 20 tag\n vlan trunk allowed 20,30/);
  assert.doesNotMatch(vsxPrimaryData, /interface 1\/1\/16\b/);
  assert.doesNotMatch(vsxSecondaryData, /interface 1\/1\/15\b/);
  assert.match(vsxPrimaryData, /ip address 198\.51\.100\.2\/24\n active-gateway ip 198\.51\.100\.1 mac 02:00:00:20:00:01/);
  assert.match(vsxSecondaryData, /ip address 198\.51\.100\.3\/24\n active-gateway ip 198\.51\.100\.1 mac 02:00:00:20:00:01/);
  assert.match(vsxBundle["04-vsx-secondary-baseline.cli"], /hostname lab-vsx-b[\s\S]*ip dns server-address 203\.0\.113\.53 vrf mgmt/);
  assert.doesNotMatch(vsxSecondaryData, /interface 1\/1\/(41|49|50)\b|vsx-sync/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const savedVsx = await saveDraft("lab-vsx-a-draft.json");
  assert.doesNotMatch(savedVsx.toString("utf8"), /observation|reviewed|prepReviewed|primaryLags/);
  await stageDraft(savedVsx);
  await openDraft();
  assert.equal(await topology.inputValue(), "aruba-vsx");
  await step(/Interfaces/);
  assert.equal(await vsxPeer.inputValue(), "lab-vsx-b");
  assert.equal(await vsxConfirm.count(), 0);
  assert.equal(await vsxSecondaryPorts.inputValue(), "");
  assert.equal(await vsxRows.group(5, "Cổng").getByLabel("Cổng peer B", { exact: true }).inputValue(), "11-12");
  assert.equal(await vsxRows.group(3, "Cổng").getByLabel("Cổng peer B", { exact: true }).inputValue(), "16");
  await vsxEvidence.fill(vsxText.replaceAll("LAG interfaces : 0", "LAG interfaces : 1"));
  await vsxRead.click();
  await step(/Review & Export/);
  assert.equal(await downloadButton("05-vsx-primary-network.cli").count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "R9W96A");
  await hostname.fill("lab-vsx-a");
  await topology.selectOption("aruba-vsx");
  await step(/Interfaces/);
  const expandedVsx = page.getByRole("group", { name: "Dựng cặp VSX", exact: true });
  const vsxField = (label) => expandedVsx.getByLabel(label, { exact: true });
  await vsxPeer.fill("lab-vsx-b");
  await vsxField("System MAC của cặp VSX").fill("02:00:00:00:01:00");
  const primaryIsl1 = vsxField("Primary · Đường ISL 1");
  assert.deepEqual(await primaryIsl1.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
    ["", "1/1/49", "1/1/50", "1/1/51", "1/1/52"]);
  await vsxField("LAG dùng cho ISL").fill("220");
  await vsxField("Đường keepalive").selectOption("management");
  await vsxField("IPv4 mgmt của Primary").fill("198.51.100.21");
  const vsxOobSecondary = vsxField("IPv4 mgmt của Secondary");
  await vsxOobSecondary.fill("198.51.100.21");
  assert.equal(await vsxOobSecondary.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("01-vsx-primary-setup.cli").count(), 0);
  await vsxOobSecondary.fill("198.51.100.22");
  await primaryIsl1.selectOption("1/1/51");
  const primaryIsl2 = vsxField("Primary · Đường ISL 2");
  await primaryIsl2.selectOption("1/1/51");
  assert.equal(await primaryIsl2.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("01-vsx-primary-setup.cli").count(), 0);
  await primaryIsl2.selectOption("1/1/52");
  const expandedVsxA = await copyCli("01-vsx-primary-setup.cli");
  assert.match(expandedVsxA, /interface 1\/1\/51\n lag 220[\s\S]*interface 1\/1\/52\n lag 220/);
  assert.match(expandedVsxA, /keepalive peer 198\.51\.100\.22 source 198\.51\.100\.21 vrf mgmt/);
  assert.doesNotMatch(expandedVsxA, /^interface mgmt|^ ip address|^ mtu /m);
  assert.match(await copyCli("02-vsx-secondary-setup.cli"), /interface 1\/1\/49\n lag 220[\s\S]*interface 1\/1\/50\n lag 220/);
  await page.getByLabel("VLAN dùng chung", { exact: true }).fill("20 USERS");
  await vsxPrimaryPorts.fill("49 access 20");
  assert.match(await copyCli("05-vsx-primary-network.cli"), /interface 1\/1\/49\n no routing\n vlan access 20/);
  await vsxSecondaryPorts.fill("49 access 20");
  assert.equal(await cliPreview("05-vsx-primary-network.cli").count(), 0);
  await vsxSecondaryPorts.fill("51 access 20");
  assert.match(await copyCli("06-vsx-secondary-network.cli"), /interface 1\/1\/51\n no routing\n vlan access 20/);
  await vsxEvidence.fill(vsxText.replaceAll("lab-vsx-a", "other-switch"));
  await vsxRead.click();
  await page.getByText(/Hostname của console không khớp hai peer/).waitFor();
  await vsxEvidence.fill(vsxText);
  await vsxRead.click();
  await vsxConfirm.check();
  await step(/Review & Export/);
  assert.match(await download("06-vsx-secondary-network.cli"), /interface 1\/1\/51\n/);
  await step(/Interfaces/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await vsxOobSecondary.fill("198.51.100.23");
  assert.equal(await vsxConfirm.count(), 0);
  assert.match(await copyCli("01-vsx-primary-setup.cli"), /keepalive peer 198\.51\.100\.23 source 198\.51\.100\.21 vrf mgmt/);

  for (const [sku, downlinks] of [["JL658A", 24], ["JL667A", 48]]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, sku);
    await firmware.selectOption("10.16.1060");
    await hostname.fill("lab-cx-vsx-a");
    assert.equal(await topology.locator('option[value="aruba-vsf"]').count(), 1);
    await topology.selectOption("aruba-vsx");
    await step(/Interfaces/);
    await vsxPeer.fill("lab-cx-vsx-b");
    await vsxField("System MAC của cặp VSX").fill("02:00:00:00:02:00");
    await vsxField("IPv4/31 keepalive của Primary").fill("192.0.2.10/31");
    await expandedVsx.getByText(/Việc đổi từ Basic sẽ xóa startup-config/).waitFor();
    assert.deepEqual(await primaryIsl1.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
      ["", ...[1, 2, 3, 4].map((offset) => `1/1/${downlinks + offset}`)]);
    const setupA = await copyCli("01-vsx-primary-setup.cli");
    assert.match(setupA, new RegExp(`interface 1/1/${downlinks}\\n routing[\\s\\S]*interface 1/1/${downlinks + 1}\\n lag 256`));
    assert.match(await copyCli("02-vsx-secondary-setup.cli"), /role secondary[\s\S]*keepalive peer 192\.0\.2\.10 source 192\.0\.2\.11/);
    assert.doesNotMatch(setupA, /^profile |^boot |^erase |^copy /m);
    assert.equal(await expandedVsx.getByRole("button", { name: "Tải setup Primary" }).count(), 0);
    await expandedVsx.getByRole("checkbox", { name: /Cả hai switch đã khởi động với profile VSX/ }).check();
    await step(/Review & Export/);
    assert.equal(await download("01-vsx-primary-setup.cli"), setupA);
    const checklist = await download("review-checklist.md");
    assert.match(checklist, /profile vsx[\s\S]*ISL 1 · 25G[\s\S]*MTU ISL tự đặt 9281 byte/);
    await step(/Interfaces/);
    await page.getByLabel("VLAN dùng chung", { exact: true }).fill("20 USERS");
    await vsxPrimaryPorts.fill(`${downlinks}-${downlinks + 1} access 20`);
    assert.equal(await cliPreview("05-vsx-primary-network.cli").count(), 0);
    await vsxPrimaryPorts.fill("7-10 access 20");
    await vsxLags.fill("10 active 1-2 3-4 access 20");
    const networkB = await copyCli("06-vsx-secondary-network.cli");
    assert.match(networkB, /interface lag 10 multi-chassis[\s\S]*interface 1\/1\/4\n lag 10/);
    await vsxEvidence.fill(vsxText.replaceAll("lab-vsx-a", "lab-cx-vsx-a").replaceAll("lab-vsx-b", "lab-cx-vsx-b"));
    await vsxRead.click();
    await vsxConfirm.check();
    await step(/Review & Export/);
    assert.equal(await download("06-vsx-secondary-network.cli"), networkB);
  }

  await chooseVendor("paloalto");
  const panHaModel = "PA-3430";
  await selectDevice(deviceModel, panHaModel);
  await firmware.selectOption("11.2.15");
  assert.equal(await topology.locator("option[value=panos-ha]").count(), 0);
  await firmware.selectOption("11.2.16-h2");
  await hostname.fill("lab-pan-ha-a");
  await topology.selectOption("panos-ha");
  await step(/Baseline/);
  await page.getByLabel("DNS IPv4 chính", { exact: true }).fill("203.0.113.53");
  await step(/Interfaces/);
  const panHaSetup = page.getByRole("group", { name: "Dựng cặp Palo Alto HA", exact: true });
  for (const [label, value] of [
    ["Hostname node B", "lab-pan-ha-b"], ["Group ID", "23"],
    ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
    ["Gateway MGT node A", "192.0.2.1"], ["IPv4/30 HA1 của node A", "198.51.100.1/30"],
    ["IPv4/30 HA1 Backup của node A", "198.51.100.5/30"], ["IPv4/30 HA2 của node A", "198.51.100.10/30"],
  ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
  await panHaSetup.getByText(/SFP\+ DAC thụ động 10G · Node B 198\.51\.100\.9\/30/).waitFor();
  assert.equal(await panHaSetup.getByRole("button", { name: "Tải candidate node A", exact: true }).count(), 0);
  await captureClipboard();
  const panPreviewA = await copyCli("01-panos-ha-node-a.cli");
  const panPreviewB = await copyCli("02-panos-ha-node-b.cli");
  assert.match(panPreviewA, /interface ha1 port ha1-a[\s\S]*interface ha1-backup port ha1-b[\s\S]*interface ha2 port hsci/);
  assert.match(panPreviewB, /ha2 ip-address 198\.51\.100\.9\n/);
  assert.match(await copyCli("03-panos-ha-active-baseline.cli"), /dns-setting servers primary 203\.0\.113\.53/);
  await panHaSetup.getByRole("checkbox", { name: /Khởi động Standard Mode/ }).check();
  await step(/Review & Export/);
  const panNodeASetup = await download("01-panos-ha-node-a.cli");
  const panNodeBSetup = await download("02-panos-ha-node-b.cli");
  assert.equal(panNodeASetup, panPreviewA);
  assert.equal(panNodeBSetup, panPreviewB);
  assert.match(await download("review-checklist.md"), /front-panel-3400-series/);
  assert.match(panNodeASetup, /hostname lab-pan-ha-a[\s\S]*interface ha2 ip-address 198\.51\.100\.10[\s\S]*state-synchronization transport udp/);
  assert.match(panNodeBSetup, /hostname lab-pan-ha-b[\s\S]*system ip-address 192\.0\.2\.12 netmask 255\.255\.255\.0 default-gateway 192\.0\.2\.1/);
  assert.doesNotMatch(panNodeASetup + panNodeBSetup, /^(?:commit|request |delete )/m);
  const panHaCleanup = "05-panos-ha-active-cleanup.cli";
  const panHaNetwork = "06-panos-ha-active-network.cli";
  assert.equal(await downloadButton(panHaNetwork).count(), 0);
  await step(/Interfaces/);
  const panDefaults = page.getByLabel("Xác nhận trạng thái PAN-OS", { exact: true });
  const panLayer3 = page.getByLabel("Ethernet Layer 3", { exact: true });
  await panDefaults.selectOption("removeFactoryVwire");
  await panLayer3.fill("ethernet1/1 203.0.113.2/29 untrust");
  await page.getByLabel("Aggregate Ethernet (LACP)", { exact: true }).fill("ae1 active ethernet1/3,ethernet1/4 - -");
  await page.getByLabel("Subinterface 802.1Q", { exact: true }).fill("ae1 100 203.0.113.129/25 users");
  const haCapture = (host, role, localIp, peerIp) => {
    const node = (state, ip) => `    Mode: Active-Passive\n    State: ${state} (last 2 minutes)\n    Device Information:\n      Model: ${panHaModel}\n      Management IPv4 Address: ${ip}\n    Version Information:\n      Build Release: 11.2.16-h2`;
    return `admin@${host}(${role})> show high-availability all\nGroup 23:\n  Mode: Active-Passive\n  Local Information:\n${node(role, `${localIp}/24`)}\n  Peer Information:\n    Connection status: up\n${node(role === "active" ? "passive" : "active", peerIp)}\n  Configuration Synchronization:\n    Enabled: yes\n    Running Configuration: synchronized`;
  };
  const panEvidenceText = `${haCapture("lab-pan-ha-a", "passive", "192.0.2.11", "192.0.2.12")}\n\n${haCapture("lab-pan-ha-b", "active", "192.0.2.12", "192.0.2.11")}`;
  const panHaEvidence = page.getByRole("group", { name: "Xác minh cặp Palo Alto HA", exact: true });
  const panStatus = panHaEvidence.getByLabel("Kết quả show high-availability all trên hai node", { exact: true });
  const panRead = panHaEvidence.getByRole("button", { name: "Đọc trạng thái Palo Alto HA", exact: true });
  const panAck = panHaEvidence.getByRole("checkbox", { name: /Đã đối chiếu hai hostname, serial/ });
  await panStatus.fill(panEvidenceText.replace(panHaModel, "PA-3410"));
  await panRead.click();
  await panHaEvidence.getByText(/Model và Build Release/).waitFor();
  assert.equal(await panAck.count(), 0);
  await panStatus.fill(panEvidenceText.replace("Running Configuration: synchronized", "Running Configuration: not synchronized"));
  await panRead.click();
  await panHaEvidence.getByText(/Configuration Synchronization cần báo Enabled yes/).waitFor();
  assert.equal(await panAck.count(), 0);
  await panStatus.fill(panEvidenceText.replace("  Peer Information:", "    State Synchronization: Complete; type: ethernet\n  Peer Information:"));
  await panRead.click();
  await panHaEvidence.getByText(/HA2 cần đồng bộ phiên hoàn tất qua UDP/).waitFor();
  assert.equal(await panAck.count(), 0);
  await panStatus.fill(panEvidenceText);
  await panRead.click();
  await expectFocus("field-deployment.reviewed");
  await panAck.press("Space");
  await page.getByLabel("Xác nhận dọn virtual wire", { exact: true }).selectOption("yes");
  assert.equal(await panAck.isChecked(), false);
  await panAck.check();
  await step(/Review & Export/);
  const cleanupCandidate = await download(panHaCleanup);
  assert.match(cleanupCandidate, /^configure\ndelete rulebase security rules rule1[\s\S]*delete network interface ethernet ethernet1\/2\nexit\n$/);
  assert.doesNotMatch(cleanupCandidate, /^set |^commit|^request /m);
  assert.equal(await downloadButton(panHaNetwork).count(), 0);
  await step(/Interfaces/);
  await panDefaults.selectOption("reviewed");
  assert.equal(await panAck.count(), 0);
  await panStatus.fill(panEvidenceText);
  await panRead.click();
  await expectFocus("field-deployment.reviewed");
  await panAck.check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const panHaBundle = await downloadBundle("lab-pan-ha-a-review.zip");
  assert.deepEqual(Object.keys(panHaBundle).sort(), ["00-preflight-readonly.txt", "03-panos-ha-active-baseline.cli",
    "04-panos-ha-passive-baseline.cli", panHaNetwork, "review-checklist.md"]);
  assert.match(panHaBundle["04-panos-ha-passive-baseline.cli"], /hostname lab-pan-ha-a[\s\S]*dns-setting servers primary 203\.0\.113\.53/);
  assert.doesNotMatch(panHaBundle["04-panos-ha-passive-baseline.cli"], /password-complexity/);
  assert.match(panHaBundle["03-panos-ha-active-baseline.cli"], /hostname lab-pan-ha-b[\s\S]*password-complexity minimum-length 14/);
  assert.match(panHaBundle[panHaNetwork], /ethernet1\/1 layer3 ip 203\.0\.113\.2\/29[\s\S]*aggregate-ethernet ae1 layer3 units ae1\.100 tag 100/);
  assert.doesNotMatch(panHaBundle[panHaNetwork], /^(?:delete |commit|request )/m);
  assert.match(panHaBundle["review-checklist.md"], /Active đã đọc là lab-pan-ha-b/);
  const savedPanHa = await saveDraft("lab-pan-ha-a-draft.json");
  assert.doesNotMatch(savedPanHa.toString("utf8"), /Configuration Synchronization|observation|reviewed|prepReviewed|vwireConfirmed/);
  await stageDraft(savedPanHa);
  await openDraft();
  assert.equal(await topology.inputValue(), "panos-ha");
  await step(/Interfaces/);
  assert.equal(await panAck.count(), 0);
  assert.equal(await panLayer3.inputValue(), "ethernet1/1 203.0.113.2/29 untrust");
  await step(/Review & Export/);
  assert.equal(await downloadButton(panHaNetwork).count(), 0);

  for (const [model, version, cable, verifyZtp] of [
    ["PA-1410", "11.1.16-h5", /SFP\+ DAC thụ động 10G/, true],
    ["PA-3220", "11.1.16-h5", /SFP\+ DAC thụ động 10G/, false],
    ["PA-5220", "11.2.16-h2", /QSFP\+ AOC 40G/, false],
    ["PA-5445", "11.2.16-h2", /QSFP\+ 40G/, true],
  ]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await firmware.selectOption(version);
    await hostname.fill("lab-hsci-a");
    await topology.selectOption("panos-ha");
    await step(/Interfaces/);
    for (const [label, value] of [
      ["Hostname node B", "lab-hsci-b"], ["Group ID", "23"],
      ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
      ["Gateway MGT node A", "192.0.2.1"], ["IPv4/30 HA1 của node A", "198.51.100.1/30"],
    ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
    await panHaSetup.getByText(cable).waitFor();
    assert.equal(await panHaSetup.getByLabel("IPv4/30 HA2 của node A", { exact: true }).count(), 0);
    const finalHaField = panHaSetup.getByLabel("IPv4/30 HA1 Backup của node A", { exact: true });
    assert.equal(await cliPreview("01-panos-ha-node-a.cli").count(), 0);
    await finalHaField.fill("198.51.100.5/30");
    await expectFocus("field-deployment.ha1BackupA");
    assert.equal(await panHaSetup.getByRole("button", { name: /Áp dụng|Tải candidate/ }).count(), 0);
    const liveA = await copyCli("01-panos-ha-node-a.cli");
    const liveB = await copyCli("02-panos-ha-node-b.cli");
    assert.match(liveA, /ha1-backup ip-address 198\.51\.100\.5/);
    assert.match(liveB, /ha1-backup ip-address 198\.51\.100\.6/);
    assert.match(liveA, /ha2 port hsci[\s\S]*transport ethernet/);
    assert.doesNotMatch(liveA + liveB, /ha2 (?:ip-address|netmask)|^(?:commit|request |delete )/m);
    assert.match(await copyCli("03-panos-ha-active-baseline.cli"), /password-complexity minimum-length 14/);
    await finalHaField.fill("198.51.100.3/30");
    assert.equal(await cliPreview("01-panos-ha-node-a.cli").count(), 0);
    await finalHaField.fill("198.51.100.13/30");
    assert.match(await copyCli("02-panos-ha-node-b.cli"), /ha1-backup ip-address 198\.51\.100\.14/);
    const evidence = [
      haCapture("lab-hsci-a", "passive", "192.0.2.11", "192.0.2.12"),
      haCapture("lab-hsci-b", "active", "192.0.2.12", "192.0.2.11"),
    ].join("\n\n").replaceAll(panHaModel, model).replaceAll("11.2.16-h2", version);
    await panStatus.fill(evidence.replace("  Peer Information:", "    State Synchronization: Complete; type: udp\n  Peer Information:"));
    await panRead.click();
    await panHaEvidence.getByText(/HA2 cần đồng bộ phiên hoàn tất qua Ethernet/).waitFor();
    assert.equal(await panAck.count(), 0);
    await panStatus.fill(evidence);
    await panRead.click();
    await panAck.check();
    await step(/Review & Export/);
    assert.match(await download("03-panos-ha-active-baseline.cli"), /hostname lab-hsci-b/);
    assert.equal((await download("00-preflight-readonly.txt")).includes("show system ztp status"), verifyZtp);
  }

  for (const model of ["PA-820", "PA-850"]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await firmware.selectOption("11.1.16-h2");
    assert.equal(await topology.locator("option[value=panos-ha]:enabled").count(), 0);
    await firmware.selectOption("11.1.16-h5");
    await hostname.fill("lab-pa800-a");
    await topology.selectOption("panos-ha");
    await step(/Interfaces/);
    for (const [label, value] of [
      ["Hostname node B", "lab-pa800-b"], ["Group ID", "23"],
      ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
      ["Gateway MGT node A", "192.0.2.1"],
    ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
    assert.equal(await panHaSetup.getByLabel(/IPv4\/30 (HA1 Backup|HA2) của node A/).count(), 0);
    assert.equal(await panHaSetup.getByLabel(/Cổng (HA1 Backup|HA2)/).count(), 0);
    const ha1 = panHaSetup.getByLabel("IPv4/30 HA1 của node A", { exact: true });
    await ha1.fill("198.51.100.3/30");
    assert.equal(await cliPreview("01-panos-ha-node-a.cli").count(), 0);
    await ha1.fill("198.51.100.1/30");
    await expectFocus("field-deployment.ha1A");
    assert.equal(await panHaSetup.getByRole("button", { name: /Áp dụng|Tải candidate/ }).count(), 0);
    const a = await copyCli("01-panos-ha-node-a.cli");
    const b = await copyCli("02-panos-ha-node-b.cli");
    assert.match(a, /ha1 port dedicated-ha1[\s\S]*ha1-backup port management[\s\S]*ha2 port dedicated-ha2[\s\S]*peer-ip-backup 192\.0\.2\.12/);
    assert.match(b, /ha1 ip-address 198\.51\.100\.2[\s\S]*peer-ip-backup 192\.0\.2\.11/);
    assert.match(await copyCli("03-panos-ha-active-baseline.cli"), /password-complexity minimum-length 14/);
    await step(/Review & Export/);
    assert.equal(await downloadButton("01-panos-ha-node-a.cli").count(), 0);
    assert.equal(await downloadButton("03-panos-ha-active-baseline.cli").count(), 0);
    assert.match(await download("review-checklist.md"), /HA1 Backup \| MGT ↔ MGT qua mạng OOB/);
    await step(/Interfaces/);
    const capture = (hostname, role, localMgt, peerMgt, localHa1) =>
      haCapture(hostname, role, localMgt, peerMgt).replaceAll(panHaModel, model).replaceAll("11.2.16-h2", "11.1.16-h5")
        .replace("  Peer Information:", [
          "    HA1 Control Link Information:", "      Interface: dedicated-ha1", `      IP Address: ${localHa1}/30`, "      Link State: Up",
          "    HA1 Backup Control Link Information:", "      Interface: management", `      IP Address: ${localMgt}/24`, "      Link State: Up",
          "    HA2 Data Link Information:", "      Interface: dedicated-ha2", "      Link State: Up",
          "    State Synchronization: Complete; type: ethernet", "  Peer Information:",
        ].join("\n"))
        .replace("  Configuration Synchronization:", [
          "    HA1 Backup Control Link Information:", `      IP Address: ${peerMgt}`, "      Connection up",
          "  Configuration Synchronization:",
        ].join("\n"));
    const evidence = [
      capture("lab-pa800-a", "passive", "192.0.2.11", "192.0.2.12", "198.51.100.1"),
      capture("lab-pa800-b", "active", "192.0.2.12", "192.0.2.11", "198.51.100.2"),
    ].join("\n\n");
    await panStatus.fill(evidence.replace("Interface: dedicated-ha2", "Interface: hsci"));
    await panRead.click();
    await panHaEvidence.getByText(/cần cổng dedicated-ha2/).waitFor();
    assert.equal(await panAck.count(), 0);
    await panStatus.fill(evidence);
    await panRead.click();
    await panAck.check();
    await step(/Review & Export/);
    assert.match(await download("03-panos-ha-active-baseline.cli"), /hostname lab-pa800-b/);
    assert.equal((await download("00-preflight-readonly.txt")).includes("show system setting ports-9-12-speed"), model === "PA-850");
  }

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "PA-555-POE");
  await firmware.selectOption("12.1.10-h4");
  await hostname.fill("lab-pa555-a");
  await topology.selectOption("panos-ha");
  await step(/Interfaces/);
  for (const [label, value] of [
    ["Hostname node B", "lab-pa555-b"], ["Group ID", "23"],
    ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
    ["Gateway MGT node A", "192.0.2.1"],
  ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
  const webHaTable = panHaSetup.getByRole("table", { name: "Thiết lập HA theo node" });
  const webHaBackup = panHaSetup.getByLabel("IPv4/30 HA1 Backup của node A", { exact: true });
  assert.equal(await webHaTable.count(), 0);
  await webHaBackup.fill("198.51.100.5/30");
  await expectFocus("field-deployment.ha1BackupA");
  await webHaTable.getByRole("row", { name: "Backup Peer HA1 IP Address 198.51.100.6 198.51.100.5" }).waitFor();
  await panHaSetup.getByText(/Tắt PoE trên hai cổng HA đã chọn/).waitFor();
  const webHaCli = await copyCli("02-panos-ha-node-b.cli");
  assert.equal(webHaCli.match(/^set deviceconfig system /gm)?.length, 3);
  assert.doesNotMatch(webHaCli, /high-availability|^commit/m);
  await panHaSetup.getByLabel("IPv4/CIDR MGT node B", { exact: true }).fill("192.0.2.17/24");
  await webHaTable.getByRole("row", { name: "Peer HA1 IP Address 192.0.2.17 192.0.2.11", exact: true }).waitFor();
  assert.match(await copyCli("02-panos-ha-node-b.cli"), /ip-address 192\.0\.2\.17/);
  await webHaBackup.fill("198.51.100.3/30");
  assert.equal(await webHaTable.count(), 0);
  assert.equal(await cliPreview("02-panos-ha-node-b.cli").count(), 0);
  await webHaBackup.fill("198.51.100.5/30");
  const currentWebCli = await copyCli("02-panos-ha-node-b.cli");
  await panHaSetup.getByRole("checkbox", { name: /Đã kiểm tra hai firewall mới/ }).check();
  await step(/Review & Export/);
  assert.equal(await download("02-panos-ha-node-b.cli"), currentWebCli);
  assert.equal(await downloadButton("03-panos-ha-active-baseline.cli").count(), 0);
  assert.doesNotMatch(await download("00-preflight-readonly.txt"), /show high-availability (?:interface|ha2_keepalive|state-synchronization)/);
  await step(/Interfaces/);
  await panStatus.fill([
    haCapture("lab-pa555-a", "passive", "192.0.2.11", "192.0.2.17"),
    haCapture("lab-pa555-b", "active", "192.0.2.17", "192.0.2.11"),
  ].join("\n\n").replaceAll(panHaModel, "PA-555-POE").replaceAll("11.2.16-h2", "12.1.10-h4"));
  await panRead.click();
  await panAck.check();
  await step(/Review & Export/);
  assert.match(await download("03-panos-ha-active-baseline.cli"), /hostname lab-pa555-b/);

  for (const [model, ha1Port, transport] of [
    ["PA-445", "management", "Ethernet"], ["PA-3430", "HA1-A", "UDP"], ["PA-5445", "HA1-A", "Ethernet"],
  ]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await firmware.selectOption("12.1.10-h4");
    await hostname.fill("lab-pan12-a");
    await topology.selectOption("panos-ha");
    await step(/Interfaces/);
    const dedicated = ha1Port === "HA1-A";
    for (const [label, value] of [
      ["Hostname node B", "lab-pan12-b"], ["Group ID", "23"],
      ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
      ["Gateway MGT node A", "192.0.2.1"],
      ...(dedicated ? [["IPv4/30 HA1 của node A", "198.51.100.1/30"]] : []),
      ...(transport === "UDP" ? [["IPv4/30 HA2 của node A", "198.51.100.9/30"]] : []),
    ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
    assert.equal(await webHaTable.count(), 0);
    await webHaBackup.fill("198.51.100.5/30");
    await expectFocus("field-deployment.ha1BackupA");
    await webHaTable.getByRole("row", { name: `Control Link (HA1) · Port ${ha1Port} ${ha1Port}`, exact: true }).waitFor();
    await webHaTable.getByRole("row", { name: `Data Link (HA2) · Transport ${transport} ${transport}`, exact: true }).waitFor();
    assert.equal(await webHaTable.getByRole("row", { name: /Data Link \(HA2\) · IP Address/ }).count(), transport === "UDP" ? 1 : 0);
    assert.equal(await panHaSetup.getByRole("button", { name: /Áp dụng|Tải CLI quản trị/ }).count(), 0);
    assert.match(await copyCli("01-panos-ha-node-a.cli"), /set deviceconfig system hostname lab-pan12-a/);
    const b = await copyCli("02-panos-ha-node-b.cli");
    assert.match(b, /set deviceconfig system hostname lab-pan12-b/);
    assert.doesNotMatch(b, /set deviceconfig high-availability|^set network /m);
    assert.match(await copyCli("03-panos-ha-active-baseline.cli"), /password-complexity minimum-length 14/);
    if (transport === "UDP") {
      await panHaSetup.getByText("Priority và tùy chọn HA", { exact: true }).click();
      await panHaSetup.getByRole("checkbox", { name: /Bật heartbeat bổ sung/ }).check();
      await webHaTable.getByRole("row", { name: "Heartbeat Backup Enabled Enabled", exact: true }).waitFor();
      const ha2 = panHaSetup.getByLabel("IPv4/30 HA2 của node A", { exact: true });
      await ha2.fill("198.51.100.11/30");
      assert.equal(await webHaTable.count(), 0);
      assert.equal(await cliPreview("02-panos-ha-node-b.cli").count(), 0);
      await ha2.fill("198.51.100.9/30");
      assert.equal(await copyCli("02-panos-ha-node-b.cli"), b);
      const capture = [
        haCapture("lab-pan12-a", "passive", "192.0.2.11", "192.0.2.12"),
        haCapture("lab-pan12-b", "active", "192.0.2.12", "192.0.2.11"),
      ].join("\n\n").replaceAll("11.2.16-h2", "12.1.10-h4").replaceAll("  Peer Information:",
        "    State Synchronization: Complete; type: ethernet\n  Peer Information:");
      await panStatus.fill(capture);
      await panRead.click();
      await panHaEvidence.getByText(/HA2 cần đồng bộ phiên hoàn tất qua UDP/).waitFor();
      await panStatus.fill(capture.replaceAll("type: ethernet", "type: udp"));
      await panRead.click();
      await panAck.check();
      await step(/Review & Export/);
      assert.match(await download("03-panos-ha-active-baseline.cli"), /hostname lab-pan12-b/);
    }
  }

  async function openBranchHa(model, version, prefix) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await firmware.selectOption(version);
    await hostname.fill(`${prefix}-a`);
    await topology.selectOption("panos-ha");
    await step(/Interfaces/);
    for (const [label, value] of [
      ["Hostname node B", `${prefix}-b`], ["Group ID", "23"],
      ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
      ["Gateway MGT node A", "192.0.2.1"], ["IPv4/30 HA1 Backup của node A", "198.51.100.5/30"],
    ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
    await expectFocus("field-deployment.ha1BackupA");
    assert.equal(await panHaSetup.getByLabel("IPv4/30 HA1 của node A", { exact: true }).count(), 0);
    assert.equal(await panHaSetup.getByLabel("IPv4/30 HA2 của node A", { exact: true }).count(), 0);
  }

  await openBranchHa("PA-440", "11.1.16-h5", "lab-pa440");
  const haBackupPort = panHaSetup.getByLabel("Cổng HA1 Backup", { exact: true });
  const haDataPort = panHaSetup.getByLabel("Cổng HA2", { exact: true });
  assert.equal(await haBackupPort.inputValue(), "ethernet1/7");
  assert.equal(await haDataPort.inputValue(), "ethernet1/8");
  assert.equal(await haBackupPort.locator('option[value="ethernet1/8"]').isDisabled(), true);
  const pa440SetupA = await copyCli("01-panos-ha-node-a.cli");
  const pa440SetupB = await copyCli("02-panos-ha-node-b.cli");
  assert.match(pa440SetupA, /system hostname lab-pa440-a[\s\S]*system ip-address 192\.0\.2\.11 netmask[\s\S]*ethernet1\/7 ha\nset network interface ethernet ethernet1\/8 ha[\s\S]*interface ha1 port management[\s\S]*group peer-ip 192\.0\.2\.12\n/);
  assert.match(pa440SetupB, /system hostname lab-pa440-b[\s\S]*system ip-address 192\.0\.2\.12 netmask[\s\S]*ha1-backup ip-address 198\.51\.100\.6\n[\s\S]*group peer-ip 192\.0\.2\.11\n/);
  await panLayer3.fill("ethernet1/8 203.0.113.2/29 untrust");
  assert.equal(await cliPreview("01-panos-ha-node-a.cli").count(), 0);
  assert.equal(await cliPreview("02-panos-ha-node-b.cli").count(), 0);
  await panLayer3.fill("");
  assert.equal(await copyCli("02-panos-ha-node-b.cli"), pa440SetupB);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  const sharedPanEditor = page.locator("#field-livePanosRows").locator("xpath=..");
  await sharedPanEditor.getByRole("button", { name: "Thêm cổng Layer 3", exact: true }).click();
  const sharedPanRow = sharedPanEditor.getByRole("group", { name: "Dòng 1 · Ethernet Layer 3", exact: true });
  const sharedPanPort = sharedPanRow.getByLabel("Cổng Ethernet", { exact: true });
  const sharedPanCidr = sharedPanRow.getByLabel("IPv4/CIDR", { exact: true });
  await sharedPanPort.selectOption("ethernet1/8");
  await sharedPanRow.getByLabel("Chế độ IPv4", { exact: true }).selectOption("static");
  await sharedPanRow.getByLabel("Zone Layer 3", { exact: true }).fill("untrust");
  await sharedPanCidr.fill("203.0.113.");
  await step(/Thiết bị/);
  await topology.selectOption("panos-ha");
  await step(/Interfaces/);
  assert.equal(await sharedPanCidr.inputValue(), "203.0.113.");
  assert.equal(await sharedPanPort.inputValue(), "ethernet1/8");
  assert.equal(await sharedPanPort.locator('option[value="ethernet1/8"]').isDisabled(), true);
  await sharedPanCidr.fill("203.0.113.2/29");
  assert.equal(await cliPreview("01-panos-ha-node-a.cli").count(), 0);
  assert.equal(await cliPreview(panHaNetwork).count(), 0);
  await sharedPanPort.selectOption("ethernet1/3");
  assert.equal(await copyCli("02-panos-ha-node-b.cli"), pa440SetupB);
  assert.match(await copyCli(panHaNetwork), /ethernet1\/3 layer3 ip 203\.0\.113\.2\/29/);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  assert.equal(await sharedPanPort.inputValue(), "ethernet1/3");
  assert.equal(await sharedPanCidr.inputValue(), "203.0.113.2/29");
  assert.match(await copyCli("02-interfaces.cli"), /ethernet1\/3 layer3 ip 203\.0\.113\.2\/29/);
  await step(/Thiết bị/);
  await topology.selectOption("panos-ha");
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-panos-ha-active-baseline.cli").count(), 0);

  await openBranchHa("PA-445", "11.2.16-h2", "lab-pa445");
  assert.equal(await haBackupPort.inputValue(), "ethernet1/4");
  assert.equal(await haDataPort.inputValue(), "ethernet1/5");
  assert.equal(await haBackupPort.locator('option[value="ethernet1/6"]').count(), 0);
  await haBackupPort.selectOption("ethernet1/3");
  assert.equal(await haDataPort.locator('option[value="ethernet1/3"]').isDisabled(), true);
  await panHaSetup.getByText(/ethernet1\/3 ↔ ethernet1\/3 · RJ45 · Node B 198\.51\.100\.6\/30/).waitFor();
  const branchPreview = await copyCli("01-panos-ha-node-a.cli");
  assert.match(branchPreview, /interface ha1-backup port ethernet1\/3[\s\S]*interface ha2 port ethernet1\/5/);
  await panLayer3.fill("ethernet1/3 - -");
  assert.equal(await cliPreview("01-panos-ha-node-a.cli").count(), 0);
  await panLayer3.fill("");
  assert.equal(await copyCli("01-panos-ha-node-a.cli"), branchPreview);
  await panHaSetup.getByRole("checkbox", { name: /Đã kiểm tra ethernet1\/3 và ethernet1\/5 còn trống/ }).check();
  await step(/Review & Export/);
  const branchCandidate = await download("01-panos-ha-node-a.cli");
  assert.equal(branchCandidate, branchPreview);
  assert.match(branchCandidate, /ethernet1\/3 ha\nset network interface ethernet ethernet1\/5 ha[\s\S]*ha1 port management[\s\S]*state-synchronization transport ethernet/);
  assert.doesNotMatch(branchCandidate, /interface ha(?:1|2) ip-address|permitted-ip|^commit/m);
  await step(/Interfaces/);
  await panDefaults.selectOption("reviewed");
  await panLayer3.fill("ethernet1/3 203.0.113.2/29 untrust");
  await page.getByText(/Dòng 1: ethernet1\/3 dành riêng cho HA1 Backup/).first().waitFor();
  const branchEvidence = panEvidenceText.replaceAll(panHaModel, "PA-445").replaceAll("lab-pan-ha-", "lab-pa445-");
  await panStatus.fill(branchEvidence.replace("    Connection status: up", "    Connection status: up\n    HA1 Backup Control Link Information:\n      Connection down; Reason: Never able to connect to peer"));
  await panRead.click();
  await panHaEvidence.getByText(/HA1 Backup đang báo Down/).waitFor();
  assert.equal(await panAck.count(), 0);
  await panStatus.fill(branchEvidence);
  await panRead.click();
  await panAck.check();
  await step(/Review & Export/);
  assert.equal(await downloadButton(panHaNetwork).count(), 0);
  await step(/Interfaces/);
  await panLayer3.fill("ethernet1/6 203.0.113.2/29 untrust");
  await panAck.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const branchShared = await downloadBundle("lab-pa445-a-review.zip");
  assert.match(branchShared[panHaNetwork], /set network interface ethernet ethernet1\/6 layer3 ip 203\.0\.113\.2\/29/);
  assert.doesNotMatch(branchShared[panHaNetwork], /ethernet1\/[35]/);
  await page.setViewportSize({ width: 1320, height: 900 });

  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await selectDevice(deviceModel, "VM-100-ESXi");
  await firmware.selectOption("11.2.16-h2");
  await hostname.fill("lab-vm-a");
  assert.equal(await topology.inputValue(), "standalone");
  await step(/Interfaces/);
  const vmLayer3 = "ethernet1/2 203.0.113.2/29 untrust";
  await panLayer3.fill(vmLayer3);
  await step(/Thiết bị/);
  await topology.selectOption("panos-ha");
  await step(/Interfaces/);
  assert.equal(await panLayer3.inputValue(), vmLayer3);
  for (const [label, value] of [
    ["Hostname node B", "lab-vm-b"], ["Group ID", "7"],
    ["IPv4/CIDR MGT node A", "192.0.2.11/24"], ["IPv4/CIDR MGT node B", "192.0.2.12/24"],
    ["Gateway MGT node A", "192.0.2.1"], ["IPv4/30 HA1 Backup của node A", "198.51.100.5/30"],
  ]) await panHaSetup.getByLabel(label, { exact: true }).fill(value);
  const vmBackupPort = panHaSetup.getByLabel("vNIC HA1 Backup", { exact: true });
  const vmHa2Port = panHaSetup.getByLabel("vNIC HA2", { exact: true });
  assert.equal(await vmBackupPort.inputValue(), "ethernet1/3");
  assert.equal(await vmHa2Port.inputValue(), "ethernet1/4");
  assert.equal(await vmBackupPort.locator('option[value="ethernet1/2"]').isDisabled(), true);
  await panHaSetup.locator("#panos-ha-options > summary").click();
  const vmPriority = panHaSetup.getByLabel("Device Priority node A", { exact: true });
  assert.equal(await vmPriority.inputValue(), "100");
  await vmPriority.fill("70");

  function vmCapture(side, joined, lastPort = 4) {
    const isA = side === "a";
    const currentIp = isA ? "192.0.2.11" : "192.0.2.12";
    const peerIp = isA ? "192.0.2.12" : "192.0.2.11";
    const backupIp = isA ? "198.51.100.5" : "198.51.100.6";
    const backupPeer = isA ? "198.51.100.6" : "198.51.100.5";
    const host = joined ? `lab-vm-${side}` : "PAN-VM";
    const prompt = `admin@${host}>`;
    const mac = `02:00:00:00:0${side}:`;
    const detail = (role, ip) => `    Mode: Active-Passive\n    State: ${role}\n    Device Information:\n      Model: PA-VM\n      Management IPv4 Address: ${ip}/24\n    Version Information:\n      Build Release: 11.2.16-h2`;
    return [
      `${prompt} show system info`, `hostname: ${host}`, `mac-address: ${mac}00`,
      `ip-address: ${currentIp}`, "netmask: 255.255.255.0", "default-gateway: 192.0.2.1", "ip-assignment: static",
      "model: PA-VM", `serial: 00790000000000${isA ? 1 : 2}`, "vm-license: VM-100", "vm-mode: VMware ESXi",
      "cloud-mode: non-cloud", "sw-version: 11.2.16-h2", "",
      `${prompt} debug show vm-series interfaces all`, "Interface_name Base-OS_port Base-OS_MAC PCI-ID",
      `mgt eth0 ${mac}00 0000:03:00.0`,
      ...Array.from({ length: lastPort }, (_, index) => {
        const n = index + 1;
        return `Ethernet1/${n} eth${n} ${mac}0${n} 0000:04:0${n}.0`;
      }),
      ...(joined ? [
        "", `${prompt} show high-availability all`, "Group 7:", "  Mode: Active-Passive", "  Local Information:",
        detail(isA ? "passive" : "active", currentIp),
        "    HA1 Control Link Information:", "      Interface: management", "      Link State: Up; Setting: auto",
        "    HA1 Backup Control Link Information:", "      Interface: ethernet1/3", `      IP Address: ${backupIp}/30`, "      Link State: Up; Setting: auto",
        "    HA2 Data Link Information:", "      Interface: ethernet1/4", "      Link State: Up; Setting: auto",
        "    State Synchronization: Complete; type: ethernet", "  Peer Information:", "    Connection status: up",
        detail(isA ? "active" : "passive", peerIp),
        "    HA1 Backup Control Link Information:", `      IP Address: ${backupPeer}`, "      Connection up",
        "    HA2 Data Link Information:", "      Keep-alive config log-only; status up; Primary HA2 Link",
        "  Configuration Synchronization:", "    Enabled: yes", "    Running Configuration: synchronized",
      ] : []),
      prompt,
    ].join("\n");
  }

  const prepA = panHaSetup.getByLabel("Kết quả chuẩn bị node A", { exact: true });
  const prepB = panHaSetup.getByLabel("Kết quả chuẩn bị node B", { exact: true });
  const vmReadPrep = panHaSetup.getByRole("button", { name: "Đọc ánh xạ vNIC hai VM" });
  const vmPrepAck = panHaSetup.getByRole("checkbox", { name: /Hai VM mới, HA đang tắt/ });
  await prepA.fill(vmCapture("a", false));
  await prepB.fill(vmCapture("b", false, 5));
  await vmReadPrep.click();
  await page.getByText(/Hai VM cần cùng danh sách vNIC/).waitFor();
  assert.equal(await vmPrepAck.count(), 0);
  await prepB.fill(vmCapture("b", false));
  await vmReadPrep.click();
  await expectFocus("field-deployment.prepReviewed");
  await vmPrepAck.press("Space");
  await panHaSetup.getByText(/Console A.*02:00:00:00:0a:00/).waitFor();
  assert.equal(await vmHa2Port.locator('option[value="ethernet1/5"]').count(), 0);
  await step(/Review & Export/);
  assert.match(await reviewIssue(/Đọc trạng thái từ cả hai node/).innerText(), /Cần thực hiện/);
  await page.getByRole("heading", { name: "Tệp sẵn sàng cho bước hiện tại", exact: true }).waitFor();
  const vmSetup = await downloadBundle("lab-vm-a-review-partial.zip");
  assert.match(vmSetup["01-panos-ha-node-a.cli"], /ethernet1\/3 ha[\s\S]*ethernet1\/4 ha[\s\S]*device-priority 70[\s\S]*transport ethernet/);
  assert.match(vmSetup["02-panos-ha-node-b.cli"], /hostname lab-vm-b[\s\S]*ha1-backup ip-address 198\.51\.100\.6/);
  assert.equal(vmSetup[panHaNetwork], undefined);
  assert.doesNotMatch(JSON.stringify(vmSetup), /02:00:00:00:0[ab]:|007900000000/);

  await reviewIssue(/Đọc trạng thái từ cả hai node/).press("Enter");
  await expectFocus("field-deployment.observation");
  const vmJoinedSummary = page.getByText("Đọc trạng thái cặp VM đã ghép", { exact: true });
  const vmJoinedA = page.getByLabel("Kết quả HA node A", { exact: true });
  const vmJoinedB = page.getByLabel("Kết quả HA node B", { exact: true });
  const vmJoinedRead = page.getByRole("button", { name: "Xác minh Active và vNIC", exact: true });
  const vmFinalAck = page.getByRole("checkbox", { name: /Đã đối chiếu Dashboard HA/ });
  assert.equal(await vmJoinedA.getAttribute("aria-invalid"), "false");
  await vmJoinedA.fill(vmCapture("a", true));
  await vmJoinedB.fill(vmCapture("b", true).replace("State Synchronization: Complete; type: ethernet", ""));
  await vmJoinedRead.click();
  await page.getByText(/HA2 cần đồng bộ phiên hoàn tất/).waitFor();
  await vmJoinedB.fill(vmCapture("b", true));
  await vmJoinedRead.click();
  await expectFocus("field-deployment.reviewed");
  await vmFinalAck.press("Space");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const vmBundle = await downloadBundle("lab-vm-a-review.zip");
  assert.deepEqual(Object.keys(vmBundle).sort(), ["00-preflight-readonly.txt", "03-panos-ha-active-baseline.cli",
    "04-panos-ha-passive-baseline.cli", panHaNetwork, "review-checklist.md"]);
  assert.match(vmBundle["03-panos-ha-active-baseline.cli"], /hostname lab-vm-b/);
  assert.match(vmBundle[panHaNetwork], /ethernet1\/2 layer3 ip 203\.0\.113\.2\/29/);
  assert.doesNotMatch(vmBundle[panHaNetwork], /ethernet1\/[34]|^commit/m);
  const savedVm = await saveDraft("lab-vm-a-draft.json");
  assert.doesNotMatch(savedVm.toString("utf8"), /vmPreparation|observation|007900000000|02:00:00/);
  await stageDraft(savedVm);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await vmPrepAck.count(), 0);
  assert.equal(await vmFinalAck.count(), 0);
  assert.equal(await panLayer3.inputValue(), vmLayer3);
  await vmJoinedSummary.click();
  await vmJoinedA.fill(vmCapture("a", true));
  await vmJoinedB.fill(vmCapture("b", true));
  await vmJoinedRead.click();
  await vmFinalAck.check();
  await page.getByRole("button", { name: "Xóa xác minh Active", exact: true }).click();
  assert.equal(await vmPrepAck.count(), 0);
  assert.equal(await vmFinalAck.count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton(panHaNetwork).count(), 0);
  assert.equal(await downloadButton("01-panos-ha-node-a.cli").count(), 0);
  await page.setViewportSize({ width: 1320, height: 900 });

  await chooseVendor("cisco");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "NX-OS");
  await selectDevice(deviceModel, "N9K-C93180YC-EX");
  assert.equal(await firmware.inputValue(), "10.3(9)M");
  assert.equal(await topology.locator("option[value=nexus-vpc]").isEnabled(), true);
  await hostname.fill("lab-vpc-ex-a");
  await topology.selectOption("nexus-vpc");
  await step(/Interfaces/);
  const nexusExSetup = page.getByRole("group", { name: "Dựng cặp Nexus vPC", exact: true });
  await nexusExSetup.getByLabel("Hostname peer B", { exact: true }).fill("lab-vpc-ex-b");
  await nexusExSetup.getByLabel("vPC Domain ID", { exact: true }).fill("17");
  await nexusExSetup.getByLabel("IPv4/31 keepalive của peer A", { exact: true }).fill("198.51.100.1/31");
  await captureClipboard();
  const plannedEx = await copyCli("01-vpc-peer-a-setup.cli");
  assert.match(plannedEx, /^switchname lab-vpc-ex-a\n/m);
  assert.match(plannedEx, /interface Ethernet1\/48\n[\s\S]*interface Ethernet1\/49\n[\s\S]*interface Ethernet1\/50\n/);
  assert.equal(await nexusExSetup.getByRole("button", { name: "Tải setup peer A", exact: true }).count(), 0);
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await selectDevice(deviceModel, "N9K-C93180YC-FX");
  assert.equal(await topology.locator("option[value=nexus-vpc]").isEnabled(), true);
  await selectDevice(deviceModel, "N9K-C93240YC-FX2");
  await firmware.selectOption("10.6(4)M");
  await topology.selectOption("nexus-vpc");
  await step(/Interfaces/);
  await page.getByText(/SFP28 DAC 25G/).first().waitFor();
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await selectDevice(deviceModel, "N9K-C93108TC-FX3");
  await firmware.selectOption("10.6(4)M");
  await hostname.fill("lab-vpc-a");
  await step(/Interfaces/);
  const standaloneNxVlan = page.getByLabel("VLAN và SVI NX-OS", { exact: true });
  await standaloneNxVlan.fill("99,Standalone");
  await page.getByLabel("Xác nhận cổng NX-OS", { exact: true }).selectOption("yes");
  await step(/Thiết bị/);
  await topology.selectOption("nexus-vpc");
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  assert.equal(await standaloneNxVlan.inputValue(), "99,Standalone");
  assert.equal(await page.getByLabel("Xác nhận cổng NX-OS", { exact: true }).inputValue(), "");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Thiết bị/);
  await topology.selectOption("nexus-vpc");
  await step(/Interfaces/);
  const nexusVpcSetup = page.getByRole("group", { name: "Dựng cặp Nexus vPC", exact: true });
  await nexusVpcSetup.getByLabel("Hostname peer B", { exact: true }).fill("lab-vpc-b");
  await nexusVpcSetup.getByLabel("vPC Domain ID", { exact: true }).fill("42");
  await nexusVpcSetup.getByLabel("IPv4/31 keepalive của peer A", { exact: true }).fill("198.51.100.1/31");
  await nexusVpcSetup.getByText("Peer B dùng 198.51.100.0/31 trên cùng liên kết.", { exact: true }).waitFor();
  assert.equal(await nexusVpcSetup.getByRole("button", { name: "Tải setup peer A", exact: true }).count(), 0);
  await step(/Review & Export/);
  const plannedVpcA = await cliPreview("01-vpc-peer-a-setup.cli").textContent();
  assert.match(plannedVpcA, /switchname lab-vpc-a[\s\S]*vpc domain 42/);
  await previewSection("01-vpc-peer-a-setup.cli").getByRole("button", { name: "Sao chép CLI", exact: true }).click();
  assert.equal(await page.evaluate(() => window.lastCopiedText), plannedVpcA);
  assert.match(await cliPreview("02-vpc-peer-b-setup.cli").textContent(), /switchname lab-vpc-b[\s\S]*vpc domain 42/);
  assert.equal(await downloadButton("01-vpc-peer-a-setup.cli").count(), 0);
  assert.equal(await downloadButton("04-vpc-peer-b-baseline.cli").count(), 0);
  await step(/Interfaces/);
  await nexusVpcSetup.getByRole("checkbox", { name: /Po100 và VRF VPCKA còn trống/ }).check();
  await step(/Review & Export/);
  for (const [side, local, peer] of [["a", "198.51.100.1", "198.51.100.0"], ["b", "198.51.100.0", "198.51.100.1"]]) {
    const vpcSetup = await download(`0${side === "a" ? 1 : 2}-vpc-peer-${side}-setup.cli`);
    if (side === "a") assert.equal(vpcSetup, plannedVpcA);
    assert.ok(vpcSetup.includes(`switchname lab-vpc-${side}\n`));
    assert.ok(vpcSetup.includes(`peer-keepalive destination ${peer} source ${local} vrf VPCKA\n`));
    assert.match(vpcSetup, /interface port-channel 100\n no shutdown\n vpc peer-link/);
    assert.doesNotMatch(vpcSetup, /^(?:copy |rollback |terminal |interface mgmt0)/m);
  }
  const nexusVpcNetworkA = "05-vpc-peer-a-network.cli";
  const nexusVpcNetworkB = "06-vpc-peer-b-network.cli";
  assert.equal(await downloadButton(nexusVpcNetworkA).count(), 0);
  await step(/Interfaces/);
  const nexusVlans = page.getByLabel("VLAN chung của cặp vPC", { exact: true });
  const nexusPeerAPorts = page.getByLabel("Cổng riêng Peer A", { exact: true });
  const nexusPeerBPorts = page.getByLabel("Cổng riêng Peer B", { exact: true });
  const nexusLags = page.getByLabel("Nhóm LACP qua hai peer vPC", { exact: true });
  const nexusRows = await enterSwitchRows([
    ...sampleSwitchVlans,
    { type: "Cổng", portsA: "13", portsB: "14", mode: "trunk", vlan: "30", tagged: "20" },
    { type: "LACP", id: "11", portsA: "5-6", portsB: "15-16", mode: "access", vlan: "30" },
  ]);
  await captureClipboard();
  const directVpcA = await copyCli(nexusVpcNetworkA);
  const directVpcB = await copyCli(nexusVpcNetworkB);
  assert.match(directVpcA, /interface Ethernet1\/13\n/);
  assert.match(directVpcB, /interface Ethernet1\/14\n/);
  assert.doesNotMatch(directVpcA, /interface Ethernet1\/14\n/);
  await nexusRows.editor.getByText("Dán dữ liệu có sẵn", { exact: true }).click();
  const peerTable = nexusRows.editor.getByLabel("Bảng thiết kế cho hai peer", { exact: true });
  const peerText = "Type\tPorts A\tPorts B\tMode\tVLAN\nport\t17\t18\taccess\t20";
  await peerTable.fill(peerText);
  assert.match(await copyCli(nexusVpcNetworkA), /interface Ethernet1\/17\n/);
  assert.match(await copyCli(nexusVpcNetworkB), /interface Ethernet1\/18\n/);
  await peerTable.fill(peerText.replace("\t18\t", "\t99\t"));
  assert.equal(await peerTable.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview(nexusVpcNetworkA).count(), 0);
  await peerTable.fill("");
  assert.equal(await copyCli(nexusVpcNetworkA), directVpcA);
  assert.doesNotMatch(directVpcB, /interface Ethernet1\/13\n/);
  const pendingVpcB = nexusRows.group(3, "Cổng").getByLabel("Cổng peer B", { exact: true });
  await pendingVpcB.fill("48");
  await nexusRows.editor.getByRole("status").filter({ hasText: /Mục 3.*Ethernet1\/48.*keepalive/ }).waitFor();
  assert.equal(await cliPreview(nexusVpcNetworkA).count(), 0);
  assert.equal(await cliPreview(nexusVpcNetworkB).count(), 0);
  assert.equal(await cliPreview("03-vpc-peer-a-baseline.cli").count(), 1);
  for (const field of [nexusVlans, nexusPeerAPorts, nexusPeerBPorts, nexusLags]) {
    assert.equal(await field.inputValue(), "");
  }
  await step(/Review & Export/);
  await step(/Interfaces/);
  assert.equal(await pendingVpcB.inputValue(), "48");
  await pendingVpcB.fill("14");
  assert.equal(await copyCli(nexusVpcNetworkA), directVpcA);
  assert.equal(await copyCli(nexusVpcNetworkB), directVpcB);
  await enterSwitchRows([
    { type: "Cổng", portsA: "eth1/7-10", mode: "access", vlan: "20" },
    { type: "LACP", id: "10", portsA: "1-2", portsB: "3-4", mode: "access", vlan: "20", lacpMode: "active/non-nexus" },
  ]);
  const liveVpcA = await copyCli(nexusVpcNetworkA);
  assert.match(liveVpcA, /interface Ethernet1\/10\n/);
  assert.match(liveVpcA, /interface port-channel 10\n no lacp graceful-convergence\n vpc 10/);
  assert.equal(await nexusPeerAPorts.inputValue(), "");
  assert.equal(await nexusLags.inputValue(), "");
  await nexusPeerBPorts.fill("11-12,trunk,20+30,30");
  await page.getByLabel("Gateway IPv4 HSRPv2 (tùy chọn)", { exact: true }).fill("20,192.0.2.2/24,192.0.2.3/24,192.0.2.1");
  await page.getByRole("checkbox", { name: /Đặt STP priority khi thiết kế/ }).check();
  const plannedVpcNetworkB = await copyCli(nexusVpcNetworkB);
  function nexusCapture(host, role, count = 0, vlans = "1") {
    return `${host}# show vpc brief
Legend:
                (*) - local vPC is down, forwarding via vPC peer-link
vPC domain id : 42
Peer status : peer adjacency formed ok
vPC keep-alive status : peer is alive
Configuration consistency status : success
Per-vlan consistency status : success
Type-2 consistency status : success
vPC role : ${role}
Number of vPCs configured : ${count}
Virtual-peerlink mode : Disabled
vPC Peer-link status
---------------------------------------------------------------------
id Port Status Active vlans
-- ---- ------ ------------------------------------------------------
1 Po100 up ${vlans}`;
  }
  const nexusEvidence = page.getByLabel("Kết quả show vpc brief trên hai peer", { exact: true });
  const nexusRead = page.getByRole("button", { name: "Đọc trạng thái Nexus vPC", exact: true });
  const nexusReview = page.getByRole("checkbox", { name: /Đã đối chiếu hai hostname, serial, NX-OS/ });
  const observedVpc = `${nexusCapture("lab-vpc-a", "primary")}\n\n${nexusCapture("lab-vpc-b", "secondary")}`;
  await nexusEvidence.fill(observedVpc.replace("Type-2 consistency status : success", "Type-2 consistency status : failed"));
  await nexusRead.click();
  assert.equal(await nexusReview.count(), 0);
  await nexusEvidence.fill(observedVpc);
  await nexusRead.click();
  await expectFocus("field-deployment.reviewed");
  await nexusReview.press("Space");
  await step(/Baseline/);
  await page.getByLabel("DNS IPv4 NX-OS", { exact: true }).fill("203.0.113.53");
  await step(/Review & Export/);
  assert.equal(await downloadButton(nexusVpcNetworkA).count(), 0);
  await reviewIssue(/Đối chiếu cặp, hai link LACP/).press("Enter");
  await expectFocus("field-deployment.reviewed");
  await nexusReview.check();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const nexusBundle = await downloadBundle("lab-vpc-a-review.zip");
  assert.deepEqual(Object.keys(nexusBundle).sort(), ["00-preflight-readonly.txt", "03-vpc-peer-a-baseline.cli", "04-vpc-peer-b-baseline.cli",
    nexusVpcNetworkA, nexusVpcNetworkB, "review-checklist.md"]);
  assert.match(nexusBundle["04-vpc-peer-b-baseline.cli"], /switchname lab-vpc-b[\s\S]*ip name-server 203\.0\.113\.53/);
  assert.match(nexusBundle[nexusVpcNetworkA], /interface port-channel 100\n switchport trunk allowed vlan add 20,30[\s\S]*interface Ethernet1\/1[\s\S]*channel-group 10 mode active[\s\S]*ip address 192\.0\.2\.2\/24/);
  assert.match(nexusBundle[nexusVpcNetworkB], /channel-group 10 mode active[\s\S]*interface Ethernet1\/12[\s\S]*switchport trunk native vlan 30[\s\S]*ip address 192\.0\.2\.3\/24[\s\S]*\n  ip 192\.0\.2\.1/);
  assert.equal(nexusBundle[nexusVpcNetworkB], plannedVpcNetworkB);
  assert.match(nexusBundle[nexusVpcNetworkA], /interface Ethernet1\/5\n[\s\S]*?channel-group 11 mode active/);
  assert.match(nexusBundle[nexusVpcNetworkB], /interface Ethernet1\/15\n[\s\S]*?channel-group 11 mode active/);
  assert.doesNotMatch(nexusBundle[nexusVpcNetworkA], /interface Ethernet1\/14\b/);
  assert.doesNotMatch(nexusBundle[nexusVpcNetworkB], /interface Ethernet1\/13\b/);
  for (const name of [nexusVpcNetworkA, nexusVpcNetworkB]) {
    assert.match(nexusBundle[name], /interface port-channel 10\n no lacp graceful-convergence\n vpc 10/);
  }
  assert.doesNotMatch(nexusBundle[nexusVpcNetworkB], /interface Ethernet1\/(?:48|49|50)\b|^ip route|^copy /m);
  const savedNexusVpc = await saveDraft("lab-vpc-a-draft.json");
  assert.doesNotMatch(savedNexusVpc.toString("utf8"), /peer adjacency formed|observation|reviewed|aCount|prepReviewed/);
  await stageDraft(savedNexusVpc);
  await openDraft();
  assert.equal(await topology.inputValue(), "nexus-vpc");
  await step(/Interfaces/);
  assert.equal(await nexusPeerBPorts.inputValue(), "11-12,trunk,20+30,30");
  assert.equal(await nexusRows.group(3, "Cổng").getByLabel("Cổng peer B", { exact: true }).inputValue(), "14");
  assert.equal(await nexusReview.count(), 0);
  await nexusEvidence.fill(`${nexusCapture("lab-vpc-a", "primary", 1, "1,20")}\n\n${nexusCapture("lab-vpc-b", "secondary", 1, "1,20")}`);
  await nexusRead.click();
  await step(/Review & Export/);
  assert.equal(await reviewIssue(/Cặp đã có vPC phía dưới/).count(), 1);
  assert.equal(await downloadButton(nexusVpcNetworkA).count(), 0);

  await step(/Interfaces/);
  const peerLinkId = nexusVpcSetup.getByLabel("Port-channel của peer-link", { exact: true });
  await peerLinkId.fill("220");
  const linkA1 = nexusVpcSetup.getByLabel("Peer A · Đường peer-link 1", { exact: true });
  assert.deepEqual(await linkA1.locator("option").evaluateAll((options) => options.map((option) => option.value)),
    ["", "Ethernet1/49", "Ethernet1/51", "Ethernet1/52", "Ethernet1/53", "Ethernet1/54"]);
  await linkA1.selectOption("Ethernet1/51");
  await nexusVpcSetup.getByLabel("Peer A · Đường peer-link 2", { exact: true }).selectOption("Ethernet1/52");
  await nexusVpcSetup.getByLabel("Peer B · Đường peer-link 1", { exact: true }).selectOption("Ethernet1/53");
  await nexusVpcSetup.getByLabel("Peer B · Đường peer-link 2", { exact: true }).selectOption("Ethernet1/54");
  await nexusVpcSetup.getByLabel("Đường keepalive", { exact: true }).selectOption("management");
  assert.equal(await cliPreview("01-vpc-peer-a-setup.cli").count(), 0);
  await nexusVpcSetup.getByLabel("IPv4 mgmt0 peer A", { exact: true }).fill("198.51.100.21");
  const mgmtB = nexusVpcSetup.getByLabel("IPv4 mgmt0 peer B", { exact: true });
  await mgmtB.fill("198.51.100.21");
  assert.equal(await mgmtB.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("01-vpc-peer-a-setup.cli").count(), 0);
  await mgmtB.fill("198.51.100.22");
  assert.equal(await nexusVpcSetup.getByRole("button", { name: "Tải setup peer A", exact: true }).count(), 0);
  const customVpcA = await copyCli("01-vpc-peer-a-setup.cli");
  assert.match(customVpcA, /peer-keepalive destination 198\.51\.100\.22 source 198\.51\.100\.21 vrf management/);
  assert.match(customVpcA, /interface Ethernet1\/51\n[\s\S]*channel-group 220 mode active/);
  assert.doesNotMatch(customVpcA, /^interface mgmt0|^vrf context|interface Ethernet1\/53\n/m);
  const customVpcB = await copyCli("02-vpc-peer-b-setup.cli");
  assert.match(customVpcB, /interface Ethernet1\/53\n[\s\S]*interface Ethernet1\/54\n/);
  await pendingVpcB.fill("51");
  assert.match(await copyCli(nexusVpcNetworkB), /interface Ethernet1\/51\n/);
  await nexusPeerAPorts.fill("51,access,20");
  assert.equal(await cliPreview(nexusVpcNetworkA).count(), 0);
  assert.equal(await cliPreview("01-vpc-peer-a-setup.cli").count(), 1);
  await nexusPeerAPorts.fill("");
  await nexusEvidence.fill(observedVpc);
  await nexusRead.click();
  assert.equal(await nexusReview.count(), 0);
  await nexusEvidence.fill(observedVpc.replaceAll("Po100", "Po220"));
  await nexusRead.click();
  await nexusReview.check();
  await step(/Review & Export/);
  assert.match(await download(nexusVpcNetworkB), /interface port-channel 220\n switchport trunk allowed vlan add 20,30/);
  await step(/Interfaces/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await linkA1.selectOption("Ethernet1/49");
  assert.equal(await nexusReview.count(), 0);
  assert.equal(await nexusVpcSetup.getByRole("button", { name: "Tải setup peer A", exact: true }).count(), 0);
  assert.match(await copyCli("01-vpc-peer-a-setup.cli"), /interface Ethernet1\/49\n/);

  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await selectDevice(deviceModel, "N9K-C9336C-FX2");
  await firmware.selectOption("10.6(4)M");
  await hostname.fill("lab-9336-a");
  await topology.selectOption("nexus-vpc");
  await step(/Interfaces/);
  const fx2PortA1 = nexusVpcSetup.getByLabel("Peer A · Đường peer-link 1", { exact: true });
  assert.equal(await fx2PortA1.inputValue(), "Ethernet1/35");
  assert.equal(await nexusVpcSetup.getByLabel("Peer B · Đường peer-link 2", { exact: true }).inputValue(), "Ethernet1/36");
  assert.equal(await nexusVpcSetup.getByLabel("Cổng keepalive peer A", { exact: true }).inputValue(), "Ethernet1/34");
  await nexusVpcSetup.getByLabel("Hostname peer B", { exact: true }).fill("lab-9336-b");
  await nexusVpcSetup.getByLabel("vPC Domain ID", { exact: true }).fill("42");
  await nexusVpcSetup.getByLabel("IPv4/31 keepalive của peer A", { exact: true }).fill("198.51.100.1/31");
  const planned9336A = await copyCli("01-vpc-peer-a-setup.cli");
  assert.match(planned9336A, /interface Ethernet1\/34\n[\s\S]*interface Ethernet1\/35\n[\s\S]*interface Ethernet1\/36\n/);
  assert.match(await copyCli("02-vpc-peer-b-setup.cli"), /switchname lab-9336-b[\s\S]*peer-keepalive destination 198\.51\.100\.1/);
  await nexusVlans.fill("20,USERS");
  await nexusPeerAPorts.fill("33-34,access,20");
  assert.equal(await cliPreview(nexusVpcNetworkA).count(), 0);
  await nexusPeerAPorts.fill("32-33,access,20");
  await nexusPeerBPorts.fill("31,access,20");
  const nativeNetworkA = await copyCli(nexusVpcNetworkA);
  assert.match(nativeNetworkA, /interface Ethernet1\/33\n shutdown/);
  assert.doesNotMatch(nativeNetworkA, /^interface Ethernet1\/(?:34|35|36)$/m);
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-vpc-peer-a-setup.cli").count(), 0);
  assert.equal(await downloadButton(nexusVpcNetworkA).count(), 0);
  await step(/Interfaces/);
  await nexusVpcSetup.getByRole("checkbox", { name: /Po100 và VRF VPCKA còn trống/ }).check();
  await step(/Review & Export/);
  assert.equal(await download("01-vpc-peer-a-setup.cli"), planned9336A);
  assert.equal(await downloadButton(nexusVpcNetworkA).count(), 0);
  await step(/Interfaces/);
  await nexusEvidence.fill(`${nexusCapture("lab-9336-a", "primary")}\n\n${nexusCapture("lab-9336-b", "secondary")}`);
  await nexusRead.click();
  await nexusReview.check();
  await step(/Review & Export/);
  assert.equal(await download(nexusVpcNetworkA), nativeNetworkA);
  assert.match(await download(nexusVpcNetworkB), /^interface Ethernet1\/31\n shutdown/m);

  await chooseVendor("hpe");
  await selectDevice(deviceModel, "JL828A");
  await hostname.fill("lab-irf");
  await topology.selectOption("comware-irf");
  await step(/Interfaces/);
  await page.getByLabel("VLAN dành riêng cho BFD MAD", { exact: true }).fill("3900");
  await page.getByLabel("IPv4/30 BFD MAD của member 1", { exact: true }).fill("192.0.2.5/30");
  await page.getByText("Member 2 dùng 192.0.2.6/30.", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: /Đã kiểm tra hai JL828A mới/ }).check();
  const irfRenumber = await Promise.all([page.waitForEvent("download"),
    page.getByRole("button", { name: "Tải CLI đổi member B thành 2", exact: true }).click()]);
  assert.equal(irfRenumber[0].suggestedFilename(), "01-irf-member-b-renumber.cli");
  await page.getByRole("checkbox", { name: /Đã đổi ID và reboot switch B/ }).check();
  await step(/Review & Export/);
  assert.match(await download("03-irf-member-b-links.cli"), /irf-port 2\/2\n port group interface Ten-GigabitEthernet 2\/0\/28/);
  assert.equal(await downloadButton("04-irf-bfd-mad.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByRole("checkbox", { name: /Cụm thấy member 1 và 2/ }).check();
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20 USERS\n30 VOICE");
  const irfPorts = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  await irfPorts.fill("GigabitEthernet2/0/20-24 access 20");
  await step(/Review & Export/);
  await reviewIssue(/Cổng GigabitEthernet2\/0\/24 chưa hỗ trợ/).press("Enter");
  await expectFocus("field-deployment.ports");
  await irfPorts.fill("GigabitEthernet2/0/1-12 access 20");
  await page.getByLabel("Nhóm LACP", { exact: true }).fill("10 GigabitEthernet1/0/23,GigabitEthernet2/0/23 trunk 20 20,30");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  assert.match(await download("04-irf-bfd-mad.cli"), /mad ip address 192\.0\.2\.6 30 member 2/);
  assert.equal(await downloadButton("06-irf-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByRole("checkbox", { name: /Đã cấu hình và nối đường MAD/ }).check();
  await step(/Review & Export/);
  const irfBundle = await downloadBundle("lab-irf-review.zip");
  assert.match(irfBundle["05-irf-baseline.cli"], /sysname lab-irf/);
  assert.match(irfBundle["06-irf-interfaces.cli"], /interface GigabitEthernet2\/0\/12\n port link-type access/);
  assert.match(irfBundle["06-irf-interfaces.cli"], /interface GigabitEthernet1\/0\/23\n port link-aggregation group 10/);
  assert.doesNotMatch(irfBundle["06-irf-interfaces.cli"], /3900|Ten-GigabitEthernet2\/0\/(?:27|28)/);
  const irfDraft = await saveDraft("lab-irf-draft.json");
  await stageDraft(irfDraft);
  await openDraft();
  assert.equal(await topology.inputValue(), "comware-irf");
  await step(/Interfaces/);
  assert.equal(await irfPorts.inputValue(), "GigabitEthernet2/0/1-12 access 20");
  assert.equal(await page.getByRole("checkbox", { name: /Đã cấu hình và nối đường MAD/ }).count(), 0);
  await page.setViewportSize({ width: 1320, height: 900 });

  await chooseVendor("arista");
  await selectDevice(deviceModel, "CCS-720XP-24Y6");
  assert.equal(await topology.locator("option[value=arista-mlag]").count(), 0);
  await selectDevice(deviceModel, "DCS-7010TX-48C");
  await hostname.fill("lab-mlag-a");
  await topology.selectOption("arista-mlag");
  await step(/Interfaces/);
  await page.getByLabel("Hostname peer B", { exact: true }).fill("lab-mlag-b");
  await page.getByLabel("MLAG Domain ID", { exact: true }).fill("ACCESS-01");
  await page.getByLabel("IPv4/30 peer-link của A", { exact: true }).fill("198.51.100.1/30");
  await page.getByLabel("IPv4 OOB của peer A", { exact: true }).fill("192.0.2.10");
  await page.getByLabel("IPv4 OOB của peer B", { exact: true }).fill("192.0.2.11");
  await page.getByRole("checkbox", { name: /Đã kiểm tra hai DCS-7010TX-48C mới/ }).check();
  await step(/Review & Export/);
  assert.match(await download("01-mlag-peer-a-setup.cli"), /interface Ethernet52[\s\S]*peer-address heartbeat 192\.0\.2\.11/);
  assert.match(await download("02-mlag-peer-b-setup.cli"), /hostname lab-mlag-b[\s\S]*ip address 198\.51\.100\.2\/30/);
  assert.equal(await downloadButton("05-mlag-peer-a-network.cli").count(), 0);
  await step(/Interfaces/);
  await enterSwitchRows([
    ...sampleSwitchVlans,
    { type: "Cổng", portsA: "15", portsB: "16", mode: "access", vlan: "20" },
    { type: "LACP", id: "11", portsA: "13-14", portsB: "13-14", mode: "trunk", vlan: "20", tagged: "30" },
  ]);
  await captureClipboard();
  const directMlagA = await copyCli("05-mlag-peer-a-network.cli");
  const directMlagB = await copyCli("06-mlag-peer-b-network.cli");
  assert.match(directMlagA, /interface Ethernet15\n/);
  assert.match(directMlagB, /interface Ethernet16\n/);
  assert.doesNotMatch(directMlagA, /interface Ethernet16\n/);
  assert.doesNotMatch(directMlagB, /interface Ethernet15\n/);
  const mlagLags = page.getByLabel("Nhóm LACP qua hai peer MLAG", { exact: true });
  const mlagLive = await enterSwitchRows([
    { type: "Cổng", portsA: "50-52", mode: "access", vlan: "20" },
  ]);
  const mlagRange = mlagLive.group(5, "Cổng").getByLabel("Cổng peer A", { exact: true });
  await mlagLive.editor.locator(".switch-feedback").filter({ hasText: /Ethernet51.*dành cho peer-link/ }).waitFor();
  assert.equal(await cliPreview("05-mlag-peer-a-network.cli").count(), 0);
  await mlagRange.fill("1-12");
  assert.match(await copyCli("05-mlag-peer-a-network.cli"), /interface Ethernet12\n/);
  await mlagLags.fill("10 active 23-24 23-24 trunk 20 20,30");
  const mlagCapture = (side, remote, oob, role, {
    alive = "True", portChannel = "100", vlan = "4094", members = ["Ethernet51", "Ethernet52"],
  } = {}) => [
    `lab-mlag-${side}#show mlag detail`, "MLAG Configuration:", "domain-id : ACCESS-01", `local-interface : Vlan${vlan}`,
    `peer-address : ${remote}`, `peer-link : Port-Channel${portChannel}`, "peer-config : consistent", `hb-peer-address : ${oob}`,
    "MLAG Status:", "state : Active", "negotiation status : Connected", "peer-link status : Up", "local-int status : Up",
    "system-id : 02:1c:73:c0:c6:12", "dual-primary detection : Configured", "dual-primary interface errdisabled : False",
    "MLAG Ports:", "Disabled : 0", "Configured : 0", "Inactive : 0", "Active-partial : 0", "Active-full : 0",
    "MLAG Detailed Status:", `State : ${role}`, "Hardware ready : True", `UDP heartbeat alive : ${alive}`,
    "Dual-primary action : errdisable-all", `lab-mlag-${side}#show port-channel ${portChannel} all-ports`,
    `Port Channel Port-Channel${portChannel}:`, "Active Ports:", "Port                Time became active       Protocol    Mode",
    "-----------------------------------------------------------------------",
    ...members.map((port) => `${port}           15:33:41                 LACP        Active`), `lab-mlag-${side}#`,
  ].join("\n");
  const mlagEvidence = page.getByLabel("Kết quả MLAG và Port-channel trên hai peer", { exact: true });
  const readMlag = page.getByRole("button", { name: "Đọc trạng thái Arista MLAG", exact: true });
  const mlagReview = page.getByRole("checkbox", { name: /Đã đối chiếu SKU, firmware, hai member LACP trên Po100/ });
  const mlagFirst = mlagCapture("a", "198.51.100.2", "192.0.2.11", "primary");
  await mlagEvidence.fill(`${mlagFirst}\n${mlagCapture("b", "198.51.100.1", "192.0.2.10", "secondary", { alive: "False" })}`);
  await readMlag.click();
  assert.equal(await mlagReview.count(), 0);
  await mlagEvidence.fill(`${mlagFirst}\n${mlagCapture("b", "198.51.100.1", "192.0.2.10", "secondary")}`);
  await readMlag.click();
  await expectFocus("field-deployment.reviewed");
  await mlagReview.check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const mlagBundle = await downloadBundle("lab-mlag-a-review.zip");
  assert.match(mlagBundle["05-mlag-peer-a-network.cli"], /interface Ethernet12\n shutdown\n switchport\n switchport mode access/);
  assert.match(mlagBundle["06-mlag-peer-b-network.cli"], /interface Port-Channel10\n shutdown[\s\S]*mlag 10/);
  for (const network of ["05-mlag-peer-a-network.cli", "06-mlag-peer-b-network.cli"]) {
    assert.match(mlagBundle[network], /interface Ethernet13\n shutdown\n switchport\n channel-group 11 mode active/);
    assert.match(mlagBundle[network], /interface Port-Channel11\n shutdown[\s\S]*mlag 11/);
  }
  assert.doesNotMatch(mlagBundle["05-mlag-peer-a-network.cli"], /interface Ethernet16\b/);
  assert.doesNotMatch(mlagBundle["06-mlag-peer-b-network.cli"], /interface Ethernet15\b/);
  assert.doesNotMatch(mlagBundle["06-mlag-peer-b-network.cli"], /interface Ethernet12\b|no shutdown|vlan 4094/);

  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Thiết bị/);
  await selectDevice(deviceModel, "DCS-7050SX3-48YC8C");
  await hostname.fill("lab-mlag-a");
  await topology.selectOption("arista-mlag");
  await step(/Interfaces/);
  const expandedMlag = page.getByRole("group", { name: "Dựng cặp Arista MLAG", exact: true });
  const mlagField = (label) => expandedMlag.getByLabel(label, { exact: true });
  for (const [label, value] of [
    ["Hostname peer B", "lab-mlag-b"], ["MLAG Domain ID", "ACCESS-01"], ["IPv4/30 peer-link của A", "198.51.100.1/30"],
    ["IPv4 OOB của peer A", "192.0.2.10"], ["IPv4 OOB của peer B", "192.0.2.11"],
    ["Port-channel của peer-link", "230"], ["VLAN điều khiển MLAG", "4010"],
  ]) await mlagField(label).fill(value);
  const mlagAFirst = mlagField("Peer A · Đường peer-link 1");
  const mlagASecond = mlagField("Peer A · Đường peer-link 2");
  assert.deepEqual(await mlagAFirst.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
    ["", ...Array.from({ length: 8 }, (_, index) => `Ethernet${index + 49}/1`)]);
  await mlagAFirst.selectOption("Ethernet51/1");
  await mlagASecond.selectOption("Ethernet51/1");
  assert.equal(await mlagASecond.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("01-mlag-peer-a-setup.cli").count(), 0);
  await mlagASecond.selectOption("Ethernet52/1");
  await mlagField("Peer B · Đường peer-link 1").selectOption("Ethernet53/1");
  await mlagField("Peer B · Đường peer-link 2").selectOption("Ethernet54/1");
  const expandedMlagA = await copyCli("01-mlag-peer-a-setup.cli");
  assert.match(expandedMlagA, /interface Ethernet51\/1\n[\s\S]*channel-group 230 mode active/);
  assert.match(expandedMlagA, /no spanning-tree vlan-id 4010/);
  assert.doesNotMatch(expandedMlagA, /Ethernet53\/1|Port-Channel100|Vlan4094/);
  assert.match(await copyCli("02-mlag-peer-b-setup.cli"), /interface Ethernet53\/1\n[\s\S]*interface Ethernet54\/1\n/);
  await page.getByLabel("VLAN chung của cặp MLAG", { exact: true }).fill("20 USERS\n4094 DATA");
  const customMlagPortsB = page.getByLabel("Cổng riêng Peer B", { exact: true });
  await customMlagPortsB.fill("Ethernet51/1 access 4094");
  assert.match(await copyCli("06-mlag-peer-b-network.cli"), /interface Ethernet51\/1\n shutdown[\s\S]*vlan 4094/);
  const customMlagPortsA = page.getByLabel("Cổng riêng Peer A", { exact: true });
  await customMlagPortsA.fill("Ethernet51/1 access 20");
  assert.equal(await cliPreview("05-mlag-peer-a-network.cli").count(), 0);
  await customMlagPortsA.fill("Ethernet53/1 access 20");
  assert.match(await copyCli("05-mlag-peer-a-network.cli"), /interface Ethernet53\/1\n/);
  const expandedMlagPrep = expandedMlag.getByRole("checkbox", { name: /Đã kiểm tra hai DCS-7050SX3-48YC8C mới/ });
  await expandedMlagPrep.check();
  const legacyMlagEvidence = `${mlagFirst}\n${mlagCapture("b", "198.51.100.1", "192.0.2.10", "secondary")}`;
  const customMlagEvidence = (secondPortA) => [
    mlagCapture("a", "198.51.100.2", "192.0.2.11", "primary", { portChannel: "230", vlan: "4010", members: ["Ethernet51/1", secondPortA] }),
    mlagCapture("b", "198.51.100.1", "192.0.2.10", "secondary", { portChannel: "230", vlan: "4010", members: ["Ethernet53/1", "Ethernet54/1"] }),
  ].join("\n");
  const customMlagReview = page.getByRole("checkbox", { name: /Đã đối chiếu SKU, firmware, hai member LACP trên Po230/ });
  await mlagEvidence.fill(legacyMlagEvidence);
  await readMlag.click();
  assert.equal(await customMlagReview.count(), 0);
  await mlagEvidence.fill(customMlagEvidence("Ethernet52/1"));
  await readMlag.click();
  await customMlagReview.check();
  await step(/Review & Export/);
  assert.match(await download("06-mlag-peer-b-network.cli"), /interface Ethernet51\/1\n shutdown/);
  await step(/Interfaces/);
  await mlagASecond.selectOption("Ethernet55/1");
  assert.equal(await customMlagReview.count(), 0);
  assert.match(await copyCli("01-mlag-peer-a-setup.cli"), /interface Ethernet55\/1\n/);
  await expandedMlagPrep.check();
  await mlagEvidence.fill(customMlagEvidence("Ethernet52/1"));
  await readMlag.click();
  await page.getByRole("group", { name: "Xác minh cặp Arista MLAG", exact: true })
    .getByText(/lab-mlag-a cần đúng hai member LACP/).waitFor();
  assert.equal(await customMlagReview.count(), 0);
  await mlagEvidence.fill(customMlagEvidence("Ethernet55/1"));
  await readMlag.click();
  await customMlagReview.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

  await chooseVendor("cisco");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "IOS");
  await selectDevice(deviceModel, "C1000FE-24T-4G-L");
  await firmware.selectOption("15.2(7)E14");
  assert.equal(await topology.locator("option[value=c1000-single-ip]").count(), 0);
  await selectDevice(deviceModel, "C1000-24T-4X-L");
  await firmware.selectOption("15.2(7)E13");
  assert.equal(await topology.locator("option[value=c1000-single-ip]").count(), 0);
  await firmware.selectOption("15.2(7)E14");
  await hostname.fill("lab-c1000");
  await topology.selectOption("c1000-single-ip");
  await step(/Interfaces/);
  const c1000Prep = page.getByRole("checkbox", { name: /Hai C1000-24T-4X-L mới cùng IOS/ });
  await page.getByText(/Cisco khuyến nghị half-ring cho hai switch/).waitFor();
  await c1000Prep.check();
  await step(/Review & Export/);
  assert.match(await download("02-c1000-switch-b.cli"), /switch 1 hstack-port 2 TenGigabitEthernet 1\/0\/1/);
  assert.equal(await downloadButton("04-c1000-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  await page.getByLabel("VLAN và SVI", { exact: true }).fill("20,USERS\n30,VOICE");
  const c1000Form = await enterSwitchRows([
    { type: "Cổng", portsA: "Te2/0/1", mode: "access", vlan: "20" },
  ], { paired: false });
  const c1000Range = c1000Form.group(1, "Cổng").getByLabel("Cổng hoặc dải cổng", { exact: true });
  await c1000Form.editor.locator(".switch-feedback").filter({ hasText: /Te2\/0\/1 chưa hỗ trợ/ }).waitFor();
  assert.equal(await cliPreview("04-c1000-interfaces.cli").count(), 0);
  await c1000Range.fill("2:1-12");
  assert.match(await copyCli("04-c1000-interfaces.cli"), /interface Gi2\/0\/12\n/);
  const c1000Ports = page.getByLabel("Cổng access hoặc trunk", { exact: true });
  assert.equal(await c1000Ports.inputValue(), "");
  const c1000Lag = page.getByLabel("Nhóm LACP", { exact: true });
  await c1000Lag.fill("1,active,1:23+2:23,access,20");
  await step(/Review & Export/);
  await reviewIssue(/mỗi nhóm LACP chỉ dùng cổng của một member/).press("Enter");
  await expectFocus("field-platform.lacp");
  await c1000Lag.fill("");
  await enterSwitchRows([
    { type: "LACP", id: "1", portsA: "1:21+2:21", mode: "access", vlan: "20" },
  ], { paired: false });
  const c1000LagRange = c1000Form.group(2, "LACP").getByLabel("Cổng hoặc dải cổng", { exact: true });
  await c1000Form.editor.locator(".switch-feedback").filter({ hasText: /mỗi nhóm LACP chỉ dùng cổng của một member/ }).waitFor();
  assert.equal(await cliPreview("04-c1000-interfaces.cli").count(), 0);
  await c1000LagRange.fill("2:21-22");
  assert.equal(await c1000Lag.inputValue(), "");
  const c1000Network = await copyCli("04-c1000-interfaces.cli");
  assert.match(c1000Network, /interface Gi2\/0\/21[\s\S]*channel-group 1 mode active/);
  await step(/Baseline/);
  const c1000Ssh = page.getByLabel("SSH và truy cập VTY", { exact: true });
  await c1000Ssh.selectOption("ready");
  await step(/Interfaces/);
  const c1000Capture = [
    "Switch#show switch detail", "Switch/Stack Mac Address : 0200.0000.0001", "H/W Current",
    "Switch# Role Mac Address Priority Version State", "----------------------------------------------------------------------------",
    "*1 Master 0200.0000.0001 1 0 Ready", "2 Member 0200.0000.0002 1 0 Ready",
    "Stack Port Status Neighbors", "Switch# Port 1 Port 2 Port 1 Port 2", "----------------------------------------------------------------------------",
    "1 Ok Down 2 None", "2 Down Ok None 1",
    "Switch#show switch hstack-ports", "Horizontal stack port status :",
    "Te Ports Stack Port Operational Status Next Reload Status Media Type", "--------- ------------ -------------------- ------------------- --------------",
    ...[1, 2].flatMap((member) => [1, 2, 3, 4].map((port) => `Te${member}/0/${port} ${port === 1
      ? `${member} Stack Port Stack Port Fiber` : "NA N/W Port N/W Port Fiber"}`)),
    "Switch#show version", "Switch Ports Model SW Version SW Image", "------ ----- ----- ---------- ----------",
    "* 1 32 C1000-24T-4X-L 15.2(7)E14 C1000-UNIVERSALK9-M", "2 32 C1000-24T-4X-L 15.2(7)E14 C1000-UNIVERSALK9-M", "Switch#",
  ].join("\n");
  const c1000Evidence = page.getByLabel("Kết quả xác minh Catalyst 1000", { exact: true });
  const readC1000 = page.getByRole("button", { name: "Đọc trạng thái Catalyst 1000", exact: true });
  const reviewC1000 = page.getByRole("checkbox", { name: /Đã đối chiếu serial theo member và các cổng dự kiến trên Master/ });
  await c1000Evidence.fill(c1000Capture.replace("2 Down Ok None 1", "2 Down Down None None"));
  await readC1000.click();
  assert.equal(await reviewC1000.count(), 0);
  await c1000Evidence.fill(c1000Capture);
  await readC1000.click();
  await expectFocus("field-deployment.reviewed");
  await reviewC1000.check();
  await step(/Baseline/);
  assert.equal(await c1000Ssh.inputValue(), "");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  const c1000Bundle = await downloadBundle("lab-c1000-review.zip");
  assert.equal(c1000Bundle["04-c1000-interfaces.cli"], c1000Network);
  assert.match(c1000Bundle["03-c1000-baseline.cli"], /hostname lab-c1000/);
  assert.match(c1000Bundle["04-c1000-interfaces.cli"], /interface Gi2\/0\/12[\s\S]*interface Gi2\/0\/21[\s\S]*channel-group 1 mode active/);
  assert.doesNotMatch(c1000Bundle["04-c1000-interfaces.cli"], /Te[12]\/0\/[12]\b|StackWise/);
  await step(/Thiết bị/);
  await firmware.selectOption("15.2(7)E13");
  assert.equal(await firmware.inputValue(), "15.2(7)E13");
  assert.equal(await topology.inputValue(), "c1000-single-ip");
  assert.equal(await topology.locator("option[value=c1000-single-ip]").isDisabled(), true);
  assert.equal(await deviceChangeDialog.count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("04-c1000-interfaces.cli").count(), 0);
  assert.equal(await downloadButton("02-interfaces.cli").count(), 0);
  const inactiveC1000Draft = readWorkspaceDraft((await saveDraft("lab-c1000-draft.json")).toString("utf8"));
  assert.equal(inactiveC1000Draft.project.deployment.vlans, "20,USERS\n30,VOICE");
  assert.equal(inactiveC1000Draft.values["switch-rows"][0].portsA, "2:1-12");
  assert.equal(inactiveC1000Draft.values["switch-rows"][1].portsA, "2:21-22");
  await step(/Thiết bị/);
  await firmware.selectOption("15.2(7)E14");
  assert.equal(await topology.inputValue(), "c1000-single-ip");
  assert.equal(await topology.locator("option[value=c1000-single-ip]").isDisabled(), false);
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-c1000-baseline.cli").count(), 0);
  assert.equal(await downloadButton("04-c1000-interfaces.cli").count(), 0);
  await step(/Interfaces/);
  assert.equal(await c1000Range.inputValue(), "2:1-12");
  assert.equal(await c1000LagRange.inputValue(), "2:21-22");
  assert.equal(await c1000Evidence.inputValue(), "");
  assert.equal(await reviewC1000.count(), 0);
  await c1000Evidence.fill(c1000Capture);
  await readC1000.click();
  await reviewC1000.check();
  await step(/Review & Export/);
  assert.deepEqual(await downloadBundle("lab-c1000-review.zip"), c1000Bundle);
  const c1000Draft = await saveDraft("lab-c1000-draft.json");
  await stageDraft(c1000Draft);
  await openDraft();
  await step(/Interfaces/);
  await page.getByText(/Cisco khuyến nghị half-ring cho hai switch/).waitFor();
  assert.equal(await c1000Range.inputValue(), "2:1-12");
  assert.equal(await reviewC1000.count(), 0);

  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await firmware.selectOption("15.2(7)E13");
  await firmware.selectOption("15.2(7)E14");
  await deviceModel.selectOption("C9200L-24P-4X");
  await deviceChangeDialog.getByText("Kiểu triển khai đang giữ trong phiên", { exact: true }).waitFor();
  await deviceChangeDialog.getByRole("button", { name: "Hủy", exact: true }).click();
  await topology.selectOption("c1000-single-ip");
  await step(/Interfaces/);
  assert.equal(await c1000Ports.inputValue(), "");
  assert.equal(await c1000Range.inputValue(), "2:1-12");
  assert.equal(await c1000LagRange.inputValue(), "2:21-22");
  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await selectDevice(deviceModel, "C9200L-24P-4X");
  await selectDevice(deviceModel, "C1000-24T-4X-L");
  await firmware.selectOption("15.2(7)E14");
  await topology.selectOption("c1000-single-ip");
  await step(/Interfaces/);
  assert.equal(await c1000Ports.inputValue(), "");
  assert.equal(await page.locator("[data-design-row]").count(), 0);

  await stageDraft(Buffer.from(JSON.stringify({
    format: "network-config-support-draft", version: 1, project: {
      device: { vendor: "fortinet", model: "FG-201G", version: "7.6.7", build: "3704", hostname: "lab-fgt-firmware" },
      profile: "standard", baseline: {}, aggregates: [], vlans: [],
      physical: [{ port: "port9", alias: "New uplink", cidr: "" }],
    },
  })));
  await openDraft();
  await step(/Interfaces/);
  await discoverySummary.click();
  await readDiscovery('config system interface\n edit "existing-lag"\n set type aggregate\n set member "port9" "port10"\n next\nend');
  await discovery.getByText(/existing-lag/).first().waitFor();
  await step(/Thiết bị/);
  await firmware.selectOption("7.6.8");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  const staleFortiDraft = await saveDraft("lab-fgt-firmware-draft.json");
  assert.doesNotMatch(staleFortiDraft.toString("utf8"), /existing-lag|sourceSerial|sourceHost/);
  await stageDraft(staleFortiDraft);
  await openDraft();
  await step(/Interfaces/);
  const firmwarePortReview = page.getByLabel("Đã đối chiếu cổng và phụ thuộc trên FortiGate đích");
  assert.equal(await firmwarePortReview.isDisabled(), true);
  await discoverySummary.click();
  const refreshedInterface = 'lab-console # show system interface\nconfig system interface\n edit "port9"\n set type physical\n next\nend\nlab-console #';
  await readDiscovery(refreshedInterface);
  await discovery.getByRole("alert").filter({ hasText: "get system status" }).waitFor();
  const currentStatus = [
    "lab-console # get system status", "Version: FortiGate-201G v7.6.8,build3744,260101 (GA.M)",
    "Serial-Number: FG201GTK00000001", "Hostname: lab-console", "Operation Mode: NAT", "Current virtual domain: root",
    "Virtual domain configuration: disable", "Current HA mode: standalone",
  ].join("\n");
  await readDiscovery(currentStatus + "\nlab-console # show system ntp\nconfig system ntp\n set server-mode disable\nend\nlab-console #");
  await discovery.getByRole("alert").filter({ hasText: "show system interface" }).waitFor();
  assert.equal(await firmwarePortReview.isDisabled(), true);
  await readDiscovery(currentStatus + "\n" + refreshedInterface);
  await firmwarePortReview.check();
  await step(/Review & Export/);
  assert.match(await download("02-interfaces.cli"), /edit "port9"[\s\S]*set alias "New uplink"/);

  const sanField = (key) => page.locator(`[id="field-platform.${key}"]`);
  const fosIdentity = (type, release = "9.2.2c1") =>
    `Fabric OS: v${release}\nswitchType: ${type}\nswitchMode: Native`;
  const fosProfile = identity.getByLabel("Profile khớp trong danh mục", { exact: true });

  await captureClipboard();
  for (const [model, label, type, release, lastPort] of [
    ["SN6700B", "HPE SN6700B · SN6700B", "181.5", "9.2.2c", 63],
    ["SAN128B-7", "IBM SAN128B-7 · SAN128B-7", "189.3", "9.2.2c1", 127],
    ["DS-6630B-V2", "Connectrix DS-6630B-V2 · DS-6630B-V2", "184.0", "9.2.2c1", 127],
  ]) {
    await step(/Thiết bị/);
    await openIdentity();
    await outputField.fill(fosIdentity(type, release));
    if (type === "184.0") {
      assert.equal(await fosProfile.locator("option").filter({ hasText: /^Connectrix DS-6630B · DS-6630B$/ }).count(), 0);
    }
    await fosProfile.selectOption({ label });
    await applyIdentity.click();
    await acceptDeviceChange();
    assert.equal(await deviceModel.inputValue(), model);
    assert.equal(await firmware.inputValue(), release);
    await hostname.fill("lab-oem-fc");
    await step(/Interfaces/);
    await sanField("sanPortsA").fill(`${lastPort - 1}-${lastPort}`);
    assert.match(await copyCli("san-a-02-fc-ports.cli"), new RegExp(`portcfgpersistentdisable ${lastPort}\\n`));
    await sanField("sanPortsA").fill(`${lastPort}-${lastPort + 1}`);
    assert.equal(await sanField("sanPortsA").getAttribute("aria-invalid"), "true");
    assert.equal(await cliPreview("san-a-02-fc-ports.cli").count(), 0);
  }

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Vendor", { exact: true }), "brocade");
  await selectDevice(deviceModel, "G610");
  await hostname.fill("lab-san-a");
  await openIdentity();
  assert.equal(await identity.getByLabel("Lệnh show chỉ đọc").textContent(), "version\nswitchshow");
  await outputField.fill(fosIdentity("170.0"));
  assert.deepEqual(await fosProfile.locator("option").allTextContents(), [
    "Chọn model theo nhãn switch", "Brocade G610 · G610", "Connectrix DS-6610B · DS-6610B", "IBM SAN24B-6 · SAN24B-6",
  ]);
  assert.equal(await applyIdentity.count(), 0);
  await fosProfile.selectOption({ label: "Brocade G610 · G610" });
  await identity.getByText("Khớp với thiết bị đang chọn.", { exact: true }).waitFor();
  assert.equal(await sanField("sanMode").inputValue(), "single");
  const sanFabricPicker = previewPanel.getByRole("group", { name: "Chọn fabric để xem CLI" });
  assert.equal(await sanFabricPicker.count(), 0);
  await sanField("sanMode").selectOption("dual");
  await step(/Baseline/);
  await sanFabricPicker.getByRole("button", { name: "Fabric B" }).press("Enter");
  assert.equal(await previewPanel.getByRole("button", { name: "Sao chép CLI", exact: true }).count(), 0);
  await sanField("sanHostnameB").fill("lab-san-b");
  await previewSection("san-b-01-baseline.cli").waitFor();
  assert.equal(await previewSection("san-a-01-baseline.cli").count(), 0);
  await sanFabricPicker.getByRole("button", { name: "Hai fabric" }).click();
  await sanField("sanMgmtA").fill("192.0.2.12/24");
  await sanField("sanGatewayA").fill("192.0.2.1");
  await sanField("sanMgmtB").fill("192.0.2.13/24");
  await step(/Interfaces/);
  for (const [fabric, type, label] of [
    ["A", "170.0", "Brocade G610 · G610"],
    ["B", "181.0", "Brocade G720 · G720"],
  ]) {
    const summary = page.getByText(`Đối chiếu model và firmware fabric ${fabric}`, { exact: true });
    await summary.click();
    const panel = summary.locator("xpath=..");
    const input = panel.getByLabel("Kết quả lệnh nhận diện", { exact: true });
    await pasteIdentity(input, fosIdentity(type));
    assert.equal(await panel.getByRole("button", { name: "Đọc kết quả CLI", exact: true }).count(), 0);
    assert.equal(await input.inputValue(), "");
    await panel.getByLabel("Profile khớp trong danh mục", { exact: true }).selectOption({ label });
    const feedback = fabric === "A" ? "Model và firmware fabric A khớp profile đang chọn." : /Fabric B khác profile G610/;
    await panel.getByText(feedback).waitFor();
    assert.equal(await panel.getByRole("button", { name: "Dùng thiết bị này", exact: true }).count(), 0);
  }
  await captureClipboard();
  const sanBaselineA = "san-a-01-baseline.cli";
  const sanPortsA = "san-a-02-fc-ports.cli";
  const sanZoningA = "san-a-03-zoning.cli";
  const sanActivateA = "san-a-04-activate.cli";
  const sanEnableA = "san-a-05-enable-ports.cli";
  await sanField("sanPortsA").fill("0-24");
  assert.equal(await sanField("sanPortsA").getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview(sanPortsA).count(), 0);
  assert.match(await copyCli(sanBaselineA), /switchname lab-san-a[\s\S]*-ethip 192\.0\.2\.12/);
  const sanPreviewPicker = previewPanel.getByLabel("Phần cấu hình", { exact: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await sanFabricPicker.getByRole("button", { name: "Fabric B" }).press("Enter");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  assert.equal(await cliPreview(sanBaselineA).count(), 0);
  assert.equal(await previewPanel.getByText(/Fabric A ·/).count(), 0);
  assert.equal(await previewSection("san-b-01-baseline.cli").getByRole("heading").textContent(),
    "Fabric B · lab-san-b · Baseline quản trị");
  await sanField("sanPortsB").fill("0-24");
  assert.equal(await previewSection("san-b-02-fc-ports.cli").count(), 0);
  assert.match(await copyCli("san-b-01-baseline.cli"), /switchname lab-san-b/);
  await sanField("sanPortsB").fill("0-2");
  await expectFocus("field-platform.sanPortsB");
  assert.match(await copyCli("san-b-02-fc-ports.cli"), /^portcfgpersistentdisable 2$/m);
  assert.equal(await sanPreviewPicker.getByRole("option", { name: /Fabric A/ }).count(), 0);
  await sanFabricPicker.getByRole("button", { name: "Hai fabric" }).click();
  await sanPreviewPicker.selectOption(sanBaselineA);
  assert.equal(await cliPreview("san-b-01-baseline.cli").count(), 0);
  await sanField("sanPortsA").fill("0-2+23");
  assert.equal(await sanPreviewPicker.inputValue(), "");
  assert.match(await copyCli(sanPortsA), /^portcfgpersistentdisable 23$/m);
  await sanField("sanPortsB").fill("0+23");
  const mirrorSanPorts = page.getByRole("checkbox", { name: "Dùng dải cổng của Fabric A", exact: true });
  await mirrorSanPorts.check();
  assert.equal(await sanField("sanPortsB").inputValue(), "0-2+23");
  assert.equal(await sanField("sanPortsB").isEditable(), false);
  const sanPortsB = "san-b-02-fc-ports.cli";
  assert.match(await copyCli(sanPortsB), /^portcfgpersistentdisable 2$/m);
  await sanField("sanPortsA").fill("1+23");
  await expectFocus("field-platform.sanPortsA");
  const mirroredSan = await copyCli(sanPortsB);
  assert.match(mirroredSan, /^portcfgpersistentdisable 1$/m);
  assert.doesNotMatch(mirroredSan, /^portcfgpersistentdisable [02]$/m);
  await sanField("sanPortsA").fill("0-24");
  assert.equal(await cliPreview(sanPortsB).count(), 0);
  await mirrorSanPorts.uncheck();
  assert.equal(await sanField("sanPortsB").inputValue(), "0+23");
  assert.equal(await sanField("sanPortsB").isEditable(), true);
  await sanField("sanPortsA").fill("0-2+23");
  const sanEndpointsA = "HBA,initiator,10:00:00:00:00:00:00:01\nARRAY,target,50:00:00:00:00:00:00:01";
  const sanEndpointsB = "HBA,initiator,10:00:00:00:00:00:00:02\nARRAY,target,50:00:00:00:00:00:00:02";
  const aliasSummary = page.getByText("Nhập alias và WWPN", { exact: true });
  const aliasEditor = aliasSummary.locator("xpath=..");
  await aliasSummary.click();
  assert.equal(await page.getByRole("button", { name: "Thêm alias vào thiết kế", exact: true }).count(), 0);
  const aliasRow = (number) => page.getByRole("group", { name: `Dòng alias ${number}`, exact: true });
  const hba = aliasRow(1);
  await hba.getByLabel("Tên alias", { exact: true }).fill("HBA");
  await hba.getByLabel("Vai trò", { exact: true }).selectOption("initiator");
  await hba.getByLabel("WWPN A", { exact: true }).fill("10:00:00:00:00:00:00:01");
  await hba.getByLabel("WWPN B", { exact: true }).fill("10:00:00:00:00:00:00:02");
  await page.getByRole("button", { name: "Thêm dòng alias", exact: true }).click();
  const storage = aliasRow(2);
  await storage.getByLabel("Tên alias", { exact: true }).fill("ARRAY");
  await storage.getByLabel("Vai trò", { exact: true }).selectOption("target");
  await storage.getByLabel("WWPN A", { exact: true }).fill("50:00:00:00:00:00:00:01");
  const storageWwpnB = storage.getByLabel("WWPN B", { exact: true });
  await storageWwpnB.fill("50:00:00:00:00:00:00:02");
  await sanField("sanZonesetA").fill("FABRIC_A");
  await sanField("sanZonesetB").fill("FABRIC_B");
  await page.getByText("Tạo zone từ alias", { exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Thêm zone", exact: true }).count(), 0);
  const zoneRow = (number) => page.getByRole("group", { name: `Dòng zone ${number}`, exact: true });
  const bothZones = zoneRow(1);
  assert.equal(await bothZones.getByLabel("Phạm vi zone", { exact: true }).inputValue(), "both");
  await bothZones.getByLabel("Initiator", { exact: true }).selectOption("hba");
  await bothZones.getByRole("checkbox", { name: "ARRAY", exact: true }).check();
  await bothZones.getByLabel("Tên zone", { exact: true }).fill("ZONE_AB");
  assert.match(await copyCli(sanPortsA), /^portcfgpersistentdisable 23$/m);
  const plannedSanZoning = await copyCli(sanZoningA);
  assert.match(plannedSanZoning, /10:00:00:00:00:00:00:01[\s\S]*zonecreate "ZONE_AB"[\s\S]*cfgcreate "FABRIC_A"/);
  assert.doesNotMatch(plannedSanZoning, /00:00:00:00:00:00:02|cfgenable|portcfgpersistentenable/);
  assert.match(await copyCli("san-b-01-baseline.cli"), /switchname lab-san-b[\s\S]*-ethip 192\.0\.2\.13/);
  const sanZoningB = await copyCli("san-b-03-zoning.cli");
  assert.match(sanZoningB, /10:00:00:00:00:00:00:02[\s\S]*zonecreate "ZONE_AB"[\s\S]*cfgcreate "FABRIC_B"/);
  assert.doesNotMatch(sanZoningB, /00:00:00:00:00:00:01|FABRIC_A/);
  await aliasEditor.getByText("Dán nhiều alias có sẵn", { exact: true }).click();
  const sanAliasTable = aliasEditor.getByLabel("Bảng alias và WWPN", { exact: true });
  await sanAliasTable.fill("Alias\tVai trò\tWWPN A\tWWPN B\nEXTRA\ttarget\t5000000000000003");
  assert.match(await copyCli(sanZoningA), /alicreate "EXTRA", "50:00:00:00:00:00:00:03"/);
  await sanAliasTable.fill("EXTRA\ttarget\tINVALID");
  assert.equal(await sanAliasTable.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview(sanZoningA).count(), 0);
  assert.equal(await cliPreview(sanActivateA).count(), 0);
  assert.equal(await copyCli("san-b-03-zoning.cli"), sanZoningB);
  assert.equal(await copyCli("san-b-04-activate.cli"), 'cfgenable "FABRIC_B"\n');
  await sanAliasTable.fill("");
  assert.equal(await copyCli(sanZoningA), plannedSanZoning);
  await storageWwpnB.fill("50:00:00:00:00:00:00:01");
  await aliasEditor.getByRole("status").filter({ hasText: /Dòng 2.*WWPN.*trùng giữa hai fabric/ }).waitFor();
  assert.equal(await cliPreview(sanZoningA).count(), 0);
  assert.equal(await cliPreview("san-b-03-zoning.cli").count(), 0);
  assert.equal(await cliPreview(sanPortsA).count(), 1);
  await step(/Baseline/);
  await step(/Interfaces/);
  assert.equal(await hba.getByLabel("Tên alias", { exact: true }).inputValue(), "HBA");
  assert.equal(await storageWwpnB.inputValue(), "50:00:00:00:00:00:00:01");
  assert.equal(await bothZones.getByLabel("Tên zone", { exact: true }).inputValue(), "ZONE_AB");
  await storageWwpnB.fill("50:00:00:00:00:00:00:02");
  assert.equal(await bothZones.getByRole("checkbox", { name: "ARRAY", exact: true }).isChecked(), true);
  assert.equal(await copyCli(sanZoningA), plannedSanZoning);
  assert.equal(await copyCli("san-b-03-zoning.cli"), sanZoningB);

  await page.getByRole("button", { name: "Thêm dòng zone", exact: true }).click();
  const secondSanZone = zoneRow(2);
  await secondSanZone.getByLabel("Phạm vi zone", { exact: true }).selectOption("B");
  await secondSanZone.getByLabel("Initiator", { exact: true }).selectOption("hba");
  await secondSanZone.getByRole("checkbox", { name: "ARRAY", exact: true }).check();
  await secondSanZone.getByLabel("Tên zone", { exact: true }).fill("ZONE B");
  assert.equal(await secondSanZone.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("san-b-03-zoning.cli").count(), 0);
  assert.equal(await copyCli(sanZoningA), plannedSanZoning);
  await secondSanZone.getByLabel("Tên zone", { exact: true }).fill("ZONE_B");
  assert.match(await copyCli("san-b-03-zoning.cli"), /zonecreate "ZONE_B"/);
  await secondSanZone.getByRole("button", { name: "Xóa dòng zone 2", exact: true }).click();
  assert.equal(await copyCli("san-b-03-zoning.cli"), sanZoningB);

  if (!await sanAliasTable.isVisible()) await aliasEditor.getByText("Dán nhiều alias có sẵn", { exact: true }).click();
  await sanAliasTable.fill("SECOND_HBA\tinitiator\t1000000000000003\t1000000000000004\nSECOND_ARRAY\ttarget\t5000000000000003\t5000000000000004");
  await page.getByRole("button", { name: "Thêm nhóm zone", exact: true }).click();
  const sanBatch = page.getByRole("group", { name: "Nhóm zone 2", exact: true });
  const sanBatchScope = sanBatch.getByLabel("Phạm vi zone", { exact: true });
  await expectFocus(await sanBatchScope.getAttribute("id"));
  const sanBatchLayout = sanBatch.getByLabel("Cách chia zone", { exact: true });
  assert.equal(await sanBatchLayout.inputValue(), "per-pair");
  assert.equal(await sanBatch.getByRole("button", { name: /Áp dụng/ }).count(), 0);
  await sanBatch.getByRole("checkbox", { name: "HBA", exact: true }).check();
  assert.equal(await cliPreview(sanZoningA).count(), 0);
  const firstTarget = sanBatch.getByRole("checkbox", { name: "ARRAY", exact: true });
  await firstTarget.focus();
  await firstTarget.press("Space");
  assert.equal(await firstTarget.evaluate((input) => document.activeElement === input), true);
  assert.match(await copyCli(sanZoningA), /zonecreate "Z_HBA_ARRAY", "HBA;ARRAY"/);
  await sanBatch.getByRole("checkbox", { name: "SECOND_HBA", exact: true }).check();
  await sanBatch.getByRole("checkbox", { name: "SECOND_ARRAY", exact: true }).check();
  await sanBatch.getByText("4 zone trên mỗi fabric từ 2 initiator và 2 target.", { exact: true }).waitFor();
  const batchCliA = await copyCli(sanZoningA);
  const batchCliB = await copyCli("san-b-03-zoning.cli");
  for (const [cli, wwpn] of [[batchCliA, "03"], [batchCliB, "04"]]) {
    assert.equal(cli.match(/^zonecreate /gm).length, 5);
    assert.ok(cli.includes(`alicreate "SECOND_ARRAY", "50:00:00:00:00:00:00:${wwpn}"`));
    assert.match(cli, /zonecreate "Z_SECOND_HBA_SECOND_ARRAY", "SECOND_HBA;SECOND_ARRAY"/);
  }
  await sanBatchLayout.selectOption("per-initiator");
  await sanBatch.getByText("2 zone trên mỗi fabric từ 2 initiator và 2 target.", { exact: true }).waitFor();
  assert.match(await copyCli(sanZoningA), /zonecreate "Z_HBA", "HBA;ARRAY;SECOND_ARRAY"/);
  await sanBatchScope.selectOption("A");
  await sanBatch.getByText("2 zone trên fabric A từ 2 initiator và 2 target.", { exact: true }).waitFor();
  assert.match(await copyCli(sanZoningA), /zonecreate "Z_SECOND_HBA", "SECOND_HBA;ARRAY;SECOND_ARRAY"/);
  assert.doesNotMatch(await copyCli("san-b-03-zoning.cli"), /^zonecreate "Z_SECOND_HBA"/m);
  await sanBatch.getByRole("button", { name: "Xóa nhóm zone 2", exact: true }).click();
  await sanAliasTable.fill("");
  assert.equal(await copyCli(sanZoningA), plannedSanZoning);
  assert.equal(await copyCli("san-b-03-zoning.cli"), sanZoningB);

  assert.equal(await sanField("sanIsolatedA").inputValue(), "");
  assert.equal(await copyCli(sanActivateA), 'cfgenable "FABRIC_A"\n');
  await sanField("sanZonesetA").fill("FABRIC_A_NEW");
  await expectFocus("field-platform.sanZonesetA");
  assert.equal(await copyCli(sanActivateA), 'cfgenable "FABRIC_A_NEW"\n');
  await sanField("sanZonesetA").fill("FABRIC_A");
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton(sanActivateA).count(), 0);
  await step(/Interfaces/);
  await sanField("sanIsolatedA").selectOption("yes");
  assert.equal(await copyCli(sanActivateA), 'cfgenable "FABRIC_A"\n');
  assert.equal(await previewSection(sanActivateA).getByRole("heading").textContent(),
    "Fabric A · lab-san-a · Kích hoạt zoning");
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await sanField("sanActiveA").selectOption("yes");
  assert.match(await copyCli(sanEnableA), /^portcfgpersistentenable 23$/m);
  assert.equal(await copyCli("san-b-04-activate.cli"), 'cfgenable "FABRIC_B"\n');
  assert.equal(await cliPreview("san-b-05-enable-ports.cli").count(), 0);
  const zoningTitle = page.getByText("Đối chiếu zoning active fabric A", { exact: true });
  await zoningTitle.click();
  const zoningPanel = zoningTitle.locator("xpath=..");
  const zoningOutput = zoningPanel.getByLabel("Kết quả zoning active", { exact: true });
  const sameFabricZoning = (target, access = "No Access") => [
    "lab-san-a:FID128:admin> switchshow", "switchName: lab-san-a", "switchMode: Native",
    "LS Attributes: [FID: 128, Base Switch: No, Default Switch: Yes, Address Mode 0]",
    "lab-san-a:FID128:admin> cfgactvshow", "Effective configuration:",
    "cfg: FABRIC_A", "zone: ZONE_AB 10:00:00:00:00:00:00:01", target,
    "lab-san-a:FID128:admin> defzone --show", "Default Zone Access Mode",
    `committed - ${access}`, "transaction - No Transaction", "lab-san-a:FID128:admin>",
  ].join("\n");
  await zoningOutput.fill(sameFabricZoning("50:00:00:00:00:00:00:02").replaceAll("lab-san-a", "lab-san-b"));
  await zoningPanel.getByRole("alert").filter({ hasText: /chưa khớp hostname lab-san-a/ }).waitFor();
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await zoningOutput.fill(sameFabricZoning("50:00:00:00:00:00:00:02", "All Access"));
  await zoningPanel.getByText(/Zone ZONE_AB có WWPN ngoài thiết kế/).waitFor();
  await zoningPanel.getByText(/Chính sách default zone.*chưa xác nhận/).waitFor();
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  assert.equal(await copyCli(sanActivateA), 'cfgenable "FABRIC_A"\n');
  assert.equal(await copyCli("san-b-03-zoning.cli"), sanZoningB);
  await zoningOutput.fill(sameFabricZoning("50:00:00:00:00:00:00:01"));
  await zoningPanel.getByText("Zoning active, WWPN và chính sách default zone khớp thiết kế.", { exact: true }).waitFor();
  assert.equal(await zoningOutput.inputValue(), "");
  assert.equal(await sanField("sanActiveA").isEnabled(), true);
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await sanField("sanActiveA").selectOption("yes");
  assert.match(await copyCli(sanEnableA), /^portcfgpersistentenable 23$/m);
  await step(/Thiết bị/);
  await hostname.fill("lab-san-new");
  await hostname.fill("lab-san-a");
  await step(/Interfaces/);
  await sanField("sanIsolatedA").selectOption("yes");
  await zoningTitle.click();
  assert.equal(await zoningPanel.getByText(/khớp thiết kế/).count(), 0);
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await zoningOutput.fill(sameFabricZoning("50:00:00:00:00:00:00:01"));
  await zoningPanel.getByText("Zoning active, WWPN và chính sách default zone khớp thiết kế.", { exact: true }).waitFor();
  await sanField("sanActiveA").selectOption("yes");
  await page.setViewportSize({ width: 390, height: 844 });
  const zoneNameField = bothZones.getByLabel("Tên zone", { exact: true });
  await zoneNameField.focus();
  await page.getByRole("link", { name: "Đến phần xem trước CLI" }).click();
  await page.getByRole("button", { name: "Trở về biểu mẫu" }).click();
  assert.equal(await zoneNameField.evaluate((field) => field === document.activeElement), true);
  assert.equal(await zoneNameField.inputValue(), "ZONE_AB");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await step(/Review & Export/);
  assert.equal(await download(sanZoningA), plannedSanZoning);
  assert.equal(await download(sanActivateA), 'cfgenable "FABRIC_A"\n');
  assert.equal(await downloadButton("san-b-04-activate.cli").count(), 0);
  const sanDraft = await saveDraft("lab-san-a-draft.json");
  assert.doesNotMatch(sanDraft.toString("utf8"), /"san(?:Isolated|Active)[AB]"|sanZoningObservations|cfgactvshow/);
  assert.equal(draftDesign(sanDraft).platform.sanEndpointsA, sanEndpointsA);
  assert.equal(draftDesign(sanDraft).platform.sanEndpointsB, sanEndpointsB);
  await stageDraft(sanDraft);
  await openDraft();
  assert.equal(await sanField("sanMode").inputValue(), "dual");
  await step(/Interfaces/);
  assert.equal(await sanField("sanPortsA").inputValue(), "0-2+23");
  assert.equal(await storageWwpnB.inputValue(), "50:00:00:00:00:00:00:02");
  assert.equal(await bothZones.getByLabel("Tên zone", { exact: true }).inputValue(), "ZONE_AB");
  assert.equal(await copyCli(sanZoningA), plannedSanZoning);
  assert.equal(await copyCli("san-b-03-zoning.cli"), sanZoningB);
  assert.equal(await copyCli(sanActivateA), 'cfgenable "FABRIC_A"\n');
  assert.equal(await cliPreview(sanEnableA).count(), 0);

  await page.setViewportSize({ width: 1320, height: 900 });
  await sanPreviewPicker.selectOption("san-b-03-zoning.cli");
  await step(/Thiết bị/);
  await sanField("sanMode").selectOption("single");
  assert.equal(await cliPreview("san-b-03-zoning.cli").count(), 0);
  assert.match(await copyCli(sanBaselineA), /switchname lab-san-a/);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "G720");
  assert.equal(await sanField("sanMode").inputValue(), "single");
  await step(/Interfaces/);
  const portPickerTitle = page.getByText("Chọn cổng FC từ danh mục", { exact: true });
  await sanField("sanPortsA").fill("47-49");
  await portPickerTitle.click();
  const sanPortPicker = portPickerTitle.locator("xpath=..");
  const newLane = sanPortPicker.getByRole("checkbox", { name: "Cổng FC 63", exact: true });
  await newLane.press("Space");
  assert.equal(await newLane.isChecked(), true);
  assert.equal(await sanField("sanPortsA").inputValue(), "47-49+63");
  const lanePreview = await copyCli(sanPortsA);
  assert.match(lanePreview, /^portcfgpersistentdisable 63$/m);
  assert.doesNotMatch(lanePreview, /^portcfgpersistentdisable (?:50|62|64)$/m);

  const licenseTitle = page.getByText("Đối chiếu giấy phép cổng", { exact: true });
  await licenseTitle.click();
  const licensePanel = licenseTitle.locator("xpath=..");
  const licenseOutput = licensePanel.getByLabel("Kết quả lệnh giấy phép FC", { exact: true });
  assert.equal(await licensePanel.getByLabel("Lệnh show chỉ đọc", { exact: true }).textContent(), "license --show -port");
  const licenseCapture = [
    "lab-san-a:admin> license --show -port",
    "64 ports are available in this switch", "Dynamic POD method is in use",
    "ports assigned to the base switch allowance:", "  47*, 48",
    "ports assigned to the Ports on Demand license:", "  50*",
    "ports that are not assigned:", "  49",
    "1 license reservations are still available for use by unassigned ports", "lab-san-a:admin>",
  ].join("\n");
  await licenseOutput.fill(licenseCapture.replace("50*", "64*"));
  await licensePanel.getByRole("alert").filter({ hasText: /cổng 64 ngoài danh mục G720/ }).waitFor();
  assert.equal(await licensePanel.locator(".san-license-list").count(), 0);
  await licenseOutput.fill(licenseCapture);
  assert.equal(await licenseOutput.inputValue(), "");
  assert.deepEqual(await licensePanel.locator(".san-license-list li").allTextContents(), [
    "Đã cấp phép cho cổng 47, 48", "Chưa được cấp phép 49", "Chưa thấy trạng thái trong kết quả 63",
  ]);
  await sanField("sanPortsA").fill("64");
  assert.equal(await cliPreview(sanPortsA).count(), 0);
  await sanField("sanPortsA").fill("50+63");
  assert.match(await copyCli(sanPortsA), /^portcfgpersistentdisable 50$/m);
  assert.deepEqual(await licensePanel.locator(".san-license-list li").allTextContents(), [
    "Đã cấp phép cho cổng 50", "Chưa thấy trạng thái trong kết quả 63",
  ]);
  const laneDraft = (await saveDraft("lab-san-a-draft.json")).toString("utf8");
  assert.doesNotMatch(laneDraft, /Dynamic POD|ports assigned|license reservations/);
  assert.equal(draftDesign(Buffer.from(laneDraft, "utf8")).platform.sanPortsA, "50+63");
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1320, height: 900 });
  await step(/Thiết bị/);
  const mdsIdentity = [
    "lab-mds# show version", "Cisco Nexus Operating System (NX-OS) Software",
    "Software", "system: version 9.4(5)", "Hardware", "cisco MDS 9124V Fibre Channel Chassis",
    "lab-mds# show inventory", 'NAME: "Chassis", DESCR: "MDS 9124V Chassis"',
    "PID: DS-C9124V-K9, VID: V00, SN: REDACTED", "lab-mds#",
  ].join("\n");
  await openIdentity();
  await identity.getByLabel("Lệnh nhận diện theo hệ điều hành").selectOption({ label: "Cisco MDS NX-OS" });
  assert.equal(await identity.getByLabel("Lệnh show chỉ đọc").textContent(), "show version\nshow inventory");
  await outputField.fill(mdsIdentity);
  await applyIdentity.click();
  await deviceChangeDialog.getByRole("button", { name: "Hủy", exact: true }).click();
  assert.equal(await deviceModel.inputValue(), "G720");
  assert.equal(await sanField("sanMode").inputValue(), "single");
  await applyIdentity.click();
  await acceptDeviceChange();
  assert.equal(await page.getByLabel("Hệ điều hành", { exact: true }).inputValue(), "MDS NX-OS");
  assert.equal(await deviceModel.inputValue(), "DS-C9124V-K9");
  assert.equal(await page.getByLabel("Firmware", { exact: true }).inputValue(), "9.4(5)");
  assert.equal(await sanField("sanMode").inputValue(), "single");
  await hostname.fill("lab-mds");
  await step(/Interfaces/);
  await sanField("sanVsanA").fill("100");
  await sanField("sanPortsA").fill("fc1/22-25");
  assert.equal(await sanField("sanPortsA").getAttribute("aria-invalid"), "true");
  await sanField("sanPortsA").fill("fc1/22-24");
  await page.getByText("Đối chiếu giấy phép cổng", { exact: true }).click();
  assert.equal(await licensePanel.getByLabel("Lệnh show chỉ đọc", { exact: true }).textContent(), "show port-license");
  await licenseOutput.fill([
    "lab-mds# show port-license",
    "Available port activation licenses are 2", "---", "Interface Cookie Port Activation License", "---",
    "fc1/22 16863232 acquired", "fc1/23 16867328 eligible", "fc1/24 16871424 ineligible", "lab-mds#",
  ].join("\n"));
  assert.deepEqual(await licensePanel.locator(".san-license-list li").allTextContents(), [
    "Đã cấp phép cho cổng fc1/22", "Chưa được cấp phép fc1/23", "Cổng không đủ điều kiện cấp phép fc1/24",
  ]);
  await sanField("sanEndpointsA").fill(sanEndpointsA);
  await sanField("sanZonesA").fill("ZONE_A,HBA,ARRAY");
  const plannedMdsPorts = await copyCli(sanPortsA);
  assert.match(plannedMdsPorts, /interface fc1\/24\n shutdown[\s\S]*vsan 100 interface fc1\/24/);
  assert.doesNotMatch(plannedMdsPorts, /fc1\/25|no shutdown|switchport mode access/);
  assert.match(await copyCli(sanZoningA), /no zone default-zone permit vsan 100[\s\S]*fcalias name HBA vsan 100[\s\S]*zone name ZONE_A vsan 100/);
  assert.equal(await copyCli(sanActivateA), "configure terminal\nzoneset activate name ZSET_lab_mds vsan 100\n");
  assert.equal(await cliPreview("san-b-01-baseline.cli").count(), 0);
  await sanField("sanIsolatedA").selectOption("yes");
  await zoningTitle.click();
  await zoningOutput.fill([
    "lab-mds# show zoneset active vsan 100", "zoneset name ZSET_lab_mds vsan 100", "zone name ZONE_A vsan 100",
    "pwwn 10:00:00:00:00:00:00:01", "pwwn 50:00:00:00:00:00:00:01",
    "lab-mds# show zone status vsan 100", "VSAN: 100 default-zone: deny distribute: active only Interop: default",
    "mode: basic merge-control: allow", "session: none", "Active Zoning Database :",
    "DB size: 64 bytes", "Name: ZSET_lab_mds Zonesets:1 Zones:1", "lab-mds#",
  ].join("\n"));
  await zoningPanel.getByText("Zoning active, WWPN và chính sách default zone khớp thiết kế.", { exact: true }).waitFor();
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  await sanField("sanVsanA").fill("101");
  await sanField("sanVsanA").fill("100");
  await sanField("sanIsolatedA").selectOption("yes");
  await zoningTitle.click();
  assert.equal(await zoningPanel.getByText(/khớp thiết kế/).count(), 0);
  assert.equal(await cliPreview(sanEnableA).count(), 0);

  const sanModeA = "san-a-02b-enhanced-mode.cli";
  const sanCommitA = "san-a-04b-zone-commit.cli";
  await sanField("sanPortsA").fill("fc1/22");
  assert.equal(await sanField("sanMdsZoningModeA").inputValue(), "basic");
  await sanField("sanMdsZoningModeA").selectOption("enhanced");
  assert.equal(await sanField("sanIsolatedA").inputValue(), "");
  const enhanceCli = "configure terminal\nzone mode enhanced vsan 100\n";
  const commitCli = "configure terminal\nzone commit vsan 100\n";
  assert.equal(await copyCli(sanModeA), enhanceCli);
  assert.equal(await copyCli(sanCommitA), commitCli);
  assert.doesNotMatch(await copyCli(sanActivateA), /zone commit|\ny\n/);
  await step(/Review & Export/);
  assert.equal(await downloadButton(sanModeA).count(), 0);
  assert.equal(await downloadButton(sanCommitA).count(), 0);
  await step(/Interfaces/);
  await sanField("sanIsolatedA").selectOption("yes");
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  await step(/Review & Export/);
  assert.equal(await download(sanModeA), enhanceCli);
  assert.equal(await download(sanCommitA), commitCli);
  assert.equal(await downloadButton(sanEnableA).count(), 0);
  await reviewIssue(/Dán kết quả zoning active sau commit/).click();
  await expectFocus("field-platform.sanZoningReadbackA");
  const mdsEnhancedStatus = [
    "lab-mds# show zoneset active vsan 100", "zoneset name ZSET_lab_mds vsan 100", "zone name ZONE_A vsan 100",
    "pwwn 10:00:00:00:00:00:00:01", "pwwn 50:00:00:00:00:00:00:01", "lab-mds# show zone status vsan 100",
    "VSAN: 100 default-zone: deny distribute: full Interop: default", "mode: enhanced merge-control: allow",
    "session: none", "hard-zoning: enabled broadcast: disabled", "Active Zoning Database :", "DB size: 64 bytes",
    "Name: ZSET_lab_mds Zonesets:1 Zones:1", "Pending (Session) DB size:", "Full DB Copy size: 0 bytes",
    "Active DB Copy size: 0 bytes", "Status: Commit completed at 15:19:49 UTC Jun 11 2015", "lab-mds#",
  ].join("\n");
  assert.equal(await zoningPanel.getByRole("button", { name: "Đọc zoning active", exact: true }).count(), 0);
  await zoningOutput.fill(mdsEnhancedStatus.replace("hard-zoning: enabled", "hard-zoning: disabled"));
  await zoningPanel.getByRole("alert").filter({ hasText: /hard-zoning: enabled/ }).waitFor();
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  await zoningOutput.fill(mdsEnhancedStatus);
  assert.equal(await sanField("sanActiveA").isEnabled(), true);
  await sanField("sanActiveA").selectOption("yes");
  assert.match(await copyCli(sanEnableA), /interface fc1\/22\n no shutdown/);
  await sanField("sanZonesetA").fill("NEW_ZONESET");
  await sanField("sanZonesetA").fill("");
  await sanField("sanIsolatedA").selectOption("yes");
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  assert.equal(await cliPreview(sanEnableA).count(), 0);

  await step(/Thiết bị/);
  await chooseVendor("dell");
  await selectDevice(deviceModel, "DS-7730B");
  await hostname.fill("lab-san-dd");
  await step(/Interfaces/);
  await sanField("sanPortsA").fill("126-128");
  assert.equal(await cliPreview(sanPortsA).count(), 0);
  await sanField("sanPortsA").fill("95-97+127");
  const denseFosCli = await copyCli(sanPortsA);
  assert.match(denseFosCli, /^portcfgpersistentdisable 127$/m);
  assert.match(denseFosCli, /^portcfgeport 127 -p 0$/m);
  assert.doesNotMatch(denseFosCli, /persistentenabl|128/);
  const densePicker = page.getByText("Chọn cổng FC từ danh mục", { exact: true });
  await densePicker.click();
  const finalLane = densePicker.locator("xpath=..").getByRole("checkbox", { name: "Cổng FC 127", exact: true });
  assert.equal(await finalLane.isChecked(), true);
  assert.match(await finalLane.locator("xpath=..").innerText(), /126\/127.*kênh 2/);
  const denseLicense = (assigned, unassigned, host = "lab-san-dd") => [
    `${host}:admin> license --show -port`, "128 ports are available in this switch",
    "ports assigned to the base switch allowance: 95", `ports assigned to the Ports on Demand license: ${assigned}`,
    `ports that are not assigned: ${unassigned}`, `${host}:admin>`,
  ].join("\n");
  const readDenseLicense = licensePanel.getByRole("button", { name: "Đọc giấy phép", exact: true });
  await licenseTitle.click();
  assert.equal(await readDenseLicense.count(), 0);
  await licenseOutput.fill(denseLicense("96, 127*", "97"));
  assert.deepEqual(await licensePanel.locator(".san-license-list li").allTextContents(), [
    "Đã cấp phép cho cổng 95, 96, 127", "Chưa được cấp phép 97",
  ]);
  await sanField("sanEndpointsA").fill(sanEndpointsA);
  await sanField("sanZonesA").fill("ZONE_A,HBA,ARRAY");
  await sanField("sanIsolatedA").selectOption("yes");
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  await step(/Review & Export/);
  assert.equal(await download(sanPortsA), denseFosCli);
  assert.equal(await downloadButton(sanEnableA).count(), 0);
  assert.equal(await downloadButton(sanActivateA).isEnabled(), true);
  await reviewIssue(/cổng 97 chưa được cấp license/).click();
  await expectFocus("field-platform.sanPortLicenseA");
  await licenseOutput.fill(denseLicense("96, 97, 127*", "None", "other-fabric"));
  await licensePanel.getByRole("alert").filter({ hasText: /console lab-san-dd/ }).waitFor();
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  await licenseOutput.fill(denseLicense("96, 127*", "None"));
  assert.equal(await sanField("sanActiveA").isDisabled(), true);
  await licenseOutput.fill(denseLicense("96, 97, 127*", "None"));
  assert.equal(await sanField("sanActiveA").isEnabled(), true);
  assert.equal(await sanField("sanActiveA").inputValue(), "");
  await sanField("sanActiveA").selectOption("yes");
  assert.match(await copyCli(sanEnableA), /^portcfgpersistentenable 127$/m);
  await licenseOutput.fill("Lệnh chưa trả về bảng trạng thái");
  await licensePanel.getByRole("alert").waitFor();
  assert.equal(await cliPreview(sanEnableA).count(), 0);
  assert.equal(await sanField("sanActiveA").inputValue(), "");

  await step(/Thiết bị/);
  await chooseVendor("cisco");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "MDS NX-OS");
  await selectDevice(deviceModel, "DS-C9396V-K9");
  await hostname.fill("lab-mds96");
  await step(/Interfaces/);
  await sanField("sanVsanA").fill("100");
  await sanField("sanPortsA").fill("fc1/94-97");
  assert.equal(await cliPreview(sanPortsA).count(), 0);
  await sanField("sanPortsA").fill("fc1/94-96");
  const denseMdsCli = await copyCli(sanPortsA);
  assert.match(denseMdsCli, /interface fc1\/96\n shutdown\n switchport mode F\n switchport trunk mode off/);
  assert.match(denseMdsCli, /vsan 100 interface fc1\/96/);
  assert.doesNotMatch(denseMdsCli, /fc1\/97|no shutdown/);
  await sanField("sanIsolatedA").selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download(sanPortsA), denseMdsCli);
  assert.equal(await downloadButton(sanEnableA).count(), 0);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "DS-C9132T-K9");
  await hostname.fill("lab-mds32");
  await step(/Interfaces/);
  await sanField("sanVsanA").fill("100");
  await sanField("sanPortsA").fill("fc1/16");
  assert.match(await copyCli(sanPortsA), /interface fc1\/16\n shutdown/);
  await densePicker.click();
  const mds32ExpandedPort = densePicker.locator("xpath=..").getByRole("checkbox", { name: "Cổng FC fc1/32", exact: true });
  assert.equal(await mds32ExpandedPort.count(), 0);
  await sanField("sanPortsA").fill("fc1/16-17+fc1/32");
  assert.equal(await cliPreview(sanPortsA).count(), 0);
  await sanField("sanMdsModuleA").selectOption("M9XT-FC1632");
  assert.equal(await mds32ExpandedPort.isChecked(), true);
  assert.match(await copyCli(sanPortsA), /interface fc1\/17\n shutdown[\s\S]*interface fc1\/32\n shutdown/);
  await sanField("sanPortsA").fill("fc1/32-33");
  assert.equal(await cliPreview(sanPortsA).count(), 0);
  await sanField("sanPortsA").fill("fc1/17+fc1/32");
  await sanField("sanEndpointsA").fill(sanEndpointsA);
  await sanField("sanZonesA").fill("ZONE_A,HBA,ARRAY");
  const mds32Cli = await copyCli(sanPortsA);
  await sanField("sanIsolatedA").selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await downloadButton(sanPortsA).count(), 0);
  assert.equal(await downloadButton(sanActivateA).count(), 0);
  await reviewIssue(/M9XT-FC1632.*trạng thái acquired/).click();
  await expectFocus("field-platform.sanPortLicenseA");
  const mds32License = (host, state) => [
    `${host}# show version`, "Cisco Nexus Operating System (NX-OS) Software", "Software", "system: version 9.4(5)",
    "Hardware", "cisco MDS 9132T Fibre Channel Chassis", `${host}# show inventory`, 'NAME: "Chassis", DESCR: "MDS 9132T Chassis"',
    "PID: DS-C9132T-K9, VID: V00, SN: REDACTED", `${host}# show port-license`, "Available port activation licenses are 8",
    "---", "Interface Cookie Port Activation License", "---",
    ...Array.from({ length: 32 }, (_, index) => `fc1/${index + 1} ${16777216 + index * 4096} ${index === 31 ? state : "acquired"}`),
    `${host}#`,
  ].join("\n");
  await licenseOutput.fill(mds32License("lab-mds32", "eligible"));
  assert.equal(await sanField("sanActiveA").count(), 0);
  await licenseOutput.fill(mds32License("lab-mds32", "acquired"));
  assert.equal(await sanField("sanActiveA").isEnabled(), true);
  await step(/Review & Export/);
  assert.equal(await download(sanPortsA), mds32Cli);
  assert.match(await download(sanActivateA), /zoneset activate name ZSET_lab_mds32 vsan 100/);
  await step(/Interfaces/);
  await licenseTitle.click();
  await licenseOutput.fill(mds32License("another-switch", "acquired"));
  await licensePanel.getByRole("alert").filter({ hasText: /console lab-mds32/ }).waitFor();
  assert.equal(await copyCli(sanPortsA), mds32Cli);
  await step(/Review & Export/);
  assert.equal(await downloadButton(sanPortsA).count(), 0);
  assert.equal(await downloadButton(sanEnableA).count(), 0);

  for (const [model, last, image] of [["9220i", 12, "m9220-s7ek9"], ["9250i", 40, "m9250-s5ek9"]]) {
    await step(/Thiết bị/);
    const pid = `DS-C${model.toUpperCase()}-K9`;
    const switchName = `lab-mds-${model}`;
    await selectDevice(deviceModel, pid);
    await page.getByLabel("Firmware", { exact: true }).selectOption("9.4(5a)");
    await hostname.fill(switchName);
    await step(/Interfaces/);
    await sanField("sanVsanA").fill("100");
    for (const invalid of [`fc1/${last + 1}`, "IPStorage1/1", "fcip1"]) {
      await sanField("sanPortsA").fill(invalid);
      assert.equal(await cliPreview(sanPortsA).count(), 0);
    }
    await sanField("sanPortsA").fill(`fc1/2+fc1/${last}`);
    await expectFocus("field-platform.sanPortsA");
    const physicalCli = await copyCli(sanPortsA);
    assert.ok(physicalCli.includes(`interface fc1/${last}\n shutdown\n switchport mode F`));
    assert.doesNotMatch(physicalCli, /IPStorage|fcip|ethernet|no shutdown/);
    await sanField("sanEndpointsA").fill(sanEndpointsA);
    await sanField("sanZonesA").fill("ZONE_A,HBA,ARRAY");
    assert.match(await copyCli(sanZoningA), /no zone default-zone permit vsan 100/);
    await sanField("sanIsolatedA").selectOption("yes");
    assert.equal(await sanField("sanActiveA").isDisabled(), true);

    await licenseTitle.click();
    assert.equal(await licensePanel.getByLabel("Lệnh show chỉ đọc", { exact: true }).textContent(), "show version\nshow inventory\nshow port-license");
    const evidence = (state, host = switchName, serial = "FOX2100A001") => [
      `${host}# show version`, "Cisco Nexus Operating System (NX-OS) Software", "Software",
      "system: version 9.4(5a) [build 9.4(5a)]", `system image file is: bootflash:///${image}-mz.9.4.5a.bin`,
      "Hardware", `cisco MDS ${model} Multiservice Fabric Switch Chassis`, `Device name: ${host}`,
      `${host}# show inventory`, `NAME: "Chassis", DESCR: "MDS ${model} Chassis"`,
      `PID: ${pid}, VID: V00, SN: ${serial}`,
      `${host}# show port-license`,
      ...(last === 12 ? ["Available FC port activation licenses are 0", "Available IPS port activation licenses are 0"]
        : ["Available port activation licenses are 0"]),
      "---", "Interface Cookie Port Activation License", "---",
      ...Array.from({ length: last }, (_, index) =>
        `fc1/${index + 1} ${16777216 + index * 4096} ${index === last - 1 ? state : "acquired"}`),
      ...(last === 12 ? ["fcip1 167772160 eligible", "IPStorage1/1 33554432 acquired"] : []),
      `${host}#`,
    ].join("\n");

    await licenseOutput.fill(evidence("eligible"));
    assert.equal(await readDenseLicense.count(), 0);
    assert.equal(await licenseOutput.inputValue(), "");
    await licensePanel.getByRole("status").filter({ hasText: `Chưa được cấp phép fc1/${last}` }).waitFor();
    assert.equal(await sanField("sanActiveA").isDisabled(), true);
    assert.equal(await cliPreview(sanEnableA).count(), 0);
    await licenseOutput.fill(evidence("acquired"));
    await sanField("sanActiveA").selectOption("yes");
    const enable = await copyCli(sanEnableA);
    assert.ok(enable.includes(`interface fc1/${last}\n no shutdown\n`));
    await step(/Review & Export/);
    assert.equal(await download(sanEnableA), enable);
    await step(/Interfaces/);
    await licenseTitle.click();
    await licenseOutput.fill(evidence("acquired").replace(`Device name: ${switchName}`, "Device name: wrong-chassis"));
    await licensePanel.getByRole("alert").filter({ hasText: /Device name.*hostname/ }).waitFor();
    assert.equal(await cliPreview(sanEnableA).count(), 0);
    await licenseOutput.fill(evidence("acquired").replace("9.4(5a)", "9.4(5)"));
    assert.equal(await cliPreview(sanEnableA).count(), 0);
    await licensePanel.getByRole("alert").waitFor();
    assert.equal(await sanField("sanActiveA").isDisabled(), true);
    await licenseOutput.fill(evidence("acquired", switchName, "FOX2100B002"));
    assert.equal(await sanField("sanIsolatedA").inputValue(), "");
    assert.equal(await sanField("sanActiveA").count(), 0);
    assert.equal(await copyCli(sanPortsA), physicalCli);

    if (last === 40) {
      const peer = `${switchName}-b`;
      const peerEnable = "san-b-05-enable-ports.cli";
      await step(/Thiết bị/);
      await sanField("sanMode").selectOption("dual");
      await step(/Baseline/);
      await sanField("sanHostnameB").fill(peer);
      await step(/Interfaces/);
      await sanField("sanVsanB").fill("200");
      await sanField("sanPortsB").fill("fc1/39-40");
      await sanField("sanEndpointsB").fill(sanEndpointsB);
      await sanField("sanZonesB").fill("ZONE_B,HBA,ARRAY");
      await sanField("sanIsolatedA").selectOption("yes");
      await sanField("sanIsolatedB").selectOption("yes");
      await sanField("sanActiveA").selectOption("yes");
      const peerTitle = sanField("sanPortLicenseB");
      const peerPanel = peerTitle.locator("xpath=..");
      const peerOutput = peerPanel.getByLabel("Kết quả lệnh giấy phép FC", { exact: true });
      await peerTitle.click();
      await peerOutput.fill(evidence("acquired", peer, "FOX2100B002"));
      await peerPanel.getByRole("alert").filter({ hasText: /cùng serial chassis/ }).waitFor();
      assert.equal(await peerPanel.getByText("Đã cấp phép cho cổng", { exact: true }).count(), 0);
      assert.equal(await cliPreview(sanEnableA).count(), 0);
      assert.equal(await cliPreview(peerEnable).count(), 0);
      assert.equal(await sanField("sanActiveA").isDisabled(), true);
      assert.equal(await sanField("sanActiveB").isDisabled(), true);
      assert.match(await copyCli(sanZoningA), /ZONE_A/);
      assert.match(await copyCli("san-b-03-zoning.cli"), /ZONE_B/);
      await peerOutput.fill(evidence("acquired", peer, "REDACTED"));
      assert.equal(await sanField("sanActiveB").isDisabled(), true);
      await peerOutput.fill(evidence("acquired", peer, "FOX2100C003"));
      assert.equal(await sanField("sanIsolatedB").inputValue(), "");
      assert.equal(await sanField("sanActiveA").inputValue(), "");
      await sanField("sanIsolatedB").selectOption("yes");
      await sanField("sanActiveB").selectOption("yes");
      assert.match(await copyCli(peerEnable), /interface fc1\/40\n no shutdown/);
    }
  }

  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "IOS");
  await selectDevice(deviceModel, "C1000-24T-4G-L");
  await hostname.fill("lab-ethernet-batch");
  await step(/Interfaces/);
  const switchRows = await enterSwitchRows([
    ...sampleSwitchVlans,
    { type: "Cổng", portsA: "1-10", mode: "access", vlan: "20" },
    { type: "LACP", id: "1", portsA: "23-24", mode: "trunk", vlan: "20", tagged: "30" },
  ], { paired: false });
  const initialSwitchCli = await copyCli("02-interfaces.cli");
  assert.match(initialSwitchCli, /interface Gi1\/0\/10\n/);
  assert.doesNotMatch(initialSwitchCli, /interface Gi1\/0\/11\n/);
  await step(/Baseline/);
  const ethernetDns = page.getByLabel("DNS IPv4", { exact: true });
  await ethernetDns.fill("192.0.2.999");
  assert.equal(await cliPreview("01-baseline.cli").count(), 0);
  assert.equal(await copyCli("02-interfaces.cli"), initialSwitchCli);
  await ethernetDns.fill("");
  await step(/Interfaces/);
  await switchRows.editor.getByText("Dán dữ liệu có sẵn", { exact: true }).click();
  const pastedEthernet = switchRows.editor.getByLabel("Bảng thiết kế Ethernet", { exact: true });
  const ethernetText = "Type\tID\tName\tPorts\tMode\tVLAN\nvlan\t20\tUSERS\nport\t\t\t15\taccess\t20";
  const previewScroll = previewPanel.locator(".preview-body");
  await previewScroll.evaluate((body) => { body.scrollTop = 0; });
  await pastedEthernet.fill(ethernetText);
  await expectFocus("field-liveSwitchTable");
  assert.equal(await previewPanel.getByLabel("Phần cấu hình", { exact: true }).inputValue(), "");
  assert.equal(await previewSection("02-interfaces.cli").getByRole("button", { name: "Sao chép CLI", exact: true })
    .evaluate((button) => {
      const body = button.closest(".preview-body");
      const picker = body.querySelector(".preview-file-picker");
      const copy = button.getBoundingClientRect();
      return copy.top >= picker.getBoundingClientRect().bottom && copy.bottom <= body.getBoundingClientRect().bottom;
    }), true);
  assert.equal(await previewSection("01-baseline.cli").count(), 1);
  assert.match(await copyCli("02-interfaces.cli"), /interface Gi1\/0\/15\n/);
  const ethernetPreviewPicker = previewPanel.getByLabel("Phần cấu hình", { exact: true });
  await ethernetPreviewPicker.selectOption("02-interfaces.cli");
  await pastedEthernet.fill(ethernetText.replace("\t15\t", "\t99\t"));
  assert.equal(await pastedEthernet.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.equal(await ethernetPreviewPicker.inputValue(), "02-interfaces.cli");
  assert.equal(await previewScroll.evaluate((body) => body.scrollTop), 0);
  await step(/Review & Export/);
  await reviewIssue(/Dòng 3.*Cổng .*chưa hỗ trợ/).click();
  await expectFocus("field-liveSwitchTable");
  await pastedEthernet.fill(ethernetText.replace("\t15\t", "\t16\t"));
  await expectFocus("field-liveSwitchTable");
  assert.equal(await ethernetPreviewPicker.inputValue(), "02-interfaces.cli");
  const newEthernet = await copyCli("02-interfaces.cli");
  assert.match(newEthernet, /interface Gi1\/0\/16\n/);
  assert.doesNotMatch(newEthernet, /interface Gi1\/0\/15\n/);
  await pastedEthernet.fill("");
  assert.equal(await copyCli("02-interfaces.cli"), initialSwitchCli);

  await pastedEthernet.fill(ethernetText.replace("\t15\t", "\t99\t"));
  assert.equal(await ethernetPreviewPicker.inputValue(), "02-interfaces.cli");
  await step(/Baseline/);
  await ethernetDns.fill("192.0.2.53");
  await expectFocus("field-platform.dns");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.match(await copyCli("01-baseline.cli"), /^ip name-server 192\.0\.2\.53$/m);
  await ethernetDns.fill("");
  await step(/Interfaces/);
  await pastedEthernet.fill("");
  assert.equal(await copyCli("02-interfaces.cli"), initialSwitchCli);
  await ethernetPreviewPicker.selectOption("");
  const switchPortRow = switchRows.group(3, "Cổng");
  const switchPort = switchPortRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await switchPort.fill("1-99");
  await switchRows.editor.getByRole("status").filter({ hasText: /Mục 3.*Cổng .*chưa hỗ trợ.*model/ }).waitFor();
  assert.equal(await switchPortRow.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.equal(await cliPreview("01-baseline.cli").count(), 1);
  await step(/Baseline/);
  await step(/Interfaces/);
  assert.equal(await switchPort.inputValue(), "1-99");
  await switchPort.fill("");
  await switchPortRow.getByText("Chọn cổng từ danh mục", { exact: true }).click();
  await switchPortRow.getByLabel("Cổng đầu", { exact: true }).selectOption("Gi1/0/1");
  assert.equal(await switchPort.inputValue(), "Gi1/0/1");
  await switchPortRow.getByLabel("Cổng cuối", { exact: true }).selectOption("Gi1/0/12");
  assert.equal(await switchPort.inputValue(), "Gi1/0/1-12");
  const switchCli = await copyCli("02-interfaces.cli");
  assert.match(switchCli, /interface Gi1\/0\/12\n/);
  assert.match(switchCli, /switchport access vlan 20/);
  assert.match(switchCli, /channel-group 1 mode active/);
  const ethernetDraft = draftDesign(await saveDraft("lab-ethernet-batch-draft.json")).platform;
  assert.equal(ethernetDraft.vlans, "20,USERS\n30,VOICE");
  assert.equal(ethernetDraft.ports, "Gi1/0/1-12,access,20");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  const switchReview = page.getByLabel("Xác nhận cổng Catalyst 1000", { exact: true });
  await switchReview.selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), switchCli);
  await step(/Interfaces/);
  await switchPort.fill("1-11");
  assert.equal(await switchReview.inputValue(), "");
  const editedSwitchCli = await copyCli("02-interfaces.cli");
  assert.match(editedSwitchCli, /interface Gi1\/0\/11\n/);
  assert.doesNotMatch(editedSwitchCli, /interface Gi1\/0\/12\n/);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);

  // A pasted VLAN can reference the live aggregate and a firmware change keeps editable input.
  await step(/Thiết bị/);
  await selectDevice(page.getByLabel("Vendor", { exact: true }), "fortinet");
  await selectDevice(deviceModel, "FG-201G");
  await firmware.selectOption("7.6.7");
  await hostname.fill("lab-live-retarget");
  await step(/Interfaces/);
  const liveForti = page.locator("#forti-network-batch");
  await liveForti.getByRole("button", { name: "Thêm LACP", exact: true }).click();
  const liveAggregate = liveForti.getByRole("group", { name: "Dòng 1 · LACP", exact: true });
  const aggregateName = liveAggregate.getByLabel("Tên aggregate", { exact: true });
  await aggregateName.fill("uplink");
  await liveAggregate.getByLabel("Member hoặc dải cổng", { exact: true }).fill("port10+port11");
  await liveForti.getByText("Dán dữ liệu có sẵn", { exact: true }).click();
  const pastedForti = liveForti.getByLabel("Bảng cổng, LACP và VLAN", { exact: true });
  const fortiText = "Type\tName\tParent\tVLAN\nvlan\tusers\tuplink\t20";
  await pastedForti.fill(fortiText);
  const importedForti = await copyCli("02-interfaces.cli");
  assert.match(importedForti, /edit "users"[\s\S]*set interface "uplink"/);
  assert.equal((importedForti.match(/^\s*edit "uplink"$/gm) ?? []).length, 1);
  await pastedForti.fill(fortiText.replace("\t20", "\t4095"));
  assert.equal(await pastedForti.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await pastedForti.fill(fortiText);
  assert.equal(await copyCli("02-interfaces.cli"), importedForti);
  await liveForti.getByRole("button", { name: "Thêm cổng", exact: true }).click();
  const badFortiRow = liveForti.getByRole("group", { name: "Dòng 2 · Cổng vật lý", exact: true });
  const pendingFortiPort = badFortiRow.getByLabel("Cổng hoặc dải cổng", { exact: true });
  await pendingFortiPort.fill("port99");
  await badFortiRow.getByLabel("Alias", { exact: true }).fill("Access");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  const unfinished = await saveDraft("lab-live-retarget-draft.json");
  assert.equal(JSON.parse(unfinished).version, 3);
  await stageDraft(unfinished);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await aggregateName.inputValue(), "uplink");
  assert.equal(await pendingFortiPort.inputValue(), "port99");
  assert.equal(await pastedForti.inputValue(), fortiText);
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await step(/Thiết bị/);
  await firmware.selectOption("7.6.8");
  await step(/Interfaces/);
  assert.equal(await aggregateName.inputValue(), "uplink");
  assert.equal(await pendingFortiPort.inputValue(), "port99");
  await pendingFortiPort.fill("port9");
  const retargetedCli = await copyCli("02-interfaces.cli");
  assert.match(retargetedCli, /edit "port9"[\s\S]*set alias "Access"/);
  assert.match(retargetedCli, /edit "users"[\s\S]*set interface "uplink"/);
  const retargetedDesign = draftDesign(await saveDraft("lab-live-retarget-draft.json"));
  assert.equal(retargetedDesign.aggregates.length, 1);
  assert.equal(retargetedDesign.vlans.length, 1);
  assert.deepEqual(retargetedDesign.physical, [{ port: "port9", alias: "Access", cidr: "" }]);

  await chooseVendor("paloalto");
  await selectDevice(deviceModel, "PA-1410");
  await firmware.selectOption("11.2.16-h2");
  await hostname.fill("lab-pan-forms");
  await step(/Interfaces/);
  const panEditor = page.locator("#field-livePanosRows").locator("xpath=..");
  await panEditor.getByRole("button", { name: "Thêm cổng Layer 3", exact: true }).press("Enter");
  const panEthernet = panEditor.getByRole("group", { name: "Dòng 1 · Ethernet Layer 3", exact: true });
  const panEthernetPort = panEthernet.getByLabel("Cổng Ethernet", { exact: true });
  assert.equal(await panEthernetPort.evaluate((field) => field === document.activeElement), true);
  await panEthernetPort.selectOption("ethernet1/3");
  await panEthernet.getByLabel("Chế độ IPv4", { exact: true }).selectOption("static");
  await panEthernet.getByLabel("IPv4/CIDR", { exact: true }).fill("192.0.2.1/24");
  await panEthernet.getByLabel("Zone Layer 3", { exact: true }).fill("trust");
  await panEditor.getByRole("button", { name: "Thêm AE", exact: true }).click();
  const panAe = panEditor.getByRole("group", { name: "Dòng 2 · Aggregate Ethernet (LACP)", exact: true });
  await panAe.getByLabel("Tên AE", { exact: true }).fill("ae1");
  for (const port of ["ethernet1/4", "ethernet1/5"]) {
    await panAe.getByRole("checkbox", { name: port, exact: true }).check();
  }
  await panEditor.getByRole("button", { name: "Thêm subinterface", exact: true }).click();
  const panVlan = panEditor.getByRole("group", { name: "Dòng 3 · Subinterface 802.1Q", exact: true });
  await panVlan.getByLabel("Interface cha", { exact: true }).selectOption("ae1");
  const panTag = panVlan.getByLabel("VLAN ID", { exact: true });
  await panTag.fill("120");
  await panVlan.getByLabel("IPv4/CIDR", { exact: true }).fill("198.51.100.1/24");
  await panVlan.getByLabel("Zone Layer 3", { exact: true }).fill("app");
  const panLiveCli = await copyCli("02-interfaces.cli");
  assert.match(panLiveCli, /ethernet1\/3 layer3 ip 192\.0\.2\.1\/24/);
  assert.match(panLiveCli, /aggregate-ethernet ae1 layer3 units ae1\.120 tag 120/);
  const panState = page.getByLabel("Xác nhận trạng thái PAN-OS", { exact: true });
  assert.equal(await panState.inputValue(), "");
  await panState.selectOption("reviewed");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), panLiveCli);
  await step(/Interfaces/);
  await panTag.fill("4095");
  assert.equal(await panVlan.getAttribute("aria-invalid"), "true");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await panTag.fill("120");
  assert.equal(await panState.inputValue(), "");
  const panDraft = await saveDraft("lab-pan-forms-draft.json");
  await stageDraft(panDraft);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await panTag.inputValue(), "120");
  assert.equal(await copyCli("02-interfaces.cli"), panLiveCli);
  await step(/Thiết bị/);
  await firmware.selectOption("12.1.10-h4");
  await step(/Interfaces/);
  assert.equal(await panEditor.count(), 0);
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);

  // New hardware FGCP releases retain the offline design while requiring fresh evidence.
  await stageDraft(Buffer.from(serializeDraft({
    device: { vendor: "fortinet", model: "FG-100F", version: "7.6.7", build: "3704", hostname: "lab-100f-a" },
    profile: "standard", baseline: {}, aggregates: [], vlans: [],
    physical: [{ port: "wan2", alias: "Rack uplink", cidr: "" }],
    deployment: { kind: "fortigate-ha", peerHostname: "lab-100f-b", groupName: "FGCP-LAB", groupId: "64",
      sessionPickup: true, heartbeat2: "port12", wanPort: "", lanPort: "" },
  })));
  await openDraft();
  await captureClipboard();
  for (const [version, build] of [["7.2.13", "1762"], ["7.4.12", "2902"], ["8.0.0", "0167"]]) {
    await step(/Thiết bị/);
    await selectDevice(firmware, version);
    assert.equal(await topology.inputValue(), "fortigate-ha");
    assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), build);
    await step(/Interfaces/);
    assert.equal(await page.getByLabel("Cổng heartbeat 2", { exact: true }).inputValue(), "port12");
    assert.equal(await page.getByText("Primary lab-100f-b", { exact: true }).count(), 0);
    const rackNodeA = previewSection("01-ha-node-a.md");
    await rackNodeA.getByRole("button", { name: "Sao chép bước 2", exact: true }).click();
    assert.match(await page.evaluate(() => window.lastCopiedText), /set hbdev "ha1" 150 "port12" 100/);
    const plannedRackCli = await copyCli("02-interfaces.cli");
    assert.match(plannedRackCli, /edit "wan2"[\s\S]*set alias "Rack uplink"/);
    await fgcpInput.fill(newHaTranscript);
    await fgcpRead.click();
    assert.equal(await fgcpInput.getAttribute("aria-invalid"), "true");
    await fgcpInput.fill(newHaTranscript.replace("v7.6.7,build3704", `v${version},build${build}`));
    await fgcpRead.click();
    await page.getByText("Primary lab-100f-b", { exact: true }).waitFor();
    await page.getByRole("checkbox", { name: "Đã đối chiếu cổng và phụ thuộc trên FortiGate đích", exact: true }).check();
    await step(/Review & Export/);
    assert.equal(await download("02-interfaces.cli"), plannedRackCli);
    assert.match(await download("03-ha-cluster-baseline.cli"), /set admintimeout/);
  }

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FG-201G");
  await selectDevice(firmware, "7.2.13");
  assert.equal(await page.getByLabel("Build", { exact: true }).inputValue(), "6687");
  await hostname.fill("lab-201g-a");
  await topology.selectOption("fortigate-ha");
  await step(/Interfaces/);
  await nodeB.fill("lab-201g-b");
  await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
  await page.getByLabel("Group ID", { exact: true }).fill("64");
  await page.getByText("Branch point: 1762", { exact: true }).waitFor();
  const branchCommands = previewSection("01-ha-node-a.md");
  await branchCommands.getByRole("button", { name: "Sao chép bước 2", exact: true }).click();
  assert.match(await page.evaluate(() => window.lastCopiedText), /set hbdev "ha" 150 "port16" 100/);
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-ha-node-a.md").count(), 0);
  await step(/Interfaces/);
  const specialFgcp = newHaTranscript.replaceAll("lab-100f", "lab-201g").replaceAll("FortiGate-100F", "FortiGate-201G")
    .replace("v7.6.7,build3704", "v7.2.13,build6687")
    .replaceAll("ha1: physical/1000full", "ha: physical/1000full")
    .replaceAll("port12: physical/1000full", "port16: physical/2500full");
  await fgcpInput.fill(specialFgcp);
  await fgcpRead.click();
  await page.getByText(/Dán đầy đủ get system status có Branch point: 1762/).first().waitFor();
  await fgcpInput.fill(specialFgcp.replace("Operation Mode: NAT", "Branch point: 1762\nOperation Mode: NAT"));
  await fgcpRead.click();
  await page.getByText("Primary lab-201g-b", { exact: true }).waitFor();
  await step(/Review & Export/);
  assert.match(await download("03-ha-cluster-baseline.cli"), /config log disk setting/);

  for (const [model, version, build, speed, first = "ha", second = "port16", alternative = "port15", secondSpeed = 1000] of [
    ["FG-120G", "7.2.13", "1762", 1000], ["FG-121G", "8.0.0", "0167", 1000],
    ["FG-600F", "7.4.12", "2902", 1000], ["FG-901G", "7.6.8", "3744", 2500],
    ["FG-81F", "7.4.12", "2902", 1000, "internal5", "internal6", "internal4"],
    ["FG-1001F", "7.6.7", "3704", 2500, "ha", "port8", "port7", 10000],
  ]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await selectDevice(firmware, version);
    assert.equal(await topology.locator('option[value="fgcp-fortilink-mclag"]').count(), version === "7.6.8" ? 1 : 0);
    await hostname.fill("lab-fg-mid-a");
    await topology.selectOption("fortigate-ha");
    await step(/Interfaces/);
    await nodeB.fill("lab-fg-mid-b");
    await page.getByLabel("Tên nhóm HA", { exact: true }).fill("FGCP-LAB");
    await groupId.fill("64");
    const desktopHeartbeat = first.startsWith("internal");
    const fewCopperPorts = second === "port8";
    assert.equal(await rackHeartbeat1.inputValue(), first);
    assert.equal(await rackHeartbeat2.inputValue(), second);
    assert.equal(await wanMonitor.locator(`option[value="${first}"],option[value="${second}"]`).count(), 0);
    if (desktopHeartbeat || fewCopperPorts) {
      const copperPorts = desktopHeartbeat
        ? Array.from({ length: 6 }, (_, index) => `internal${index + 1}`)
        : ["ha", ...Array.from({ length: 8 }, (_, index) => `port${index + 1}`)];
      assert.deepEqual(await rackHeartbeat2.locator("option").evaluateAll((options) => options.map(({ value }) => value).sort()), copperPorts);
    } else {
      assert.equal(await rackHeartbeat2.locator('option[value="port17"],option[value="x1"],option[value="mgmt"]').count(), 0);
    }
    if (fewCopperPorts) {
      assert.match(await rackHeartbeat1.locator('option[value="ha"]').textContent(), /1000\/2500 Mbps/);
      assert.match(await rackHeartbeat2.locator('option[value="port8"]').textContent(), /1000\/2500\/5000\/10000 Mbps/);
    }
    const copyHeartbeatB = previewSection("02-ha-node-b.md").getByRole("button", { name: "Sao chép bước 2", exact: true });
    await copyHeartbeatB.click();
    const heartbeatLine = `set hbdev "${first}" 150 "${second}" 100`;
    assert.ok((await page.evaluate(() => window.lastCopiedText)).includes(heartbeatLine));
    await rackHeartbeat2.selectOption(alternative);
    await copyHeartbeatB.click();
    assert.ok((await page.evaluate(() => window.lastCopiedText)).includes(`set hbdev "${first}" 150 "${alternative}" 100`));
    await rackHeartbeat2.selectOption(second);
    const reviewed = page.getByRole("checkbox", { name: new RegExp(`Hai máy mới cùng ${model}`) });
    await reviewed.check();
    assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);
    const release = `v${version},build${build}`;
    const product = `FortiGate-${model.slice(3)}`;
    const prepareNode = (serial, attached) => branchPrep(serial, attached, desktopHeartbeat
      ? { product, release, heartbeat: [first, second] }
      : { product, release, lan: "lan", retained: ["port1"], heartbeat: [second] });
    await nodePrepA.fill(prepareNode(fgcpSerialA, true));
    await page.getByRole("button", { name: "Đọc cấu hình node A", exact: true }).click();
    const expectedCleanup = desktopHeartbeat ? `${first}, ${second} khỏi internal` : `${second} khỏi lan`;
    await page.getByText(`Tháo ${expectedCleanup}.`).waitFor();
    assert.equal(await page.getByRole("button", { name: "Tải hướng dẫn node A", exact: true }).count(), 0);
    await nodePrepB.fill(prepareNode(fgcpSerialB, false));
    await readNodePrepB.click();
    await reviewed.check();
    await step(/Review & Export/);
    const setupA = await download("01-ha-node-a.md");
    assert.ok(setupA.includes(`delete "${second}"`) && setupA.includes(heartbeatLine));
    if (desktopHeartbeat) assert.ok(setupA.includes(`delete "${first}"`));
    assert.doesNotMatch(setupA, /delete "(?:port1|internal1)"|config system dhcp server/);
    assert.doesNotMatch(await download("02-ha-node-b.md"), /\bdelete /);
    assert.equal(await downloadButton("03-ha-cluster-baseline.cli").count(), 0);
    await step(/Interfaces/);
    const secondStatus = `${second}: physical/${secondSpeed}full`;
    const joined = fgcpStatus("b").replaceAll("lab-fgcp", "lab-fg-mid").replaceAll("FortiGate-1801F", product)
      .replace("v7.6.8,build3744", release).replaceAll("ha1: physical/10000full", `${first}: physical/${speed}full`)
      .replaceAll("ha2: physical/10000full", secondStatus);
    await fgcpInput.fill(joined.replaceAll(secondStatus, `${second}: physical/100full`));
    await fgcpRead.click();
    assert.equal(await fgcpInput.getAttribute("aria-invalid"), "true");
    await fgcpInput.fill(joined);
    await fgcpRead.click();
    await page.getByText("Primary lab-fg-mid-b", { exact: true }).waitFor();
    await step(/Review & Export/);
    const clusterCli = await download("03-ha-cluster-baseline.cli");
    assert.match(clusterCli, /set admintimeout/);
    if (fewCopperPorts) assert.match(clusterCli, /config log disk setting/);
  }

  await step(/Thiết bị/);
  await chooseVendor("cisco");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "MDS NX-OS");
  for (const [model, last] of [["DS-C9148S-K9", 48], ["DS-C9396S-K9", 96]]) {
    await step(/Thiết bị/);
    await selectDevice(deviceModel, model);
    await selectDevice(firmware, "9.4(5a)");
    await hostname.fill(`lab-fc-${last}`);
    await step(/Interfaces/);
    await sanField("sanVsanA").fill("100");
    await sanField("sanPortsA").fill(`fc1/${last - 1}-${last + 1}`);
    assert.equal(await cliPreview(sanPortsA).count(), 0);
    await sanField("sanPortsA").fill(`fc1/${last - 1}-${last}`);
    const portCli = await copyCli(sanPortsA);
    assert.ok(portCli.includes(`interface fc1/${last}\n shutdown\n switchport mode F\n`));
    assert.ok(portCli.includes(`vsan 100 interface fc1/${last}\n`));
    await sanField("sanEndpointsA").fill(sanEndpointsA);
    await sanField("sanZonesA").fill("ZONE_A,HBA,ARRAY");
    assert.match(await copyCli(sanZoningA), /zone name ZONE_A vsan 100/);
    await step(/Review & Export/);
    assert.equal(await downloadButton(sanActivateA).count(), 0);
    await step(/Interfaces/);
    await sanField("sanIsolatedA").selectOption("yes");
    await step(/Review & Export/);
    assert.equal(await download(sanPortsA), portCli);
    assert.equal(await downloadButton(sanEnableA).count(), 0);
  }

  await chooseVendor("cisco");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "Cisco ASA");
  await selectDevice(deviceModel, "FPR-1150");
  assert.equal(await firmware.inputValue(), "9.24(10)");
  await hostname.fill("lab-asa");
  assert.match(await copyCli("01-baseline.cli"), /hostname lab-asa\nconsole timeout 5\nssh timeout 5/);
  await step(/Baseline/);
  await page.getByLabel("NTP 1 (IPv4)", { exact: true }).fill("192.0.2.123");
  assert.match(await copyCli("01-baseline.cli"), /ntp server 192\.0\.2\.123 prefer/);
  await step(/Interfaces/);
  const routedRaw = page.getByText("Nhập cấu hình mạng theo dòng", { exact: true }).locator("..");
  async function openRoutedRaw() {
    if (!await routedRaw.evaluate((details) => details.open)) await routedRaw.locator("summary").click();
  }
  const routedPlanner = page.locator("#field-liveRoutedRows").locator("..");
  const firstRoutedRow = page.locator('[id="field-liveRoutedRows.1"]');
  const routedField = (label) => firstRoutedRow.getByLabel(label, { exact: true });
  assert.equal(await routedRaw.evaluate((details) => details.open), false);
  await openRoutedRaw();
  const asaRouted = routedRaw.getByLabel("Cổng Layer 3", { exact: true });
  await asaRouted.fill("1 dmz 50 192.0.2.1/24");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await asaRouted.fill("3 dmz 50 192.0.2.1/24");
  await routedPlanner.getByRole("button", { name: "Thêm nhóm LACP", exact: true }).click();
  await routedField("ID nhóm LACP").fill("10");
  await firstRoutedRow.getByText("Chọn lại theo dải cổng", { exact: true }).click();
  await routedField("Cổng đầu dải").selectOption("Ethernet1/4");
  await routedField("Cổng cuối dải").selectOption("Ethernet1/5");
  assert.equal(await firstRoutedRow.getByRole("checkbox", { name: "Ethernet1/4", exact: true }).isChecked(), true);
  assert.equal(await firstRoutedRow.getByRole("checkbox", { name: "Ethernet1/5", exact: true }).isChecked(), true);
  await routedRaw.getByLabel("VLAN subinterface 802.1Q", { exact: true }).fill("Port-channel10 20 storage 50 198.51.100.1/24");
  const asaStage = await copyCli("02-interfaces.cli");
  assert.match(asaStage, /interface Ethernet1\/3\n shutdown[\s\S]*interface Ethernet1\/4\n shutdown\n channel-group 10 mode active[\s\S]*interface Port-channel10\.20\n shutdown\n vlan 20/);
  assert.doesNotMatch(asaStage, /no shutdown/);
  const asaReview = page.getByLabel("Xác nhận cổng và thiết bị mới", { exact: true });
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await asaReview.selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), asaStage);
  await step(/Interfaces/);
  await asaRouted.fill("6 dmz 50 192.0.2.1/24");
  assert.equal(await asaReview.inputValue(), "");
  assert.match(await copyCli("02-interfaces.cli"), /interface Ethernet1\/6\n shutdown/);

  await step(/Thiết bị/);
  await topology.selectOption("asa-ha");
  assert.match(await copyCli("03-asa-ha-baseline.cli"), /hostname lab-asa[\s\S]*ntp server 192\.0\.2\.123 prefer/);
  await step(/Interfaces/);
  const asaHaControl = page.getByLabel("IPv4/CIDR Active · Failover", { exact: true });
  const asaHaState = page.getByLabel("IPv4/CIDR Active · State link", { exact: true });
  const asaHaControlStandby = page.getByLabel("IPv4 Standby · Failover", { exact: true });
  const asaHaStateStandby = page.getByLabel("IPv4 Standby · State link", { exact: true });
  const asaHaFirstStep = (node) => previewSection(`0${node === 'a' ? 1 : 2}-asa-ha-node-${node}.md`);
  await asaHaControl.fill("203.0.113.1/30");
  assert.equal(await asaHaControlStandby.getAttribute("placeholder"), "203.0.113.2");
  assert.equal(await asaHaControlStandby.inputValue(), "");
  assert.equal(await asaHaFirstStep('a').count(), 0);
  await asaHaState.fill("203.0.113.5/30");
  assert.equal(await asaHaStateStandby.getAttribute("placeholder"), "203.0.113.6");
  assert.equal(await asaHaStateStandby.inputValue(), "");
  assert.equal(await asaHaState.evaluate((input) => document.activeElement === input), true);
  for (const [node, role] of [['a', 'primary'], ['b', 'secondary']]) {
    const section = asaHaFirstStep(node);
    const configured = await section.locator('[data-cli-step="1"] pre').textContent();
    assert.ok(configured.includes(`failover lan unit ${role}\n`));
    assert.match(configured, /failover interface ip FO_CONTROL 203\.0\.113\.1 255\.255\.255\.252 standby 203\.0\.113\.2/);
    assert.match(configured, /failover interface ip FO_STATE 203\.0\.113\.5 255\.255\.255\.252 standby 203\.0\.113\.6/);
    await section.getByRole("button", { name: "Sao chép bước 1", exact: true }).click();
    assert.equal(await page.evaluate(() => window.lastCopiedText), configured);
  }
  await asaHaState.fill("203.0.113.2/30");
  assert.equal(await asaHaControlStandby.getAttribute("placeholder"), "203.0.113.2");
  assert.equal(await asaHaStateStandby.getAttribute("placeholder"), "203.0.113.1");
  assert.equal(await asaHaFirstStep('b').count(), 0);
  await asaHaState.fill("203.0.113.9/30");
  assert.match(await asaHaFirstStep('b').locator('[data-cli-step="1"] pre').textContent(), /standby 203\.0\.113\.10/);
  await asaRouted.fill("6 dmz 50 192.0.2.1/24 192.0.2.2");
  await routedRaw.getByLabel("Nhóm LACP", { exact: true }).fill("10 Ethernet1/4-5");
  await page.getByLabel("VLAN subinterface 802.1Q", { exact: true }).fill("Port-channel10 20 storage 50 198.51.100.1/24 198.51.100.2");
  assert.match(await copyCli("02-interfaces.cli"), /ip address 198\.51\.100\.1 255\.255\.255\.0 standby 198\.51\.100\.2/);
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-asa-ha-baseline.cli").count(), 0);
  const asaHaBaseline = await copyCli("03-asa-ha-baseline.cli");
  assert.match(asaHaBaseline, /hostname lab-asa/);

  function asaJoined(role, state, serial, peerRole, peerState, peerSerial) {
    const console = `lab-asa/${role.toLowerCase()}/${state === 'Active' ? 'act' : 'stby'}#`;
    return [
      `${console} show version`, "Cisco Adaptive Security Appliance Software Version 9.24(10)",
      "SSP Operating System Version 2.18(10)", "Device Manager Version 7.24(10)", "Hardware: FPR-1150, 14000 MB RAM", `Serial Number: ${serial}`,
      `${console} show failover`, "Failover On", `Failover unit ${role}`, "Failover LAN Interface: FO_CONTROL Ethernet1/7 (up)",
      "Version: Ours 9.24(10), Mate 9.24(10)", `Serial Number: Ours ${serial}, Mate ${peerSerial}`,
      `This host: ${role} - ${state}`, `Other host: ${peerRole} - ${peerState}`,
      "Stateful Failover Logical Update Statistics", "Link : FO_STATE Ethernet1/8 (up)",
      `${console} show failover state`, "State          Last Failure Reason      Date/Time", `This host - ${role}`, `${state} None`,
      `Other host - ${peerRole}`, `${peerState} None`, "====Configuration State===", "Sync Done", "====Communication State===", "Mac set",
      `${console} show running-config failover | include ^failover interface ip`,
      "failover interface ip FO_CONTROL 203.0.113.1 255.255.255.252 standby 203.0.113.2",
      "failover interface ip FO_STATE 203.0.113.9 255.255.255.252 standby 203.0.113.10",
      `${console} show firewall`, "Firewall mode: Router", `${console} show mode`, "Security context mode: single", console,
    ].join("\n");
  }
  await step(/Interfaces/);
  await page.getByText("Đọc trạng thái Active/Standby", { exact: true }).click();
  const asaJoinedA = page.getByLabel("Trạng thái HA node A", { exact: true });
  await asaJoinedA.fill(asaJoined("Primary", "Standby Ready", "JAD1234ABCD", "Secondary", "Active", "JAD4321WXYZ"));
  await page.getByRole("button", { name: "Đọc trạng thái A", exact: true }).click();
  await page.getByLabel("Trạng thái HA node B", { exact: true })
    .fill(asaJoined("Secondary", "Active", "JAD4321WXYZ", "Primary", "Standby Ready", "JAD1234ABCD"));
  await page.getByRole("button", { name: "Đọc trạng thái B", exact: true }).click();
  await step(/Review & Export/);
  assert.equal(await download("03-asa-ha-baseline.cli"), asaHaBaseline);
  assert.match(await previewSection("03-asa-ha-baseline.cli").textContent(), /node B \(JAD4321WXYZ\) đang Active/);
  await step(/Interfaces/);
  await page.getByText("Đọc trạng thái Active/Standby", { exact: true }).click();
  await asaJoinedA.fill("Dữ liệu chuẩn bị thay thế kết quả trạng thái cũ");
  await step(/Review & Export/);
  assert.equal(await downloadButton("03-asa-ha-baseline.cli").count(), 0);
  assert.equal(await copyCli("03-asa-ha-baseline.cli"), asaHaBaseline);

  await step(/Thiết bị/);
  await selectDevice(deviceModel, "FPR-1010");
  assert.equal(await firmware.inputValue(), "9.24(10)");
  await topology.selectOption("standalone");
  await hostname.fill("lab-asa-1010");
  await step(/Interfaces/);
  await openRoutedRaw();
  const asaVlan = routedRaw.getByLabel("VLAN subinterface 802.1Q", { exact: true });
  await asaRouted.fill("2 dmz 50 192.0.2.1/24");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await asaRouted.fill("3 dmz 50 192.0.2.1/24");
  const asa1010Lag = routedRaw.getByLabel("Nhóm LACP", { exact: true });
  await asa1010Lag.fill("9 4-5");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await asa1010Lag.fill("2 4-5");
  await asaVlan.fill("Port-channel2 1 storage 50 198.51.100.1/24");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await asaVlan.fill("Port-channel2 20 storage 50 198.51.100.1/24");
  const asa1010Network = await copyCli("02-interfaces.cli");
  assert.match(asa1010Network, /interface Ethernet1\/3\n shutdown\n no switchport/);
  for (const member of [4, 5]) {
    assert.ok(asa1010Network.includes(`interface Ethernet1/${member}\n shutdown\n no switchport\n channel-group 2 mode active`));
  }
  assert.match(asa1010Network, /interface Port-channel2\.20\n shutdown\n vlan 20/);
  assert.doesNotMatch(asa1010Network, /^interface (?:Ethernet1\/[1278]|Management1\/1)$|^ no shutdown$/m);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await asaReview.selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), asa1010Network);

  await step(/Thiết bị/);
  await topology.selectOption("asa-ha");
  await step(/Interfaces/);
  const failover1010 = page.getByLabel("Cổng failover", { exact: true });
  const state1010 = page.getByLabel("Cổng state link", { exact: true });
  assert.equal(await failover1010.inputValue(), "Ethernet1/7");
  assert.equal(await state1010.inputValue(), "Ethernet1/8");
  assert.deepEqual(await failover1010.locator("option").evaluateAll((options) => options.map(({ value }) => value)),
    ["", ...Array.from({ length: 6 }, (_, index) => `Ethernet1/${index + 3}`)]);
  await asaHaControl.fill("203.0.113.1/30");
  await asaHaState.fill("203.0.113.9/30");
  await openRoutedRaw();
  await asaRouted.fill("3 dmz 50 192.0.2.1/24 192.0.2.2");
  await asaVlan.fill("Port-channel2 20 storage 50 198.51.100.1/24 198.51.100.2");
  await routedPlanner.getByRole("button", { name: "Thêm cổng Layer 3", exact: true }).click();
  const haPortOptions = await routedField("Cổng vật lý").locator("option").evaluateAll((options) => options.map(({ value }) => value));
  assert.deepEqual(haPortOptions, ["", "Ethernet1/6"]);
  await routedField("Cổng vật lý").selectOption("Ethernet1/6");
  await routedField("nameif").fill("partners");
  await routedField("Security level").fill("70");
  await routedField("IPv4/CIDR Active").fill("10.70.0.1/24");
  await routedField("IPv4 Standby").fill("10.70.0.2");
  assert.match(await copyCli("02-interfaces.cli"), /nameif partners[\s\S]*ip address 10\.70\.0\.1 255\.255\.255\.0 standby 10\.70\.0\.2/);
  for (const [node, role] of [["a", "primary"], ["b", "secondary"]]) {
    const section = asaHaFirstStep(node);
    const cli = await section.locator('[data-cli-step="1"] pre').textContent();
    const binding = cli.indexOf("failover lan interface FO_CONTROL Ethernet1/7");
    assert.ok(binding > 0);
    const beforeBinding = cli.slice(0, binding);
    for (let port = 2; port <= 8; port++) assert.ok(beforeBinding.includes(`interface Ethernet1/${port}\n shutdown`));
    for (const port of [7, 8]) assert.ok(beforeBinding.includes(`interface Ethernet1/${port}\n shutdown\n no switchport`));
    assert.equal((beforeBinding.match(/^ no switchport$/gm) ?? []).length, 2);
    assert.match(cli, new RegExp(`failover lan unit ${role}\\n`));
    await section.getByRole("button", { name: "Sao chép bước 1", exact: true }).click();
    assert.equal(await page.evaluate(() => window.lastCopiedText), cli);
  }
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-asa-ha-node-a.md").count(), 0);
  assert.equal(await downloadButton("02-asa-ha-node-b.md").count(), 0);
  assert.equal(await downloadButton("03-asa-ha-baseline.cli").count(), 0);
  const asa1010Review = await download("review-checklist.md");
  assert.match(asa1010Review, /Security Plus/i);

  await step(/Interfaces/);
  await page.getByText("Đối chiếu hai ASA trước khi ghép", { exact: true }).click();
  const asa1010PrepReview = page.getByRole("checkbox", { name: "Đã đối chiếu hai ASA mới, console, cáp và license Security Plus", exact: true });
  const asa1010Console = (serial) => {
    const prompt = `lab-${serial.toLowerCase()}#`;
    return [
      `${prompt} show version`, "Cisco Adaptive Security Appliance Software Version 9.24(10)",
      "SSP Operating System Version 2.18(10)", "Device Manager Version 7.24(10)", "Hardware: FPR-1010, 3788 MB RAM", `Serial Number: ${serial}`,
      `${prompt} show firewall`, "Firewall mode: Router", `${prompt} show mode`, "Security context mode: single",
      `${prompt} show failover`, "Failover Off", "Failover LAN Interface: not Configured",
      `${prompt} show running-config interface`,
      "interface Vlan1", " nameif inside", " security-level 100", " ip address 192.168.1.1 255.255.255.0", " no shutdown", "!",
      "interface Management1/1", " management-only", " nameif management", " security-level 100", " ip address 192.168.45.1 255.255.255.0", " no shutdown", "!",
      "interface Ethernet1/1", " nameif outside", " ip address dhcp setroute", " no shutdown", "!",
      ...Array.from({ length: 7 }, (_, index) => [
        `interface Ethernet1/${index + 2}`, " no shutdown", " switchport", " switchport mode access", " switchport access vlan 1", "!",
      ]).flat(), prompt,
    ].join("\n");
  };
  const asa1010SerialA = "JAD1010ABCD";
  const asa1010SerialB = "JAD1010WXYZ";
  const asa1010PrepA = page.getByLabel("Console chuẩn bị node A", { exact: true });
  const asa1010ReadA = page.getByRole("button", { name: "Đọc console A", exact: true });
  const asa1010ReadB = page.getByRole("button", { name: "Đọc console B", exact: true });
  assert.equal(await asa1010PrepReview.isDisabled(), true);
  await asa1010PrepA.fill(asa1010Console(asa1010SerialA).replace(" switchport access vlan 1", " switchport access vlan 20"));
  await asa1010ReadA.click();
  assert.equal(await asa1010PrepReview.isDisabled(), true);
  assert.equal(await asaHaFirstStep("a").count(), 0);
  await asa1010PrepA.fill(asa1010Console(asa1010SerialA));
  await asa1010ReadA.click();
  assert.equal(await asa1010PrepReview.isDisabled(), true);
  await page.getByLabel("Console chuẩn bị node B", { exact: true }).fill(asa1010Console(asa1010SerialB));
  await asa1010ReadB.click();
  await asa1010PrepReview.check();
  await step(/Review & Export/);
  const asa1010Guide = await download("01-asa-ha-node-a.md");
  assert.match(asa1010Guide, /interface Ethernet1\/1\n shutdown\n no ip address/);
  assert.doesNotMatch(asa1010Guide, /^interface Management1\/1$/m);
  assert.match(await download("02-asa-ha-node-b.md"), /failover lan unit secondary/);

  await step(/Interfaces/);
  const asa1010Status = page.getByText("Đọc trạng thái Active/Standby", { exact: true });
  await asa1010Status.click();
  const asa1010Joined = (...args) => {
    const lines = asaJoined(...args).replaceAll("lab-asa/", "lab-asa-1010/")
      .replace("FPR-1150, 14000 MB RAM", "FPR-1010, 3788 MB RAM").split("\n");
    const prompt = lines.pop();
    return [...lines, `${prompt} show running-config interface`,
      "interface Ethernet1/1", " nameif outside", " shutdown", " no ip address", "!",
      ...Array.from({ length: 5 }, (_, index) => [`interface Ethernet1/${index + 2}`, " shutdown", " switchport", " switchport access vlan 1", "!"]).flat(),
      "interface Ethernet1/7", " description LAN Failover Interface", " no switchport", " no shutdown", "!",
      "interface Ethernet1/8", " description STATE Failover Interface", " no switchport", " no shutdown", "!", prompt].join("\n");
  };
  const joined1010A = asa1010Joined("Primary", "Active", asa1010SerialA, "Secondary", "Standby Ready", asa1010SerialB);
  const asa1010ReadStatusA = page.getByRole("button", { name: "Đọc trạng thái A", exact: true });
  await asaJoinedA.fill(joined1010A.replace(" shutdown\n switchport", " no shutdown\n switchport"));
  await asa1010ReadStatusA.click();
  await asa1010Status.locator("..").getByRole("alert").waitFor();
  await asaJoinedA.fill(joined1010A);
  await asa1010ReadStatusA.click();
  const asa1010JoinedB = page.getByLabel("Trạng thái HA node B", { exact: true });
  await asa1010JoinedB.fill(asa1010Joined("Secondary", "Standby Ready", asa1010SerialB, "Primary", "Active", asa1010SerialA));
  await page.getByRole("button", { name: "Đọc trạng thái B", exact: true }).click();
  await step(/Review & Export/);
  const asa1010Baseline = await download("03-asa-ha-baseline.cli");
  assert.match(asa1010Baseline, /hostname lab-asa-1010/);
  await step(/Interfaces/);
  await asa1010Status.click();
  await asaJoinedA.fill("Đang thay kết quả đọc lại node A");
  await asa1010JoinedB.fill("Đang thay kết quả đọc lại node B");
  await page.getByText("Đối chiếu hai ASA trước khi ghép", { exact: true }).click();
  assert.equal(await asa1010PrepReview.isDisabled(), true);
  assert.equal(await asaHaFirstStep("a").count(), 0);
  assert.equal(await asaHaFirstStep("b").count(), 0);
  await step(/Review & Export/);
  assert.equal(await downloadButton("01-asa-ha-node-a.md").count(), 0);
  assert.equal(await downloadButton("02-asa-ha-node-b.md").count(), 0);
  assert.equal(await downloadButton("03-asa-ha-baseline.cli").count(), 0);
  assert.equal(await copyCli("03-asa-ha-baseline.cli"), asa1010Baseline);

  await chooseVendor("checkpoint");
  await selectDevice(deviceModel, "6400");
  assert.equal(await firmware.inputValue(), "R82");
  await hostname.fill("lab-gaia");
  assert.match(await copyCli("01-baseline.cli"), /^set hostname lab-gaia\n/);
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  const gaiaIdentity = page.locator(".device-identity");
  await gaiaIdentity.getByText("Nhận diện thiết bị từ CLI", { exact: true }).click();
  assert.match(await gaiaIdentity.locator("pre").textContent(), /show version all\nshow asset system/);
  await gaiaIdentity.getByLabel("Kết quả lệnh nhận diện", { exact: true }).fill([
    "lab-gaia> show version all", "Product version Check Point Gaia R82", "OS build 222",
    "lab-gaia> show asset system", "Platform: Check Point 6400", "lab-gaia>",
  ].join("\n"));
  assert.equal(await gaiaIdentity.getByRole("button", { name: "Đọc kết quả CLI", exact: true }).count(), 0);
  await gaiaIdentity.getByText("Khớp với thiết bị đang chọn.", { exact: true }).waitFor();
  assert.match(await gaiaIdentity.locator(".identity-status").first().textContent(), /OS build 222/);
  const gaiaField = (key) => page.locator(`[id="field-platform.${key}"]`);
  await step(/Baseline/);
  await gaiaField("inactivityTimeout").fill("10");
  await gaiaField("ntpPrimary").fill("192.0.2.123");
  assert.match(await copyCli("01-baseline.cli"), /set inactivity-timeout 10[\s\S]*add ntp server address 192\.0\.2\.123 type server/);
  await step(/Interfaces/);
  await openRoutedRaw();
  await gaiaField("ports").fill("eth4 192.0.2.1/24");
  await gaiaField("lags").fill("10 eth2-9");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await gaiaField("lags").fill("10 eth2-3");
  await routedPlanner.getByRole("button", { name: "Thêm VLAN", exact: true }).click();
  await routedField("Cổng cha").selectOption("bond10");
  await routedField("VLAN ID").fill("20");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await step(/Review & Export/);
  await reviewIssue(/Dòng 1.*IPv4\/CIDR/).first().click();
  await expectFocus("field-liveRoutedRows.1");
  await routedField("IPv4/CIDR").fill("198.51.100.1/24");
  const gaiaNetwork = await copyCli("02-interfaces.cli");
  assert.match(gaiaNetwork, /set bonding group 10 mode 8023AD[\s\S]*add interface bond10 vlan 20[\s\S]*set interface bond10\.20 ipv4-address 198\.51\.100\.1/);
  assert.doesNotMatch(gaiaNetwork, /^(?:save|delete|set management interface)\b/m);
  await step(/Baseline/);
  const gaiaTimeout = gaiaField("inactivityTimeout");
  await gaiaTimeout.fill("721");
  await expectFocus("field-platform.inactivityTimeout");
  assert.equal(await cliPreview("01-baseline.cli").count(), 0);
  assert.equal(await copyCli("02-interfaces.cli"), gaiaNetwork);
  await gaiaTimeout.press("End");
  await gaiaTimeout.press("Backspace");
  await expectFocus("field-platform.inactivityTimeout");
  assert.match(await copyCli("01-baseline.cli"), /^set inactivity-timeout 72$/m);
  await gaiaTimeout.fill("10");
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await gaiaField("factoryReviewed").selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), gaiaNetwork);
  const gaiaDraftBytes = await saveDraft("lab-gaia-draft.json");
  const savedGaia = draftDesign(gaiaDraftBytes);
  assert.equal(savedGaia.platform.vlans, "bond10 20 198.51.100.1/24");
  assert.equal(savedGaia.platform.factoryReviewed, undefined);
  await stageDraft(gaiaDraftBytes);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await routedField("Cổng cha").inputValue(), "bond10");
  assert.equal(await routedField("IPv4/CIDR").inputValue(), "198.51.100.1/24");
  assert.equal(await copyCli("02-interfaces.cli"), gaiaNetwork);
  await gaiaField("ports").fill("eth5 192.0.2.1/24");
  assert.equal(await gaiaField("factoryReviewed").inputValue(), "");
  assert.match(await copyCli("02-interfaces.cli"), /set interface eth5 ipv4-address 192\.0\.2\.1/);

  await step(/Thiết bị/);
  await topology.selectOption("gaia-clusterxl");
  assert.match(await copyCli("01-gaia-cluster-baseline-a.cli"), /set hostname lab-gaia\n/);
  await step(/Interfaces/);
  const gaiaClusterField = (key) => page.locator(`[id="field-deployment.${key}"]`);
  await gaiaClusterField("peerHostname").fill("lab-gaia-b");
  assert.match(await copyCli("02-gaia-cluster-baseline-b.cli"), /set hostname lab-gaia-b\n/);
  await gaiaClusterField("clusterName").fill("lab-cluster");
  await gaiaClusterField("managementA").fill("192.0.2.9/29");
  await gaiaClusterField("managementB").fill("192.0.2.10/29");
  await gaiaClusterField("syncAddressA").fill("203.0.113.1/30");
  await openRoutedRaw();
  await gaiaClusterField("ports").fill("eth1 198.51.100.1/24 198.51.100.2 198.51.100.254");
  await gaiaClusterField("lags").fill("10 eth2-3");
  const clusterA = "03-gaia-cluster-network-a.cli";
  const clusterB = "04-gaia-cluster-network-b.cli";
  const clusterActivate = "05-gaia-cluster-activate.cli";
  await gaiaClusterField("vlans").fill("bond10 20 172.20.10.1/24 172.20.10.2 172.20.10.254");
  await expectFocus("field-deployment.vlans");
  const clusterTable = page.getByRole("region", { name: "Bảng interface ClusterXL", exact: true });
  assert.match(await clusterTable.textContent(), /eth8Sync203\.0\.113\.1\/30203\.0\.113\.2\/30/);
  assert.match(await clusterTable.textContent(), /bond10\.20Cluster172\.20\.10\.1\/24172\.20\.10\.2\/24172\.20\.10\.254\/24/);
  const clusterCliA = await copyCli(clusterA);
  assert.match(clusterCliA, /set interface eth8 ipv4-address 203\.0\.113\.1/);
  assert.match(clusterCliA, /set interface bond10\.20 ipv4-address 172\.20\.10\.1/);
  assert.doesNotMatch(clusterCliA, /198\.51\.100\.254|172\.20\.10\.254|192\.0\.2\.9|set management interface/);
  const clusterCliB = await copyCli(clusterB);
  assert.match(clusterCliB, /set interface eth8 ipv4-address 203\.0\.113\.2/);
  assert.match(clusterCliB, /set interface bond10\.20 ipv4-address 172\.20\.10\.2/);
  assert.match(await copyCli(clusterActivate), /^set interface eth8 state on$/m);
  const gaiaPlanner = page.locator("#field-liveGaiaClusterRows").locator("..");
  await gaiaPlanner.getByRole("button", { name: "Thêm bond LACP", exact: true }).click();
  await gaiaPlanner.getByLabel("ID bond", { exact: true }).fill("11");
  assert.equal(await gaiaPlanner.getByLabel("eth8", { exact: true }).count(), 0);
  await gaiaPlanner.getByLabel("eth4", { exact: true }).check();
  await gaiaPlanner.getByLabel("eth5", { exact: true }).check();
  await gaiaPlanner.getByRole("button", { name: "Thêm VLAN", exact: true }).click();
  const gaiaVlan = gaiaPlanner.getByRole("group", { name: "Dòng 2 · VLAN", exact: true });
  await gaiaVlan.getByLabel("Interface cha", { exact: true }).selectOption("bond11");
  await gaiaVlan.getByLabel("VLAN ID", { exact: true }).fill("21");
  await gaiaVlan.getByLabel("IPv4/CIDR node A", { exact: true }).fill("172.21.0.1/24");
  await gaiaVlan.getByLabel("IPv4 node B", { exact: true }).fill("172.21.0.2");
  assert.equal(await cliPreview(clusterA).count(), 0);
  assert.equal(await cliPreview(clusterB).count(), 0);
  assert.equal(await cliPreview(clusterActivate).count(), 0);
  assert.equal(await cliPreview("01-gaia-cluster-baseline-a.cli").count(), 1);
  const unfinishedGaia = await saveDraft("lab-gaia-draft.json");
  assert.equal(JSON.parse(unfinishedGaia).version, 4);
  await stageDraft(unfinishedGaia);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await gaiaVlan.getByLabel("IPv4 node B", { exact: true }).inputValue(), "172.21.0.2");
  const gaiaVip = gaiaVlan.getByLabel("VIP của cụm", { exact: true });
  await gaiaVip.fill("172.21.0.254");
  assert.match(await copyCli(clusterA), /set interface bond11\.21 ipv4-address 172\.21\.0\.1/);
  assert.match(await copyCli(clusterB), /set interface bond11\.21 ipv4-address 172\.21\.0\.2/);
  assert.match(await clusterTable.textContent(), /bond11\.21Cluster172\.21\.0\.1\/24172\.21\.0\.2\/24172\.21\.0\.254\/24/);
  await gaiaVip.fill("172.21.0.2");
  assert.equal(await cliPreview(clusterA).count(), 0);
  await gaiaVlan.getByRole("button", { name: "Xóa dòng 2" }).click();
  await gaiaPlanner.getByRole("button", { name: "Xóa dòng 1" }).click();
  assert.equal(await copyCli(clusterB), clusterCliB);
  await gaiaClusterField("syncPort").selectOption("eth2");
  assert.equal(await cliPreview(clusterA).count(), 0);
  assert.match(await copyCli("01-gaia-cluster-baseline-a.cli"), /set hostname lab-gaia\n/);
  await gaiaClusterField("syncPort").selectOption("eth8");
  await step(/Review & Export/);
  assert.equal(await downloadButton(clusterA).count(), 0);
  await step(/Interfaces/);
  await gaiaClusterField("reviewed").check();
  await step(/Review & Export/);
  assert.equal(await download(clusterA), clusterCliA);
  assert.equal(await download(clusterB), clusterCliB);
  assert.match(await download("review-checklist.md"), /198\.51\.100\.254/);

  function clusterState(aIsLocal, syncPort = "eth8") {
    const host = aIsLocal ? "lab-gaia" : "lab-gaia-b";
    return [
      `${host}> show version all`, "Product version Check Point Gaia R82", "OS build 271", "OS edition 64-bit",
      `${host}> show asset system`, "Platform: Check Point 6400", `Serial Number: GAIA-6400-${aIsLocal ? "A" : "B"}`,
      `${host}> show cluster state`, "Cluster Mode: High Availability (Active Up) with IGMP Membership",
      "ID  Unique Address  Assigned Load  State  Name",
      `1${aIsLocal ? " (local)" : ""}  203.0.113.1  0%  STANDBY  lab-gaia`,
      `2${aIsLocal ? "" : " (local)"}  203.0.113.2  100%  ACTIVE  lab-gaia-b`, "Active PNOTEs: None",
      `${host}> show cluster statistics sync`, "Delta Sync Statistics", "Sync status: OK", "Sync Interface:",
      `Name.........................................  ${syncPort}`, "Link speed...................................  1000Mb/s", `${host}>`,
    ].join("\n");
  }
  await step(/Interfaces/);
  await page.getByText("Đối chiếu vai trò và Sync sau khi ghép", { exact: true }).click();
  await gaiaClusterField("status.a").fill(clusterState(true));
  await page.getByRole("button", { name: "Đọc trạng thái node A", exact: true }).click();
  await gaiaClusterField("status.b").fill(clusterState(false));
  await page.getByRole("button", { name: "Đọc trạng thái node B", exact: true }).click();
  const clusterReady = page.getByText(/Hai console khớp vai trò\. Node B đang Active và Sync báo OK/);
  await clusterReady.waitFor();
  const savedCluster = draftDesign(await saveDraft("lab-gaia-draft.json"));
  assert.equal(savedCluster.deployment.vlans, "bond10 20 172.20.10.1/24 172.20.10.2 172.20.10.254");
  assert.equal(savedCluster.deployment.reviewed, undefined);
  assert.equal(savedCluster.deployment.status, undefined);
  await gaiaClusterField("status.b").fill(clusterState(false, "eth7"));
  assert.equal(await clusterReady.count(), 0);
  await page.getByRole("button", { name: "Đọc trạng thái node B", exact: true }).click();
  assert.equal(await clusterReady.count(), 0);

  await chooseVendor("juniper");
  await selectDevice(page.getByLabel("Hệ điều hành", { exact: true }), "Junos OS SRX");
  await selectDevice(deviceModel, "SRX345");
  assert.equal(await firmware.inputValue(), "24.4R2-S5");
  await hostname.fill("lab-srx");
  assert.match(await copyCli("01-baseline.cli"), /set system host-name lab-srx/);
  await step(/Baseline/);
  await page.locator('[id="field-platform.ntpPrimary"]').fill("192.0.2.123");
  assert.match(await copyCli("01-baseline.cli"), /set system ntp server 192\.0\.2\.123/);
  await step(/Interfaces/);
  await openRoutedRaw();
  const srxField = (key) => page.locator(`[id="field-platform.${key}"]`);
  await srxField("ports").fill("ge-0/0/15 192.0.2.1/24");
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  await srxField("ports").fill("");
  await routedPlanner.getByRole("button", { name: "Thêm cổng Layer 3", exact: true }).click();
  await routedField("Cổng vật lý").selectOption("ge-0/0/2");
  await routedField("IPv4/CIDR").fill("192.0.2.1/24");
  await srxField("lags").fill("ae0 ge-0/0/3-4");
  await srxField("vlans").fill("ae0 20 198.51.100.1/24");
  await expectFocus("field-platform.vlans");
  const designSrx = await copyCli("02-interfaces.cli");
  assert.match(designSrx, /set interfaces ge-0\/0\/2 unit 0 family inet address 192\.0\.2\.1\/24/);
  assert.match(designSrx, /802\.3ad ae0[\s\S]*set interfaces ae0 unit 20 vlan-id 20/);
  assert.doesNotMatch(designSrx, /^delete /m);
  assert.equal(await srxField("factoryReviewed").isDisabled(), true);
  const srxPanel = page.locator('#field-srxFactory').locator('xpath=..');
  await srxPanel.getByText("Đọc cấu hình cổng SRX từ console", { exact: true }).click();
  const srxCommands = (await srxPanel.locator("pre").textContent()).trim().split("\n");
  assert.match(srxCommands[0], /^show version/);
  assert.equal(srxCommands.length, 7);
  function srxCapture(references) {
    const output = ["Hostname: factory\nModel: srx345\nJunos: 24.4R2-S5.6", "error: Chassis cluster is not enabled.",
      "set interfaces ge-0/0/2 unit 0 family ethernet-switching vlan members vlan-trust\n" +
      "set interfaces ge-0/0/3 unit 0 family ethernet-switching vlan members vlan-trust", references,
      "set chassis aggregated-devices ethernet device-count 10",
      "set vlans vlan-trust vlan-id 3\nset vlans vlan-trust l3-interface irb.0\nset interfaces irb unit 0 family inet address 192.168.2.1/24", "Count: 0 lines"];
    return srxCommands.map((command, index) => `root@factory> ${command}\n${output[index]}`).concat("root@factory>").join("\n");
  }
  const srxOutput = srxPanel.getByLabel("Kết quả kiểm tra cấu hình SRX", { exact: true });
  assert.equal(await srxPanel.getByRole("button", { name: "Đọc cấu hình cổng", exact: true }).count(), 0);
  await srxOutput.fill(srxCapture("Count: 2 lines"));
  assert.equal(await cliPreview("02-interfaces.cli").count(), 0);
  assert.match(await copyCli("01-baseline.cli"), /set system host-name lab-srx/);
  await srxOutput.fill(srxCapture("Count: 0 lines"));
  const readySrx = await copyCli("02-interfaces.cli");
  assert.match(readySrx, /^delete interfaces ge-0\/0\/2 unit 0\ndelete interfaces ge-0\/0\/3 unit 0\n[\s\S]*802\.3ad ae0/);
  assert.equal(await srxOutput.inputValue(), "");
  assert.doesNotMatch(readySrx, /^delete (?:interfaces (?:ge-0\/0\/[45]|irb)|vlans|system services)|^set chassis aggregated-devices ethernet device-count 1$/m);
  await step(/Review & Export/);
  assert.equal(await downloadButton("02-interfaces.cli").isDisabled(), true);
  await step(/Interfaces/);
  await srxField("factoryReviewed").selectOption("yes");
  await step(/Review & Export/);
  assert.equal(await download("02-interfaces.cli"), readySrx);
  const savedSrx = draftDesign(await saveDraft("lab-srx-draft.json"));
  assert.equal(savedSrx.srxFactoryObservation, undefined);
  assert.equal(savedSrx.platform.factoryReviewed, undefined);
  assert.equal(savedSrx.platform.lags, "ae0 ge-0/0/3-4");
  await step(/Interfaces/);
  await routedField("Cổng vật lý").selectOption("ge-0/0/6");
  assert.equal(await srxField("factoryReviewed").inputValue(), "");
  const changedSrx = await copyCli("02-interfaces.cli");
  assert.match(changedSrx, /set interfaces ge-0\/0\/6 unit 0 family inet address/);
  assert.doesNotMatch(changedSrx, /^delete /m);
  await step(/Thiết bị/);
  await topology.selectOption("srx-chassis-cluster");
  await topology.selectOption("standalone");
  await step(/Interfaces/);
  assert.equal(await routedField("Cổng vật lý").inputValue(), "ge-0/0/6");
  assert.equal(await srxField("factoryReviewed").inputValue(), "");
  assert.equal(await copyCli("02-interfaces.cli"), changedSrx);

  await step(/Thiết bị/);
  await topology.selectOption("srx-chassis-cluster");
  await step(/Interfaces/);
  const srxClusterField = (key) => page.locator(`[id="field-deployment.${key}"]`);
  const srxFactoryA = "00-srx-factory-a.cli";
  const srxFactoryB = "00-srx-factory-b.cli";
  const srxNodeA = "01-srx-cluster-node-a.cli";
  const srxNodeB = "02-srx-cluster-node-b.cli";
  const srxBaseline = "03-srx-cluster-baseline.cli";
  const srxReth = "04-srx-cluster-reth.cli";
  await srxClusterField("peerHostname").fill("lab-srx-b");
  await srxClusterField("clusterId").fill("17");
  assert.equal(await srxClusterField("fabricPort").inputValue(), "2");
  assert.equal(await copyCli(srxNodeA), "set chassis cluster cluster-id 17 node 0\n");
  assert.equal(await copyCli(srxNodeB), "set chassis cluster cluster-id 17 node 1\n");
  const srxWiring = page.getByRole("region", { name: "Bảng đấu cáp SRX Chassis Cluster" });
  assert.match(await srxWiring.innerText(), /ge-5\/0\/2.*fab1/);
  await srxClusterField("managementA").fill("192.0.2.10/24");
  await srxClusterField("managementB").fill("192.0.2.11/24");
  const srxShared = await copyCli(srxBaseline);
  assert.match(srxShared, /set groups node1 system host-name lab-srx-b/);
  assert.match(srxShared, /set interfaces fab1 fabric-options member-interfaces ge-5\/0\/2/);
  assert.match(srxShared, /set system ntp server 192\.0\.2\.123/);
  await openRoutedRaw();
  await srxClusterField("ports").fill("reth0 2-3 4-5");
  assert.equal(await cliPreview(srxReth).count(), 0);
  await srxClusterField("ports").fill("reth0 3-4 4+6");
  await srxClusterField("vlans").fill("reth0 20 198.51.100.1/24");
  await expectFocus("field-deployment.vlans");
  const srxNetwork = await copyCli(srxReth);
  assert.deepEqual([...srxNetwork.matchAll(/^set interfaces (\S+) gigether-options redundant-parent reth0$/gm)].map((match) => match[1]).sort(),
    ["ge-0/0/3", "ge-0/0/4", "ge-5/0/4", "ge-5/0/6"]);
  assert.match(srxNetwork, /^set interfaces reth0 redundant-ether-options lacp active$/m);
  assert.match(srxNetwork, /^set interfaces reth0 unit 20 disable$/m);
  assert.doesNotMatch(srxNetwork, /^delete |^commit/m);
  const srxPlanner = page.locator("#field-liveSrxClusterRows").locator("..");
  await srxPlanner.getByRole("button", { name: "Thêm reth", exact: true }).click();
  const srxGuidedReth = srxPlanner.getByRole("group", { name: "Dòng 1 · reth", exact: true });
  assert.equal(await srxGuidedReth.getByLabel("ID reth", { exact: true }).inputValue(), "1");
  const memberA = srxGuidedReth.getByLabel("Cổng node A", { exact: true });
  assert.equal(await memberA.locator('option[value="2"], option[value="3"]').count(), 0);
  await memberA.selectOption("7");
  await srxGuidedReth.getByLabel("Cổng node B", { exact: true }).selectOption("7");
  for (const side of ["A", "B"]) {
    const node = srxGuidedReth.getByRole("group", { name: "Node " + side, exact: true });
    await node.locator("summary").click();
    await node.getByLabel("Cổng cuối dải node " + side, { exact: true }).selectOption("8");
  }
  await srxPlanner.getByRole("button", { name: "Thêm VLAN trên reth", exact: true }).click();
  const srxGuidedVlan = srxPlanner.getByRole("group", { name: "Dòng 2 · VLAN trên reth", exact: true });
  await srxGuidedVlan.getByLabel("reth cha", { exact: true }).selectOption("reth1");
  const srxGuidedTag = srxGuidedVlan.getByLabel("VLAN ID", { exact: true });
  await srxGuidedTag.fill("31");
  await srxGuidedVlan.getByLabel("IPv4/CIDR dùng chung", { exact: true }).fill("203.0.113.1/24");
  const guidedRethCli = await copyCli(srxReth);
  assert.match(guidedRethCli, /set interfaces ge-5\/0\/8 gigether-options redundant-parent reth1/);
  assert.match(guidedRethCli, /set interfaces reth1 unit 31 vlan-id 31/);
  await srxGuidedTag.fill("4095");
  assert.equal(await cliPreview(srxReth).count(), 0);
  assert.equal(await cliPreview(srxBaseline).count(), 1);
  const unfinishedSrx = await saveDraft("lab-srx-draft.json");
  assert.equal(JSON.parse(unfinishedSrx).version, 4);
  await stageDraft(unfinishedSrx);
  await openDraft();
  await step(/Interfaces/);
  assert.equal(await srxGuidedTag.inputValue(), "4095");
  assert.equal(await cliPreview(srxReth).count(), 0);
  await srxGuidedTag.fill("31");
  assert.equal(await copyCli(srxReth), guidedRethCli);
  await srxGuidedVlan.getByRole("button", { name: "Xóa dòng 2" }).click();
  await srxGuidedReth.getByRole("button", { name: "Xóa dòng 1" }).click();
  assert.equal(await copyCli(srxReth), srxNetwork);
  const srxRethWiring = page.getByRole("region", { name: "Bảng đấu cáp reth" });
  await srxRethWiring.getByRole("row").filter({ hasText: "DATA-A0.2" }).getByText("LAG A · reth0", { exact: true }).waitFor();
  await srxRethWiring.getByRole("row").filter({ hasText: "DATA-B0.2" }).getByText("LAG B · reth0", { exact: true }).waitFor();
  async function expectNoSrxFactoryCleanup() {
    await cliPreview(srxFactoryA).waitFor({ state: "detached" });
    await cliPreview(srxFactoryB).waitFor({ state: "detached" });
  }
  await expectNoSrxFactoryCleanup();

  const srxFactorySummary = page.getByText("Đọc mặc định LAN trước khi ghép", { exact: true });
  async function openSrxFactoryPanel() {
    const panel = srxFactorySummary.locator("xpath=ancestor::details[1]");
    if (!await panel.evaluate((details) => details.open)) await srxFactorySummary.click();
  }
  await openSrxFactoryPanel();
  const srxFactoryInputA = page.getByLabel("Kết quả LAN xuất xưởng node A", { exact: true });
  const srxFactoryInputB = page.getByLabel("Kết quả LAN xuất xưởng node B", { exact: true });
  async function srxFactoryCommandsFor(input) {
    const commands = (await input.locator("xpath=ancestor::fieldset[1]").locator("pre").textContent()).trim().split("\n");
    assert.equal(commands.length, 8);
    assert.match(commands[0], /^show version/);
    assert.match(commands.at(-1), /^show chassis hardware /);
    return commands;
  }
  const srxFactoryCommandsA = await srxFactoryCommandsFor(srxFactoryInputA);
  const srxFactoryCommandsB = await srxFactoryCommandsFor(srxFactoryInputB);
  assert.match(srxFactoryCommandsA[2], /ge-0\/0\/3\b/);
  assert.doesNotMatch(srxFactoryCommandsA[2], /ge-0\/0\/6\b/);
  assert.match(srxFactoryCommandsB[2], /ge-0\/0\/6\b/);
  assert.doesNotMatch(srxFactoryCommandsB[2], /ge-5\//);
  function srxPreJoinCapture(commands, serial, ports, version = "24.4R2-S5.6", references = "Count: 0 lines") {
    const output = [`Hostname: factory\nModel: srx345\nJunos: ${version}`, "error: Chassis cluster is not enabled.",
      ports.map((port) => `set interfaces ge-0/0/${port} unit 0 family ethernet-switching vlan members vlan-trust`).join("\n"), references,
      "set chassis aggregated-devices ethernet device-count 10",
      "set vlans vlan-trust vlan-id 3\nset vlans vlan-trust l3-interface irb.0\nset interfaces irb unit 0 family inet address 192.168.2.1/24",
      "Count: 0 lines", `Chassis                                ${serial}      SRX345`];
    return commands.map((command, index) => `root@factory> ${command}\n${output[index]}`).concat("root@factory>").join("\n");
  }
  const srxSerialA = "CZ0000AB0001";
  const srxSerialB = "CZ0000AB0002";
  await srxFactoryInputA.fill(srxPreJoinCapture(srxFactoryCommandsA, srxSerialA, [1, 3]));
  await expectNoSrxFactoryCleanup();
  assert.equal(await previewSection(srxNodeA).count(), 0);
  assert.equal(await previewSection(srxNodeB).count(), 0);
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialA, [2, 6]));
  await expectNoSrxFactoryCleanup();
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialB, [2, 6], "24.4R2-S5.7"));
  await expectNoSrxFactoryCleanup();
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialB, [2, 5]));
  await expectNoSrxFactoryCleanup();
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialB, [2, 6], "24.4R2-S5.6", "Count: 1 line"));
  await expectNoSrxFactoryCleanup();
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialB, [2, 6]));
  const srxCleanupA = await copyCli(srxFactoryA);
  const srxCleanupB = await copyCli(srxFactoryB);
  assert.equal(await previewSection(srxNodeA).count(), 0);
  assert.equal(await previewSection(srxNodeB).count(), 0);
  assert.equal(srxCleanupA, "delete interfaces ge-0/0/1 unit 0\ndelete interfaces ge-0/0/3 unit 0\n");
  assert.equal(srxCleanupB, "delete interfaces ge-0/0/2 unit 0\ndelete interfaces ge-0/0/6 unit 0\n");
  assert.equal(await srxClusterField("prepared").isDisabled(), true);
  const srxPreJoinDraft = (await saveDraft("lab-srx-draft.json")).toString("utf8");
  assert.doesNotMatch(srxPreJoinDraft, /CZ0000AB000[12]|factoryPreparation|root@factory|vlan-trust/);
  assert.equal(draftDesign(srxPreJoinDraft).deployment.ports, "reth0 3-4 4+6");
  await srxClusterField("ports").fill("reth0 3+5 4+6");
  await expectNoSrxFactoryCleanup();
  await srxClusterField("ports").fill("reth0 3-4 4+6");
  await expectNoSrxFactoryCleanup();
  await openSrxFactoryPanel();
  await srxFactoryInputA.fill(srxPreJoinCapture(srxFactoryCommandsA, srxSerialA, [1, 3]));
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialB, [2, 6]));
  await cliPreview(srxFactoryA).waitFor();
  await cliPreview(srxFactoryB).waitFor();

  await step(/Review & Export/);
  assert.equal(await downloadButton(srxNodeA).count(), 0);
  assert.equal(await downloadButton(srxBaseline).count(), 0);
  assert.equal(await downloadButton(srxReth).count(), 0);
  assert.equal(await download(srxFactoryA), srxCleanupA);
  assert.equal(await download(srxFactoryB), srxCleanupB);
  await step(/Interfaces/);
  await openSrxFactoryPanel();
  await srxFactoryInputA.fill(srxPreJoinCapture(srxFactoryCommandsA, "CZ0000AB0003", []));
  await expectNoSrxFactoryCleanup();
  await srxFactoryInputA.locator("xpath=ancestor::fieldset[1]").getByRole("alert").waitFor();
  assert.equal(await srxClusterField("prepared").isDisabled(), true);
  await step(/Review & Export/);
  assert.equal(await downloadButton(srxNodeA).count(), 0);
  assert.equal(await downloadButton(srxFactoryB).count(), 0);
  await step(/Interfaces/);
  await openSrxFactoryPanel();
  assert.equal(await srxClusterField("prepared").isDisabled(), true);
  await srxFactoryInputA.fill(srxPreJoinCapture(srxFactoryCommandsA, "CZ0000AB0003", []));
  await srxFactoryInputA.locator("xpath=ancestor::fieldset[1]").getByRole("alert").waitFor();
  await expectNoSrxFactoryCleanup();
  await srxFactoryInputA.fill(srxPreJoinCapture(srxFactoryCommandsA, srxSerialA, []));
  await cliPreview(srxFactoryA).waitFor({ state: "detached" });
  assert.equal(await srxClusterField("prepared").isDisabled(), true);
  await srxFactoryInputB.fill(srxPreJoinCapture(srxFactoryCommandsB, srxSerialB, []));
  await expectNoSrxFactoryCleanup();
  await srxClusterField("prepared").check();
  assert.equal(await copyCli(srxNodeA), "set chassis cluster cluster-id 17 node 0\n");
  await step(/Review & Export/);
  assert.match(await download(srxNodeA), /cluster-id 17 node 0/);
  assert.equal(await downloadButton(srxBaseline).count(), 0);
  assert.equal(await downloadButton(srxFactoryA).count(), 0);
  assert.equal(await downloadButton(srxFactoryB).count(), 0);
  await step(/Interfaces/);
  await page.getByText("Đối chiếu Primary sau khi ghép", { exact: true }).click();
  const srxJoined = srxClusterField("observation");
  const srxClusterCommands = (await srxJoined.locator("xpath=ancestor::details").locator("pre").textContent()).trim().split("\n");
  function srxClusterCapture(link) {
    const prompt = "{primary:node1}\nroot@factory>";
    const status = "Cluster ID: 17\nNode Priority Status Preempt Manual Monitor-failures\n" +
      "Redundancy group: 0 , Failover count: 1\nnode0 1 secondary no no None\nnode1 1 primary no no None";
    const interfaces = `Control link status: ${link}\nControl interfaces:\nIndex Interface Monitored-Status Internal-SA Security\n` +
      `0 fxp1 ${link} Disabled Disabled\nFabric link status: Down`;
    return `${prompt} ${srxClusterCommands[0]}\n${status}\n${prompt} ${srxClusterCommands[1]}\n${interfaces}\n${prompt}`;
  }
  await srxJoined.fill(srxClusterCapture("Down"));
  assert.equal(await srxClusterField("fabricReviewed").count(), 0);
  await srxJoined.fill(srxClusterCapture("Up"));
  await page.getByText(/Đã đối chiếu node B là RG0 Primary/).waitFor();
  assert.equal(await previewSection(srxNodeA).count(), 0);
  assert.equal(await previewSection(srxNodeB).count(), 0);
  await step(/Review & Export/);
  assert.equal(await download(srxBaseline), srxShared);
  assert.equal(await downloadButton(srxNodeA).count(), 0);
  assert.equal(await downloadButton(srxReth).count(), 0);
  await step(/Interfaces/);
  await srxClusterField("fabricReviewed").check();
  await step(/Review & Export/);
  assert.equal(await download(srxReth), srxNetwork);
  const srxClusterDraft = draftDesign(await saveDraft("lab-srx-draft.json"));
  assert.equal(srxClusterDraft.deployment.ports, "reth0 3-4 4+6");
  assert.equal(srxClusterDraft.deployment.vlans, "reth0 20 198.51.100.1/24");
  assert.equal(srxClusterDraft.deployment.prepared, undefined);
  assert.equal(srxClusterDraft.deployment.observation, undefined);
  assert.equal(srxClusterDraft.deployment.fabricReviewed, undefined);
  await step(/Interfaces/);
  await srxClusterField("ports").fill("reth0 3-4 4+7");
  const updatedSrxNetwork = await copyCli(srxReth);
  assert.match(updatedSrxNetwork, /^set interfaces ge-5\/0\/7 gigether-options redundant-parent reth0$/m);
  assert.doesNotMatch(updatedSrxNetwork, /\bge-5\/0\/6\b/);
  assert.equal(await srxClusterField("fabricReviewed").isChecked(), false);
  await srxClusterField("vlans").fill("reth0 21 198.51.100.1/24");
  assert.match(await copyCli(srxReth), /set interfaces reth0 unit 21 vlan-id 21/);
  assert.equal(await srxClusterField("prepared").isChecked(), true);
  assert.equal(await srxClusterField("fabricReviewed").isChecked(), false);
  await step(/Review & Export/);
  assert.equal(await download(srxBaseline), srxShared);
  assert.equal(await downloadButton(srxReth).count(), 0);
  await step(/Interfaces/);
  await srxClusterField("fabricPort").selectOption("5");
  assert.match(await copyCli(srxBaseline), /set interfaces fab1 fabric-options member-interfaces ge-5\/0\/5/);
  assert.equal(await previewSection(srxNodeA).count(), 0);
  assert.equal(await previewSection(srxNodeB).count(), 0);
  assert.equal(await srxClusterField("prepared").isChecked(), false);
  await step(/Review & Export/);
  assert.equal(await downloadButton(srxBaseline).count(), 0);
  assert.equal(await downloadButton(srxReth).count(), 0);

  await step(/Thiết bị/);
  await topology.selectOption("standalone");
  await topology.selectOption("srx-chassis-cluster");
  assert.equal(await previewSection(srxNodeA).count(), 0);
  assert.equal(await previewSection(srxNodeB).count(), 0);

  await stageDraft(certDraft);
  await openDraft();
  await step(/Baseline/);
  await openAdminCert();
  assert.equal(await certHosts.inputValue(), "fg-admin.example.test, 192.0.2.77");
  assert.equal(await certReviewed.isChecked(), false);
  assert.equal(await copyCli(adminCertFile), certCli);

  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log("PASS: offline preview and clipboard, CLI and ZIP downloads, HTTPS management certificates, editable draft recovery, firmware retargeting, device replacement, live Ethernet, PAN-OS and managed FortiLink forms, exact HA and topology exports, Gaia ClusterXL, Juniper SRX standalone and Chassis Cluster, Fibre Channel SAN, and mobile layout.");
} finally {
  await browser.close();
}
