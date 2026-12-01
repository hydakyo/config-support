import { parsePanosIdentity } from "./identityFirewalls.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { panosHaStateCommand } from "./panosHaObservation.ts";

type Hypervisor = "ESXi" | "KVM";
type Role = "active" | "passive";

export interface PanosVmHaIdentity {
  hostname: string;
  serial: string;
  model: string;
  version: string;
  hypervisor: Hypervisor;
  managementMac: string;
  management?: { address: string; mask: string; gateway: string; assignment: string };
  cpuCount?: number;
  cpuCountField?: "vm-cpu-count" | "vm-cores";
  pluginVersion?: string;
}

export interface PanosVmHaPort {
  name: string;
  basePort: string;
  mac: string;
  pciId: string;
  driver?: string;
}

export interface PanosVmHaObservation extends PanosVmHaIdentity {
  phase: "before-join" | "joined";
  role?: Role;
  ports: readonly PanosVmHaPort[];
}

interface Prompt {
  user?: string;
  hostname: string;
  role?: Role;
  command: string;
}

interface ConsoleCapture {
  hostname: string;
  role?: Role;
  info: readonly string[];
  output: readonly string[];
  statusOutput?: string;
}

export const panosVmHaCommands = ["show system info", "debug show vm-series interfaces all"] as const;
export const panosVmHaObservationMaxLength = 32 * 1024;

const fullOutput = "Dán nguyên một phiên CLI có show system info và debug show vm-series interfaces all trên cùng một VM. Giữ dấu nhắc sau lệnh cuối, tắt phân trang và bỏ bộ lọc.";
const joinedOutput = "Dán nguyên một phiên CLI với show system info, debug show vm-series interfaces all và show high-availability all theo thứ tự. Giữ dấu nhắc sau lệnh cuối, tắt phân trang và bỏ bộ lọc.";
const unsafeOutput = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--\s*more\s*--/iu;
const hostnamePattern = /^[a-z0-9][a-z0-9_.-]{0,62}$/i;
const promptPattern = /^(?:(?<user>[\w.-]+)@)?(?<hostname>[a-z0-9][a-z0-9_.-]{0,62})(?: ?\((?<role>active|passive)\))?> *(?<command>.*)$/i;
const infoField = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/;
const identityKeys = new Set([
  "hostname", "model", "sw-version", "serial", "mac-address",
  "ip-address", "netmask", "default-gateway", "ip-assignment",
  "vm-license", "vm-mode", "cloud-mode", "family", "platform-family",
  "multi-vsys", "advanced-routing", "operational-mode", "vm-cpu-count", "vm-cores", "vm-cpuid", "vm_series",
]);

function readPrompt(line: string): Prompt | undefined {
  const match = promptPattern.exec(line.replace(/[\t\u00a0]/g, " ").toLowerCase())?.groups;
  if (!match) return;
  const { user, hostname, role, command } = match;
  return { user, hostname, role: role as Role | undefined, command: command.replace(/ +/g, " ") };
}

function samePrompt(a: Prompt, b: Prompt | undefined): boolean {
  return Boolean(b && a.user === b.user && a.hostname === b.hostname && a.role === b.role);
}

function splitPanosVmConsoleCapture(text: string, joined: boolean): ConsoleCapture | { error: string } {
  const expected = joined ? [...panosVmHaCommands, panosHaStateCommand, ""] : [...panosVmHaCommands, ""];
  const help = joined ? joinedOutput : fullOutput;
  if (text.length > panosVmHaObservationMaxLength) {
    return { error: "Kết quả vượt quá 32 KiB. " + help };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  if (unsafeOutput.test(normalized)) return { error: help };
  const lines = normalized.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
  const prompts = lines.flatMap((line, index) => {
    const prompt = readPrompt(line.trim());
    return prompt ? [{ prompt, index }] : [];
  });
  if (prompts.length !== expected.length || prompts[0].index !== 0 || prompts.at(-1)?.index !== lines.length - 1) {
    return { error: help };
  }
  const first = prompts[0].prompt;
  for (const [offset, { prompt, index }] of prompts.entries()) {
    if (!samePrompt(first, prompt) || prompt.command !== expected[offset] || (offset && index - prompts[offset - 1].index < 2)) {
      return { error: help };
    }
  }

  const tableStart = prompts[1].index;
  const nextPrompt = prompts[2].index;
  return {
    hostname: first.hostname, role: first.role, info: lines.slice(1, tableStart), output: lines.slice(tableStart + 1, nextPrompt),
    ...(joined ? { statusOutput: lines.slice(nextPrompt).join("\n") } : {}),
  };
}

function unicastMac(value: string | undefined): string | undefined {
  if (!value || !/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(value) || value === "00:00:00:00:00:00") return;
  if (parseInt(value.slice(0, 2), 16) % 2 === 0) return value.toLowerCase();
}

export function readPanosVmHaIdentity(
  info: readonly string[], device: DeviceCatalogEntry, promptHostname: string,
): { identity: PanosVmHaIdentity } | { error: string } {
  const { hypervisor } = device;
  const license = /^(VM-\d+)-(ESXi|KVM)$/.exec(device.model);
  if (device.vendor !== "paloalto" || device.os !== "PAN-OS" || device.cloudProvider ||
      (hypervisor !== "ESXi" && hypervisor !== "KVM") || license?.[2] !== hypervisor) {
    return { error: "Chọn profile VM-Series có license theo model trên ESXi hoặc KVM trước khi đọc console." };
  }

  const fields = new Map<string, string>();
  for (const line of info) {
    if (!line.trim()) continue;
    const field = infoField.exec(line);
    if (!field || unsafeOutput.test(line)) return { error: fullOutput };
    const key = field[1].toLowerCase();
    if (!identityKeys.has(key)) continue;
    if (fields.has(key)) return { error: "Có trường lặp trong show system info. Sao chép lại từ console của một VM." };
    fields.set(key, field[2].toLowerCase());
  }

  const parsed = parsePanosIdentity(info.join("\n"));
  if (!parsed || "error" in parsed) return { error: parsed?.error ?? fullOutput };
  if (parsed.identity.scopeIssue) return { error: parsed.identity.scopeIssue };
  if (fields.get("model") !== "pa-vm" || fields.get("vm-license") !== license[1].toLowerCase()) {
    return { error: "Model PA-VM và vm-license trong show system info cần khớp profile đã chọn." };
  }
  if (fields.get("vm-mode") !== (hypervisor === "ESXi" ? "vmware esxi" : "kvm") ||
      (fields.has("cloud-mode") && fields.get("cloud-mode") !== "non-cloud")) {
    return { error: "vm-mode cần khớp hypervisor đã chọn, với cloud-mode là non-cloud nếu có." };
  }
  const platformPrefix = /^([a-z0-9-]+):/.exec(fields.get("vm-cpuid") ?? "")?.[1];
  if (platformPrefix && !(hypervisor === "ESXi" ? /^esxi?$/ : /^kvm$/).test(platformPrefix)) {
    return { error: "Tiền tố hypervisor của vm-cpuid cần khớp profile ESXi hoặc KVM đã chọn." };
  }
  if (parsed.identity.version !== device.version.toLowerCase()) {
    return { error: "sw-version cần khớp firmware đã chọn, gồm cả hậu tố hotfix." };
  }
  if (["family", "platform-family"].some((key) => fields.has(key) && fields.get(key) !== "vm") ||
      (fields.has("operational-mode") && fields.get("operational-mode") !== "normal") ||
      ["multi-vsys", "advanced-routing"].some((key) => fields.has(key) && !/^(?:off|no|disabled?)$/.test(fields.get(key) ?? ""))) {
    return { error: "Kiểm tra VM-Series ở chế độ normal, một VSYS và virtual router truyền thống." };
  }

  const hostname = fields.get("hostname");
  if (!hostname || !hostnamePattern.test(hostname) || hostname !== promptHostname.toLowerCase()) {
    return { error: "Hostname trong show system info cần khớp dấu nhắc CLI của VM." };
  }
  const serial = fields.get("serial");
  const managementMac = unicastMac(fields.get("mac-address"));
  if (!serial || !/^\d{8,20}$/.test(serial) || /^0+$/.test(serial) || !managementMac) {
    return { error: "Cần serial đã cấp license và mac-address quản trị hợp lệ trong show system info." };
  }

  const cpuCountField = fields.has("vm-cpu-count") ? "vm-cpu-count" : "vm-cores";
  const reportedCpu = fields.get(cpuCountField);
  const pluginVersion = fields.get("vm_series");
  if ((reportedCpu !== undefined && !/^[1-9]\d{0,2}$/.test(reportedCpu)) ||
      (pluginVersion !== undefined && !/^vm_series-\d+\.\d+\.\d+(?:[-.][a-z0-9._-]{1,64})?$/.test(pluginVersion))) {
    return { error: "Kiểm tra giá trị vm-cpu-count hoặc vm-cores và phiên bản plugin vm_series trong show system info." };
  }
  const identity: PanosVmHaIdentity = { hostname, serial, model: device.model, version: parsed.identity.version, hypervisor, managementMac };
  const address = fields.get("ip-address");
  const mask = fields.get("netmask");
  const gateway = fields.get("default-gateway");
  const assignment = fields.get("ip-assignment");
  if (address && mask && gateway && assignment) identity.management = { address, mask, gateway, assignment };
  if (reportedCpu !== undefined) {
    identity.cpuCount = Number(reportedCpu);
    identity.cpuCountField = cpuCountField;
  }
  if (pluginVersion !== undefined) identity.pluginVersion = pluginVersion;
  return { identity };
}

function readPanosVmPorts(lines: readonly string[], identity: PanosVmHaIdentity, device: DeviceCatalogEntry):
  { ports: readonly PanosVmHaPort[] } | { error: string } {
  const incompleteTable = "Cần bảng vNIC đầy đủ gồm tên cổng, Base-OS_port, Base-OS_MAC và PCI-ID.";
  const header = /^(?:phoenix_interface|interface_name)\s+base-os_port\s+base-os_mac\s+pci-id(?:\s+(driver))?$/i.exec(lines[0]?.trim() ?? "");
  if (!header) return { error: incompleteTable };
  const hasDrivers = Boolean(header[1]);
  const supportedDrivers = identity.hypervisor === "ESXi" ? /^(?:net_)?vmxnet3$/ : /^(?:virtio_net|net_virtio)$/;
  const expectedDriver = identity.hypervisor === "ESXi" ? "VMXNET3" : "Virtio";
  const dataplane = new Set(device.ports.filter(({ physical }) => physical).map(({ name }) => name.toLowerCase()));
  const ports: PanosVmHaPort[] = [];

  for (const line of lines.slice(1)) {
    const columns = line.trim().toLowerCase().split(/\s+/);
    if (columns.length !== (hasDrivers ? 5 : 4)) return { error: incompleteTable };
    const [interfaceName, basePort, address, pciId, driver] = columns;
    const name = interfaceName === "mgt" ? "management" : interfaceName;
    if (interfaceName.startsWith("mgt(") || (name === "management") !== (basePort === "eth0")) {
      return { error: "Profile HA yêu cầu ánh xạ quản trị mặc định mgt trên eth0. Kiểm tra management interface swap." };
    }
    if (name !== "management" && (!/^ethernet1\/[1-9]\d*$/.test(name) || !dataplane.has(name))) {
      return { error: "Bảng vNIC có tên cổng ngoài dải dataplane của profile đã chọn." };
    }
    const mac = unicastMac(address);
    if (!/^eth(?:0|[1-9]\d{0,2})$/.test(basePort) || !mac || !/^[\da-f]{4}:[\da-f]{2}:[01][\da-f]\.[0-7]$/.test(pciId)) {
      return { error: incompleteTable };
    }
    if (driver && !supportedDrivers.test(driver)) {
      return { error: "Driver trong bảng vNIC cần tương ứng " + expectedDriver + ". Kiểm tra loại adapter và SR-IOV/passthrough trên hypervisor." };
    }
    if (ports.some((port) => port.name === name || port.basePort === basePort || port.mac === mac || port.pciId === pciId)) {
      return { error: "Bảng vNIC có tên cổng, Base-OS_port, MAC hoặc PCI-ID trùng." };
    }
    ports.push({ name, basePort, mac, pciId, ...(driver ? { driver } : {}) });
  }

  const management = ports.find(({ name }) => name === "management");
  if (!management || ports.length < 2) return { error: "Bảng vNIC cần có mgt eth0 và ít nhất một cổng dataplane." };
  if (management.mac !== identity.managementMac) {
    return { error: "MAC của mgt eth0 cần khớp mac-address trong show system info. Sao chép hai lệnh từ cùng một VM." };
  }
  return { ports };
}

function readObservation(capture: ConsoleCapture, device: DeviceCatalogEntry): { observation: PanosVmHaObservation } | { error: string } {
  const observed = readPanosVmHaIdentity(capture.info, device, capture.hostname);
  if ("error" in observed) return observed;
  const mapped = readPanosVmPorts(capture.output, observed.identity, device);
  if ("error" in mapped) return mapped;
  return { observation: { ...observed.identity, ...mapped, phase: capture.statusOutput ? "joined" : "before-join",
    ...(capture.role ? { role: capture.role } : {}) } };
}

export function readPanosVmHaObservation(
  text: string, device: DeviceCatalogEntry,
): { observation: PanosVmHaObservation } | { error: string } {
  const capture = splitPanosVmConsoleCapture(text, false);
  return "error" in capture ? capture : readObservation(capture, device);
}

export function readPanosVmHaJoinedCapture(
  text: string, device: DeviceCatalogEntry,
): { observation: PanosVmHaObservation; statusOutput: string } | { error: string } {
  const capture = splitPanosVmConsoleCapture(text, true);
  if ("error" in capture) return capture;
  if (!capture.statusOutput) return { error: fullOutput };
  const result = readObservation(capture, device);
  if ("error" in result) return result;
  return { ...result, statusOutput: capture.statusOutput };
}

export function panosVmHaPairError(a: PanosVmHaObservation, b: PanosVmHaObservation): string | undefined {
  if (a.model !== b.model || a.version !== b.version || a.hypervisor !== b.hypervisor) {
    return "Hai VM cần cùng model, license, firmware và hypervisor.";
  }
  if (a.phase !== b.phase) return "Đọc hai VM ở cùng giai đoạn, trước hoặc sau khi ghép.";
  if (a.serial === b.serial) return "Serial trên hai console trùng. Đọc lại mỗi VM một lần.";
  const macs = new Set(a.ports.map(({ mac }) => mac));
  if (b.ports.some(({ mac }) => macs.has(mac))) return "Hai VM có MAC vNIC trùng. Kiểm tra adapter và clone trên hypervisor.";
  if (a.cpuCount !== undefined && b.cpuCount !== undefined && a.cpuCountField === b.cpuCountField && a.cpuCount !== b.cpuCount) {
    return "Hai VM báo số vCPU khác nhau. Kiểm tra cấu hình VM trước khi ghép HA.";
  }
  if (a.pluginVersion && b.pluginVersion && a.pluginVersion !== b.pluginVersion) {
    return "Hai VM báo phiên bản plugin VM-Series khác nhau. Kiểm tra hai node trước khi ghép HA.";
  }
  const otherPorts = new Set(b.ports.map(({ name }) => name));
  if (a.ports.length !== otherPorts.size || a.ports.some(({ name }) => !otherPorts.has(name))) {
    return "Hai VM cần cùng danh sách vNIC. Đối chiếu số adapter và ánh xạ trên hypervisor.";
  }
}

export function matchedPanosVmHaPorts(a: PanosVmHaObservation | undefined, b: PanosVmHaObservation | undefined): string[] {
  if (!a || !b || panosVmHaPairError(a, b)) return [];
  return a.ports.map(({ name }) => name).filter((name) => name !== "management");
}
