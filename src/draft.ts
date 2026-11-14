import { devices, findDevice } from "./catalog.ts";
import { clearFactoryDiscovery } from "./factory.ts";
import type { BaselineOverrides, DeviceInput, FactoryCleanupInput, ProjectInput } from "./model.ts";
import { findAdapter } from "./platforms/index.ts";
import { profiles } from "./profiles.ts";
import { validHostname } from "./validator.ts";

export const draftMaxBytes = 2 * 1024 * 1024;
const format = "network-config-support-draft";
const version = 1;
const maxRows = 8192;
const baselineFields = [
  "timezone", "idleMinutes", "tls", "ntpPrimary", "ntpSecondary", "dnsPrimary", "dnsSecondary", "dnsTransport",
] as const satisfies readonly (keyof BaselineOverrides)[];
// These fields record prerequisites that must be checked against the destination device again.
const deviceReviews = new Set([
  "factoryReviewed", "virtualPortsReviewed", "ssh", "defaults", "vwireConfirmed", "azureNicReviewed", "ztp",
  "routingIntent", "auditSyslog", "dhcpDownloads",
]);

type CleanupSelection = Pick<FactoryCleanupInput, "policyIds" | "dhcpIds" | "addressNames" | "helperIds">;
type DraftProject = Pick<ProjectInput, "device" | "profile" | "baseline" | "physical" | "aggregates" | "vlans" | "platform"> & {
  factory?: CleanupSelection;
};

function record(value: unknown, label: string): Record<string, unknown> {
  if (value !== null && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return value as Record<string, unknown>;
  }
  throw new Error(`Kiểm tra cấu trúc dữ liệu của ${label} trong bản nháp.`);
}

function own(data: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(data, key) ? data[key] : undefined;
}

function checkedText(value: unknown, label: string, multiline = false): string {
  if (typeof value !== "string") throw new Error(`Kiểm tra giá trị dạng văn bản của ${label}.`);
  if (value.length > (multiline ? 512 * 1024 : 4096) || (multiline && value.split(/\r\n?|\n/, maxRows + 1).length > maxRows)) {
    throw new Error(`Dữ liệu ${label} quá dài. Rút gọn rồi lưu lại bản nháp.`);
  }
  return value;
}

function rows<T>(value: unknown, label: string, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > maxRows) throw new Error(`Kiểm tra danh sách ${label} trong bản nháp.`);
  return Array.from(value, read);
}

function projectDesign(value: unknown, source: "app" | "file"): { design: DraftProject; physicalFortiGate: boolean } {
  const input = record(value, "cấu hình thiết bị");
  const rawDevice = record(own(input, "device"), "thiết bị");
  const revision = own(rawDevice, "hardwareRevision");
  const hardwareRevision = revision === undefined || revision === "" ? undefined : checkedText(revision, "revision phần cứng");
  const device: DeviceInput = {
    vendor: checkedText(own(rawDevice, "vendor"), "hãng"),
    model: checkedText(own(rawDevice, "model"), "model"),
    version: checkedText(own(rawDevice, "version"), "firmware"),
    build: checkedText(own(rawDevice, "build"), "build"),
    hostname: checkedText(own(rawDevice, "hostname"), "hostname"),
    ...(hardwareRevision ? { hardwareRevision } : {}),
  };
  let entry = findDevice(device);
  if (!entry && hardwareRevision === undefined) {
    // Allow drafts saved while the user was still choosing between hardware revisions.
    const candidates = devices.filter((candidate) => candidate.vendor === device.vendor && candidate.model === device.model &&
      candidate.version === device.version && candidate.build === device.build);
    if (candidates.length > 1 && candidates.every((candidate) => candidate.hardwareRevision)) entry = candidates[0];
  }
  if (!entry) throw new Error("Tổ hợp model, firmware, build hoặc revision trong bản nháp chưa được wizard hỗ trợ.");
  const profile = checkedText(own(input, "profile"), "profile baseline");
  if (!profiles.some(({ id }) => id === profile)) throw new Error("Profile baseline của bản nháp chưa được wizard hỗ trợ.");

  const baseline: BaselineOverrides = {};
  const rawBaseline = record(own(input, "baseline"), "baseline");
  if (entry.fortios) {
    for (const field of baselineFields) {
      const value = own(rawBaseline, field);
      if (value !== undefined) baseline[field] = checkedText(value, field);
    }
  }
  const design: DraftProject = {
    device, profile, baseline,
    physical: entry.fortios ? rows(own(input, "physical"), "cổng vật lý", (value) => {
      const row = record(value, "cổng vật lý");
      return { port: checkedText(own(row, "port"), "cổng vật lý"), ...readAddressing(row) };
    }) : [],
    aggregates: entry.fortios ? rows(own(input, "aggregates"), "aggregate", (value) => {
      const row = record(value, "aggregate");
      return {
        name: checkedText(own(row, "name"), "tên aggregate"),
        members: rows(own(row, "members"), "cổng thành viên", (name) => checkedText(name, "cổng thành viên")),
        mode: checkedText(own(row, "mode"), "chế độ LACP"),
        ...readAddressing(row),
      };
    }) : [],
    vlans: entry.fortios ? rows(own(input, "vlans"), "VLAN", (value) => {
      const row = record(value, "VLAN");
      return {
        name: checkedText(own(row, "name"), "tên VLAN"),
        parent: checkedText(own(row, "parent"), "cổng cha của VLAN"),
        vlanId: checkedText(own(row, "vlanId"), "ID VLAN"),
        ...readAddressing(row),
      };
    }) : [],
  };
  const rawPlatform = own(input, "platform");
  if (rawPlatform !== undefined) {
    const platform = record(rawPlatform, "biểu mẫu theo hệ điều hành");
    const adapter = findAdapter(entry);
    const fields = adapter?.fieldsForDevice?.(entry) ?? adapter?.fields ?? [];
    const values: Record<string, string> = {};
    for (const { key, label, multiline } of fields) {
      const value = own(platform, key);
      if (value !== undefined && !deviceReviews.has(key)) {
        const text = checkedText(value, label, multiline);
        // Match the browser textarea's newline normalization when loading editable text.
        values[key] = source === "file" && multiline ? text.replace(/\r\n?/g, "\n") : text;
      }
    }
    if (Object.keys(values).length) design.platform = values;
  }
  const physicalFortiGate = Boolean(entry.fortios && !entry.hypervisor && !entry.cloudProvider);
  const rawFactory = own(input, "factory");
  if (physicalFortiGate && rawFactory !== undefined) {
    const factory = record(rawFactory, "dọn cấu hình xuất xưởng");
    const parked = parkedCleanup({
      policyIds: checkedText(own(factory, "policyIds"), "ID policy"),
      dhcpIds: checkedText(own(factory, "dhcpIds"), "ID DHCP server"),
      addressNames: checkedText(own(factory, "addressNames"), "tên address object"),
      helperIds: checkedText(own(factory, "helperIds"), "ID session helper"),
    });
    const discoveredDhcp = source === "app" ? own(factory, "fromShowDhcp") : undefined;
    if (discoveredDhcp !== undefined) {
      parked.fromShowDhcp = rows(discoveredDhcp, "ID DHCP đã đọc từ thiết bị", (id) => checkedText(id, "ID DHCP"));
    }
    const { policyIds, dhcpIds, addressNames, helperIds } = clearFactoryDiscovery(parked) ?? parked;
    if (policyIds || dhcpIds || addressNames || helperIds) design.factory = { policyIds, dhcpIds, addressNames, helperIds };
  }
  return { design, physicalFortiGate };
}

function readAddressing(row: Record<string, unknown>) {
  return { alias: checkedText(own(row, "alias"), "alias"), cidr: checkedText(own(row, "cidr"), "IPv4/CIDR") };
}

function parkedCleanup(selection: CleanupSelection): FactoryCleanupInput {
  return { ...selection, confirmed: false, lanMode: "check", lanName: "lan", lanMembers: "", clearZtp: false };
}

function checkSize(text: string) {
  if (text.length > draftMaxBytes || new TextEncoder().encode(text).byteLength > draftMaxBytes) {
    throw new Error("Bản nháp vượt quá 2 MiB. Rút gọn dữ liệu rồi thử lại.");
  }
}

export function serializeDraft(project: ProjectInput): string {
  const { design } = projectDesign(project, "app");
  const text = JSON.stringify({ format, version, project: design }, null, 2) + "\n";
  checkSize(text);
  return text;
}

export function readDraft(text: string): ProjectInput {
  checkSize(text);
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Tệp JSON chưa đọc được. Chọn lại bản nháp đã tải từ wizard.");
  }
  const envelope = record(value, "tệp JSON");
  if (own(envelope, "format") !== format) throw new Error("Chọn tệp JSON bản nháp đã tải từ wizard.");
  if (own(envelope, "version") !== version) throw new Error("Phiên bản bản nháp chưa được hỗ trợ. Mở tệp bằng wizard tương thích.");
  const { design, physicalFortiGate } = projectDesign(own(envelope, "project"), "file");
  const { factory, ...saved } = design;
  const project: ProjectInput = { ...saved, ...(factory ? { factory: parkedCleanup(factory) } : {}) };
  if (physicalFortiGate) project.restoreNeedsPortReview = true;
  return project;
}

export function draftFilename(project: ProjectInput): string {
  const { hostname } = project.device;
  return `${validHostname(hostname) ? hostname : "network"}-draft.json`;
}
