import { parseCiscoIdentity } from "./identityCisco.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { asa1010FactorySwitchPorts, asa1010Model } from "./platforms/asa.ts";

const failoverIpCommand = "show running-config failover | include ^failover interface ip";
const interfaceConfigCommand = "show running-config interface";

export const asaHaPreparationCommands = ["show version", "show firewall", "show mode", "show failover", interfaceConfigCommand] as const;
export const asaHaStatusCommands = ["show version", "show failover", "show failover state", failoverIpCommand, "show firewall", "show mode"] as const;
const asa1010HaStatusCommands = [...asaHaStatusCommands, interfaceConfigCommand] as const;

export function asaHaStatusCommandsForDevice(device: Pick<DeviceCatalogEntry, "model">): readonly string[] {
  return device.model === asa1010Model ? asa1010HaStatusCommands : asaHaStatusCommands;
}

type LinkIp = { address: string; mask: string; standby: string };
export type AsaHaLinks = { control: string; state?: string; controlIp?: LinkIp; stateIp?: LinkIp };
export type AsaHaPreparation = { targetKey: string; serial: string; dhcpPorts: string[] };
type Unit = "primary" | "secondary";
export type AsaHaStatus = { targetKey: string; serial: string; mateSerial: string; unit: Unit; active: boolean };
type Readback<T> = { observation: T; error?: never } | { error: string; observation?: never };

const serialPattern = "[A-Z0-9]{6,25}";
const versionSerialPattern = new RegExp(`^Serial Number:\\s*(${serialPattern})$`, "i");
const pairSerialPattern = new RegExp(`^Serial Number:\\s*Ours\\s+(${serialPattern}),\\s*Mate\\s+(${serialPattern})$`, "i");
const prompt = /^([A-Za-z0-9][\w./-]*(?:\([A-Za-z0-9-]+\))*)#[ \t]*(.*)$/;
const ipv4 = "\\d{1,3}(?:\\.\\d{1,3}){3}";
const failoverIp = new RegExp(`^failover interface ip (FO_CONTROL|FO_STATE) (${ipv4}) (${ipv4}) standby (${ipv4})$`, "i");
const unusedPort = /^(?:shutdown|no nameif|no security-level|no ip address)$/i;
const dhcpPort = /^(?:ip address dhcp(?:\s|$)|ipv6 address dhcp(?:\s|$)|ipv6 address autoconfig(?:\s|$))/i;
const asa1010SwitchDefaults = /^(?:switchport|switchport mode access|switchport access vlan 1)$/;
const asa1010RoutedDefaults = /^(?:no switchport|no nameif|no security-level|no ip address)$/;
const asa1010CommonDefaults = /^(?:shutdown|no shutdown|speed auto|duplex auto)$/;
const switchportSetting = /^switchport(?:\s|$)/i;
const asa1010RoutedSetting = new RegExp(`^(?:ip address ${ipv4} ${ipv4}(?: standby ${ipv4})?|channel-group [1-9]\\d* mode (?:active|passive|on))$`, "i");

const factoryDhcpPorts = [
  { port: "Ethernet1/1", name: "outside", settings: /^(?:shutdown|no shutdown|security-level 0|nameif outside|ip address dhcp setroute)$/i },
  { port: "Management1/1", name: "management", settings: /^(?:shutdown|no shutdown|management-only|security-level 100|nameif management|ip address dhcp setroute)$/i },
];

export function asaHaObservationKey(device: DeviceCatalogEntry, links: AsaHaLinks): string {
  const tuple = (ip?: LinkIp) => ip ? [ip.address, ip.mask, ip.standby] : null;
  const control = links.control.toLowerCase();
  const state = links.state?.toLowerCase() || "";
  return JSON.stringify([device.vendor, device.os, device.model, device.version, device.build, device.hardwareRevision,
    control, state, tuple(links.controlIp), state && state !== control ? tuple(links.stateIp) : null]);
}

function transcript(text: string, commands: readonly string[]) {
  if (text.length > 100_000) return;
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu.test(clean)) return;
  const groups: string[][] = [];
  let host: string | undefined;
  let closed = false;
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (closed || /^%\s*(?:invalid|incomplete|ambiguous|error|denied)\b|^(?:error:|command rejected\b)/i.test(line)) return;
    const echo = prompt.exec(line);
    if (echo) {
      if (host !== undefined && host !== echo[1].toLowerCase()) return;
      host = echo[1].toLowerCase();
      const command = echo[2].replace(/[ \t]+/g, " ");
      if (!command) {
        if (groups.length !== commands.length) return;
        closed = true;
      } else {
        if (command !== commands[groups.length]) return;
        groups.push([]);
      }
    } else {
      const group = groups.at(-1);
      if (!group) return;
      group.push(raw);
    }
  }
  if (closed && groups.every((group) => group.length)) return groups;
}

function oneMatch(lines: readonly string[], expression: RegExp) {
  const matches = lines.flatMap((line) => {
    const match = expression.exec(line.trim());
    return match ? [match] : [];
  });
  if (matches.length === 1) return matches[0];
}

function routedSingle(firewall: string[], context: string[]) {
  return oneMatch(firewall, /^Firewall mode:\s*(\S+)$/i)?.[1].toLowerCase() === "router" &&
    oneMatch(context, /^(?:Security context|Firewall) mode:\s*(\S+)$/i)?.[1].toLowerCase() === "single";
}

function checkedSerial(lines: string[], device: DeviceCatalogEntry) {
  const parsed = parseCiscoIdentity(lines.join("\n"));
  if (device.vendor !== "cisco" || device.os !== "Cisco ASA" || !parsed || "error" in parsed) return;
  const { identity } = parsed;
  if (identity.os !== device.os || identity.model !== device.model || identity.version !== device.version ||
      (identity.build ?? "") !== device.build || identity.hardwareRevision !== device.hardwareRevision) return;
  const serial = oneMatch(lines, versionSerialPattern)?.[1];
  if (serial && /\d/.test(serial)) return serial.toUpperCase();
}

function selectedPorts(device: DeviceCatalogEntry, links: AsaHaLinks) {
  const ports = [...new Set([links.control.toLowerCase(), ...(links.state ? [links.state.toLowerCase()] : [])])];
  const physicalPort = device.model === asa1010Model ? /^ethernet1\/[3-8]$/ : /^ethernet1\/(?:[3-9]|1[0-2])$/;
  if (ports.every((name) => physicalPort.test(name) && device.ports.some((port) =>
    port.name.toLowerCase() === name && port.physical && port.vlan && port.cliNameVerified !== false))) return ports;
}

function interfaceRows(lines: string[]) {
  const interfaces = new Map<string, string[]>();
  let settings: string[] | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    const name = /^interface\s+([\w./-]+)$/i.exec(line)?.[1].toLowerCase();
    if (name) {
      if (interfaces.has(name)) return;
      settings = [];
      interfaces.set(name, settings);
    } else if (/^(?:!|end|Cryptochecksum:|:)/i.test(line) || /^ASA Version /i.test(line)) {
      settings = undefined;
    } else if (settings && /^[ \t]/.test(raw)) {
      settings.push(line.replace(/[ \t]+/g, " "));
    } else {
      return;
    }
  }
  if (interfaces.size) return interfaces;
}

function eligibleDhcpPorts(interfaces: ReadonlyMap<string, string[]>, is1010: boolean) {
  const ports = [];
  for (const [name, settings] of interfaces) {
    const matches = settings.filter((line) => dhcpPort.test(line));
    if (!matches.length) continue;
    const factory = factoryDhcpPorts.find(({ port }) => port.toLowerCase() === name);
    if (!factory || (is1010 && name === "management1/1") || matches.length !== 1 || !/^ip address dhcp setroute$/i.test(matches[0]) ||
      !settings.some((line) => line.toLowerCase() === `nameif ${factory.name}`) ||
      new Set(settings.map((line) => line.toLowerCase())).size !== settings.length ||
      !settings.every((line) => factory.settings.test(line))) return;
    ports.push(factory.port);
  }
  return ports;
}

function unusedAsa1010Port(name: string, settings: readonly string[]) {
  const lines = new Set(settings.map((line) => line.toLowerCase()));
  if (lines.size !== settings.length || (lines.has("shutdown") && lines.has("no shutdown")) ||
    (lines.has("power inline auto") && lines.has("power inline never"))) return false;
  const poe = name === "ethernet1/7" || name === "ethernet1/8";
  const mode = [...lines].filter((line) => !asa1010CommonDefaults.test(line) &&
    !(poe && /^power inline (?:auto|never)$/.test(line)));
  return mode.every((line) => asa1010SwitchDefaults.test(line)) || mode.every((line) => asa1010RoutedDefaults.test(line));
}

export function readAsaHaPreparation(text: string, device: DeviceCatalogEntry, links: AsaHaLinks): Readback<AsaHaPreparation> {
  const ports = selectedPorts(device, links);
  if (!ports) return { error: "Chọn cổng failover và state link hợp lệ trong danh mục ASA." };
  const rows = transcript(text, asaHaPreparationCommands);
  if (!rows) return { error: "Dán đủ các lệnh chuẩn bị từ cùng console ASA theo thứ tự, kèm prompt cuối." };
  const serial = checkedSerial(rows[0], device);
  if (!serial) return { error: "Kết quả chuẩn bị cần đúng model ASA, phiên bản và serial của thiết bị." };
  const assignedHaLink = rows[3].some((line) => {
    const link = /^(?:Failover LAN Interface|Link)\s*:\s*(.*)$/i.exec(line.trim());
    return link && !/^(?:not configured|unconfigured)$/i.test(link[1]);
  });
  if (!routedSingle(rows[1], rows[2]) || !failoverIs(rows[3], "off") ||
    assignedHaLink) {
    return { error: "Chuẩn bị từng ASA ở chế độ routed, single context, Failover Off và chưa gán cổng HA." };
  }
  const interfaces = interfaceRows(rows[4]);
  const is1010 = device.model === asa1010Model;
  if (!interfaces?.has("ethernet1/1") || !interfaces.has("management1/1") || (is1010 && !interfaces.has("vlan1"))) {
    return { error: `Dán bảng interface đầy đủ, gồm Ethernet1/1 và Management1/1${is1010 ? " cùng Vlan1" : ""}, để đối chiếu DHCP client.` };
  }
  if (is1010 && interfaces.get("ethernet1/1")?.some((line) => switchportSetting.test(line))) {
    return { error: "Ethernet1/1 của Firepower 1010 phải ở chế độ firewall interface trước khi chuẩn bị HA." };
  }
  const observedPorts = is1010 ? asa1010FactorySwitchPorts.map((port) => port.toLowerCase()) : ports;
  if (!observedPorts.every((port) => {
    const settings = interfaces.get(port);
    return settings && (is1010 ? unusedAsa1010Port(port, settings) : settings.every((line) => unusedPort.test(line))) &&
      ![...interfaces.keys()].some((name) => name.startsWith(port + "."));
  })) {
    return { error: is1010
      ? "Đọc đủ Ethernet1/2–8 trên Firepower 1010. Mỗi cổng phải trống hoặc là access VLAN 1 xuất xưởng và không có subinterface."
      : "Đối chiếu cổng failover và state link chưa dùng, gồm cả subinterface, rồi đọc lại bảng cổng." };
  }
  const dhcpPorts = eligibleDhcpPorts(interfaces, is1010);
  if (!dhcpPorts) return { error: "ASA còn DHCP client ngoài cấu hình xuất xưởng đã đối chiếu. Xử lý tại console trước khi ghép cặp." };
  return { observation: { targetKey: asaHaObservationKey(device, links), serial, dhcpPorts } };
}

function observedIpMatches(lines: string[], links: AsaHaLinks) {
  const { control, state, controlIp, stateIp } = links;
  const planned = new Map([["FO_CONTROL", controlIp]]);
  if (state && state.toLowerCase() !== control.toLowerCase()) planned.set("FO_STATE", stateIp);
  if (lines.length !== planned.size) return false;
  for (const line of lines) {
    const match = failoverIp.exec(line.trim());
    if (!match) return false;
    const [, name, address, mask, standby] = match;
    const key = name.toUpperCase();
    const ip = planned.get(key);
    if (!ip || ip.address !== address || ip.mask !== mask || ip.standby !== standby) return false;
    planned.delete(key);
  }
  return planned.size === 0;
}

function readyLinks(lines: string[], links: AsaHaLinks) {
  const controlLine = oneMatch(lines, /^Failover LAN Interface:\s*(.*)$/i)?.[1];
  const control = /^FO_CONTROL\s+(\S+)\s+\(up\)$/i.exec(controlLine ?? "");
  if (control?.[1].toLowerCase() !== links.control.toLowerCase()) return false;
  const state = links.state?.toLowerCase();
  const stateLines = lines.flatMap((line) => /^Link\s*:\s*(.*)$/i.exec(line.trim())?.[1] ?? []);
  if (!state) return !stateLines.length || (stateLines.length === 1 && /^Unconfigured$/i.test(stateLines[0]));
  if (stateLines.length !== 1) return false;
  const name = state === links.control.toLowerCase() ? "FO_CONTROL" : "FO_STATE";
  const stateLink = /^(FO_CONTROL|FO_STATE)\s+(\S+)\s+\(up\)$/i.exec(stateLines[0]);
  return stateLink?.[1].toUpperCase() === name && stateLink[2].toLowerCase() === state;
}

function failoverIs(lines: string[], state: "on" | "off") {
  return oneMatch(lines, /^Failover (On|Off)$/i)?.[1].toLowerCase() === state;
}

function syncState(lines: string[], unit: Unit, active: boolean) {
  const normalized = lines.map((line) => line.trim());
  const thisRow = normalized.findIndex((line) => /^This host\s*-/i.test(line));
  const otherRow = normalized.findIndex((line) => /^Other host\s*-/i.test(line));
  const configRow = normalized.findIndex((line) => /^=+\s*Configuration State\s*=+$/i.test(line));
  const commRow = normalized.findIndex((line) => /^=+\s*Communication State\s*=+$/i.test(line));
  if (thisRow !== 1 || otherRow !== thisRow + 2 || configRow !== otherRow + 2 || commRow !== configRow + 2 ||
    normalized.length !== commRow + 2 || !/^State\s+Last Failure Reason\s+Date\/Time$/i.test(normalized[thisRow - 1])) return false;
  const local = /^This host\s*-\s*(primary|secondary)$/i.exec(normalized[thisRow])?.[1].toLowerCase();
  const peer = /^Other host\s*-\s*(primary|secondary)$/i.exec(normalized[otherRow])?.[1].toLowerCase();
  const activeRow = /^Active(?:\s|$)/i;
  const standbyRow = /^Standby Ready(?:\s|$)/i;
  return local === unit && peer !== undefined && peer !== unit &&
    (active ? activeRow : standbyRow).test(normalized[thisRow + 1]) &&
    (active ? standbyRow : activeRow).test(normalized[otherRow + 1]) &&
    /^Sync (?:Done|Skipped)(?:\s*-\s*standby)?$/i.test(normalized[configRow + 1]) &&
    /^Mac set$/i.test(normalized[commRow + 1]);
}

function isolatedAsa1010Interfaces(lines: string[], links: AsaHaLinks) {
  const interfaces = interfaceRows(lines);
  if (!interfaces) return false;
  const control = links.control.toLowerCase();
  const state = links.state?.toLowerCase();
  return ["Ethernet1/1", ...asa1010FactorySwitchPorts].every((port) => {
    const name = port.toLowerCase();
    const settings = interfaces.get(name)?.map((line) => line.toLowerCase());
    if (!settings) return false;
    const shutdown = settings.includes("shutdown");
    const switchport = settings.some((line) => switchportSetting.test(line));
    const routed = settings.includes("no switchport");
    if ((shutdown && settings.includes("no shutdown")) || (switchport && routed)) return false;

    if (name === control || name === state) {
      const role = name === control ? name === state ? "lan/state" : "lan" : "state";
      const description = `description ${role} failover interface`;
      // ASA can omit `no switchport` on a reserved failover link with its fixed description.
      return !shutdown && !switchport && (routed || settings.includes(description)) &&
        ![...interfaces.keys()].some((key) => key.startsWith(name + "."));
    }
    return shutdown || (!switchport && (routed || settings.some((line) => asa1010RoutedSetting.test(line))));
  });
}

export function readAsaHaStatus(text: string, device: DeviceCatalogEntry, links: AsaHaLinks): Readback<AsaHaStatus> {
  if (!selectedPorts(device, links)) return { error: "Chọn cổng failover và state link hợp lệ trong danh mục ASA." };
  const rows = transcript(text, asaHaStatusCommandsForDevice(device));
  if (!rows) return { error: "Dán đủ các lệnh kiểm tra từ cùng console ASA theo thứ tự, kèm prompt cuối." };
  if (!routedSingle(rows[4], rows[5])) return { error: "Kết quả sau ghép cần xác nhận ASA đang chạy routed và single context." };
  const serial = checkedSerial(rows[0], device);
  const pair = oneMatch(rows[1], pairSerialPattern);
  const mateSerial = pair?.[2].toUpperCase();
  const versions = oneMatch(rows[1], /^Version:\s*Ours\s+(\S+),\s*Mate\s+(\S+)$/i);
  if (!serial || pair?.[1].toUpperCase() !== serial || !mateSerial || !/\d/.test(mateSerial) || mateSerial === serial ||
    versions?.[1] !== device.version || versions[2] !== device.version) {
    return { error: "Đối chiếu lại serial và phiên bản của hai ASA trong kết quả failover." };
  }
  const unit = oneMatch(rows[1], /^Failover unit (primary|secondary)$/i)?.[1].toLowerCase() as Unit | undefined;
  const role = /^(primary|secondary)\s*-\s*(active|standby ready)$/i;
  const local = role.exec(oneMatch(rows[1], /^This host:\s*(.*)$/i)?.[1] ?? "");
  const peer = role.exec(oneMatch(rows[1], /^Other host:\s*(.*)$/i)?.[1] ?? "");
  const active = local?.[2].toLowerCase() === "active";
  if (!unit || local?.[1].toLowerCase() !== unit || !peer || peer[1].toLowerCase() === unit ||
    peer[2].toLowerCase() !== (active ? "standby ready" : "active") ||
    !failoverIs(rows[1], "on") || !syncState(rows[2], unit, active)) {
    return { error: "Hai ASA phải ở trạng thái Active và Standby Ready, với đồng bộ đã hoàn tất." };
  }
  if (!readyLinks(rows[1], links) || !observedIpMatches(rows[3], links)) {
    return { error: "Cổng hoặc địa chỉ của failover/state link đang chạy khác thiết kế hoặc đường nối chưa up." };
  }
  if (device.model === asa1010Model && !isolatedAsa1010Interfaces(rows[asaHaStatusCommands.length], links)) {
    return { error: "Đọc đủ Ethernet1/1–8 trên Firepower 1010. Cổng HA phải là firewall interface, các cổng switch phải shutdown." };
  }
  return { observation: { targetKey: asaHaObservationKey(device, links), serial, mateSerial, unit, active } };
}
