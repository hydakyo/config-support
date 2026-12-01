import type { DeviceCatalogEntry, Port, ProjectInput } from "./model.ts";
import type { PlatformField } from "./platform.ts";
import { catalystInventoryCommand, catalystInventoryHint, catalystInventoryLength, readCatalystInventoryRows,
  readCiscoShowCapture } from "./stackwiseObservation.ts";

const c9200Modules = [
  { pid: "C9200-NM-4G", prefix: "Gi", count: 4, media: "1 Gbps SFP" },
  { pid: "C9200-NM-4X", prefix: "Te", count: 4, media: "10 Gbps SFP+" },
];

const c9300Modules = [
  { pid: "C9300-NM-4G", prefix: "Gi", count: 4, media: "1 Gbps SFP" },
  { pid: "C9300-NM-4M", prefix: "Te", count: 4, media: "mGig RJ45" },
  { pid: "C9300-NM-8X", prefix: "Te", count: 8, media: "1/10 Gbps SFP+" },
  { pid: "C9300-NM-2Y", prefix: "Twe", count: 2, media: "25 Gbps SFP28" },
  { pid: "C9300-NM-2Q", prefix: "Fo", count: 2, media: "40 Gbps QSFP+" },
];

const c9300xModules = [
  { pid: "C9300X-NM-2C", prefix: "Hu", count: 2, media: "100 Gbps QSFP28" },
  { pid: "C9300X-NM-4C", prefix: "Hu", count: 4, media: "100 Gbps QSFP28", models: ["C9300X-24Y", "C9300X-48HX", "C9300X-48TX"] },
  { pid: "C9300X-NM-8M", prefix: "Te", count: 8, media: "mGig RJ45" },
  { pid: "C9300X-NM-8Y", prefix: "Twe", count: 8, media: "25 Gbps SFP28" },
];

function compatibleModules(device: DeviceCatalogEntry) {
  if (device.vendor !== "cisco" || device.os !== "IOS XE") return [];
  if (/^C9200-(?:24|48)[TP]$/.test(device.model)) return c9200Modules;
  if (/^C9300-(?:24[TP]|48[TPU])$/.test(device.model)) return c9300Modules;
  if (/^C9300X-(?:12Y|24Y|24HX|48HX|48TX)$/.test(device.model)) {
    return c9300xModules.filter(({ models }) => !models || models.includes(device.model));
  }
  return [];
}

const members = [1, 2] as const;
type Member = (typeof members)[number];

function memberNumbers(stacked: boolean): readonly Member[] {
  return stacked ? members : [1];
}

export function catalystUplinkFields(device: DeviceCatalogEntry): PlatformField[] {
  const modules = compatibleModules(device);
  if (!modules.length) return [];
  return members.map((member) => ({ key: `uplinkModule${member}`, label: `Uplink module member ${member}`, section: "interfaces",
    options: [{ value: "", label: "Chưa chọn module" }, ...modules.map(({ pid, count, media }) => ({ value: pid, label: `${pid} · ${count} × ${media}` }))] }));
}

function modulePlan(device: DeviceCatalogEntry, values: ProjectInput["platform"], stacked: boolean) {
  const modules = compatibleModules(device);
  return memberNumbers(stacked).map((member) => {
    const field = `uplinkModule${member}`;
    const pid = values?.[field];
    const module = modules.find((item) => item.pid === pid);
    const names = module ? Array.from({ length: module.count }, (_, index) => `${module.prefix}${member}/1/${index + 1}`) : [];
    return { member, field, pid, module, names };
  });
}

export function withCatalystUplinks(device: DeviceCatalogEntry, values: ProjectInput["platform"], stacked: boolean): DeviceCatalogEntry {
  const ports = modulePlan(device, values, stacked).flatMap(({ names, module }) => !module ? [] :
    names.map((name): Port => ({ name, label: name, role: `Uplink · ${module.pid}`, media: module.media, physical: true, vlan: true, lacp: true,
      verification: "Cổng nguyên module. Đối chiếu PID, kiểu transceiver và tốc độ trên switch." })));
  return ports.length ? { ...device, ports: [...device.ports, ...ports] } : device;
}

export function invalidCatalystUplinkFields(device: DeviceCatalogEntry, values: ProjectInput["platform"], stacked: boolean) {
  if (!compatibleModules(device).length) return [];
  return modulePlan(device, values, stacked).filter(({ pid, module }) => pid && !module).map(({ field }) => field);
}

export function requiredCatalystUplinks(device: DeviceCatalogEntry, values: ProjectInput["platform"], stacked: boolean,
  ports: ReadonlySet<string> | undefined) {
  if (!ports?.size) return [];
  return modulePlan(device, values, stacked).flatMap(({ member, module, names }) => {
    const used = names.filter((name) => ports.has(name));
    return module && used.length ? [{ member, pid: module.pid, ports: used }] : [];
  });
}

export interface CatalystUplinkObservation {
  scope: string;
  modules: Partial<Record<Member, string>>;
  nativeReviewKey?: string;
}

export function catalystNativeReviewKey(required: ReturnType<typeof requiredCatalystUplinks>) {
  return required.flatMap(({ pid, ports }) => ["C9300-NM-2Q", "C9300X-NM-2C", "C9300X-NM-4C"].includes(pid) ? ports : [])
    .sort().join(", ");
}

function inventoryScope(project: ProjectInput) {
  const { model, version, build, hostname } = project.device;
  return JSON.stringify([model, version, build, hostname.toLowerCase()]);
}

export function unmatchedCatalystUplinks(project: ProjectInput, stacked: boolean,
  required: ReturnType<typeof requiredCatalystUplinks>) {
  const modules = observedCatalystUplinks(project, stacked);
  return required.filter(({ member, pid }) => modules?.[member] !== pid);
}

export function observedCatalystUplinks(project: ProjectInput, stacked: boolean) {
  if (stacked) {
    const observation = project.deployment?.kind === "cisco-stackwise" ? project.deployment.observation : undefined;
    const proof = observation?.verification;
    const { model, version, hostname } = project.device;
    return proof?.model === model && proof.version === version && [hostname.toLowerCase(), "switch"].includes(proof.hostname.toLowerCase())
      ? observation?.uplinkModules : undefined;
  }
  const observation = project.catalystUplinkObservation;
  return observation?.scope === inventoryScope(project) ? observation.modules : undefined;
}

export function readCatalystUplinkInventory(text: string, project: ProjectInput,
  required: ReturnType<typeof requiredCatalystUplinks>): { observation: CatalystUplinkObservation } | { error: string } {
  const capture = readCiscoShowCapture(text, [catalystInventoryCommand], { maxLength: catalystInventoryLength,
    hint: catalystInventoryHint, isTableHeader: () => false, requireClosingPrompt: true });
  if ("error" in capture) return capture;
  if (!["switch", project.device.hostname.toLowerCase()].includes(capture.hostname.toLowerCase())) {
    return { error: "Dùng console của switch đã chọn, với hostname theo thiết kế hoặc Switch mặc định." };
  }
  const uplink = readCatalystInventoryRows(capture.sections[0], project.device.model, false);
  if ("error" in uplink) return uplink;
  const mismatch = required.find(({ member, pid }) => uplink.modules[member] !== pid);
  if (mismatch) return { error: `Cần ${mismatch.pid}. Inventory ghi ${uplink.modules[mismatch.member] || "chưa có PID uplink module"}.` };
  return { observation: { scope: inventoryScope(project), modules: uplink.modules } };
}
