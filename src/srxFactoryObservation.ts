import type { DeviceCatalogEntry } from "./model.ts";
import { integerInRange, validHostname } from "./validator.ts";

export type SrxFactoryTarget = {
  hostname: string;
  ports: readonly string[];
  aggregates: readonly string[];
  fingerprint: string;
};

type PortDisposition = "empty" | "factory-trust";
export type SrxFactoryObservation = {
  targetKey: string;
  ports: Readonly<Record<string, PortDisposition>>;
  aeCount: number;
};
export type SrxClusterFactoryObservation = SrxFactoryObservation & { serial: string; junos: string };
type Readback<T = SrxFactoryObservation> = { observation: T; error?: never } | { observation?: never; error: string };

const modelPorts: Record<string, number> = { SRX300: 6, SRX320: 6, SRX340: 14, SRX345: 14 };
const showVersion = "show version | no-more";
const clusterStatus = "show chassis cluster status";
const showAeCount = 'show configuration chassis aggregated-devices | display set | match "^set chassis aggregated-devices ethernet device-count " | no-more';
const showFactoryLan = 'show configuration | display set | match "^(set vlans vlan-trust (vlan-id|l3-interface) |set interfaces irb unit 0 family inet address |deactivate ((vlans|interfaces)$|(vlans vlan-trust|interfaces irb)( |$)))" | no-more';
const countEphemeral = 'show ephemeral-configuration instance default | except "^## " | count';
const showChassis = 'show chassis hardware | match "^Chassis " | no-more';
const vlanLeaf = "vlan members vlan-trust";
const accessLeaf = "interface-mode access";
const prompt = /^([a-z0-9][a-z0-9_.-]*(?:@[a-z0-9][a-z0-9_.-]*)?)>[ \t]*(.*)$/i;
const blockedOutput = /^(?:error:|warning:|syntax error\b|invalid command\b|permission denied\b|unknown command\b|\{(?:primary|secondary|master|backup|node)\b)/i;
const untrustedState = "(^((set|deactivate) (groups|logical-systems|interfaces interface-range|chassis cluster|system configuration-database ephemeral instance)( |$))|^deactivate chassis($| aggregated-devices( |$))|(^| )apply-groups(-except)?( |$)|ACCESS-DENIED|PERMISSION-DENIED)";

export function srxFactoryKey(device: DeviceCatalogEntry, target: SrxFactoryTarget): string {
  return JSON.stringify([device.vendor, device.os, device.model, device.version, device.build, device.hardwareRevision,
    target.hostname, [...target.ports].sort(), [...target.aggregates].sort(), target.fingerprint]);
}

function validNames(target: SrxFactoryTarget) {
  return target.ports.length >= 1 && target.ports.length <= 14 && target.aggregates.length <= 7 &&
    new Set(target.ports).size === target.ports.length && new Set(target.aggregates).size === target.aggregates.length &&
    target.ports.every((port) => /^ge-0\/0\/(?:[1-9]|1[0-4])(?![\s\S])/.test(port)) &&
    target.aggregates.every((name) => /^ae(?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-7])(?![\s\S])/.test(name));
}

function validTarget(device: DeviceCatalogEntry, target: SrxFactoryTarget) {
  const portMaximum = Object.hasOwn(modelPorts, device.model) ? modelPorts[device.model] : undefined;
  return device.vendor === "juniper" && device.os === "Junos OS SRX" && device.version === "24.4R2-S5" && device.build === "" &&
    portMaximum !== undefined && validHostname(target.hostname) && Boolean(target.fingerprint) && validNames(target) &&
    target.ports.every((port) => Number(port.slice(7)) <= portMaximum && device.ports.some((entry) =>
      entry.name === port && entry.physical && entry.cliNameVerified !== false));
}

export function srxFactoryCommands(target: SrxFactoryTarget): readonly string[] {
  if (!validNames(target)) return [];
  const eligible = `^set interfaces (${[...target.ports].sort().join("|")}) unit 0 family ethernet-switching (${vlanLeaf}|${accessLeaf})$`;
  const endpoints = [...target.ports, ...target.aggregates].sort().join("|");
  const reference = `(^|[^A-Za-z0-9_./-])(${endpoints})([.][0-9]+)?([^A-Za-z0-9_./-]|$)`;
  return [showVersion, clusterStatus,
    `show configuration interfaces | display set | match "${eligible}" | no-more`,
    `show configuration | display set | except "${eligible}" | match "(${untrustedState}|${reference})" | count`,
    showAeCount, showFactoryLan, countEphemeral];
}

export function srxClusterFactoryCommands(target: SrxFactoryTarget): readonly string[] {
  const commands = srxFactoryCommands(target);
  return commands.length ? [...commands, showChassis] : commands;
}

function transcript(text: string, commands: readonly string[]) {
  if (text.length > 100_000) return;
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|-{2,}\(?[ \t]*more\)?[ \t]*-{2,}/iu.test(clean)) return;
  const output: string[][] = [];
  let consoleName: string | undefined;
  let complete = false;
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (complete || (blockedOutput.test(line) &&
      !(output.length === 2 && /^error: Chassis cluster is not enabled\.$/i.test(line)))) return;
    const echo = prompt.exec(line);
    if (echo) {
      const local = echo[1].toLowerCase();
      if (consoleName !== undefined && consoleName !== local) return;
      consoleName = local;
      if (echo[2] === commands[output.length]) output.push([]);
      else if (!echo[2] && output.length === commands.length) complete = true;
      else return;
    } else if (output.length) {
      output[output.length - 1].push(line);
    } else {
      return;
    }
  }
  if (consoleName && complete) return { consoleName, output };
}

function currentPorts(lines: readonly string[], target: SrxFactoryTarget): Readonly<Record<string, PortDisposition>> | undefined {
  const leaves = new Map(target.ports.map((port) => [port, new Set<string>()]));
  for (const line of lines) {
    const match = /^set interfaces (\S+) unit 0 family ethernet-switching (vlan members vlan-trust|interface-mode access)$/.exec(line);
    if (!match) return;
    const configured = leaves.get(match[1]);
    if (!configured || configured.has(match[2])) return;
    configured.add(match[2]);
  }
  if ([...leaves.values()].some((configured) => configured.size && !configured.has(vlanLeaf))) return;
  return Object.fromEntries([...leaves].map(([port, configured]) => [port, configured.size ? "factory-trust" : "empty"]));
}

function factoryLanMatches(lines: readonly string[], model: string) {
  const lanOctet = model === "SRX300" || model === "SRX320" ? "1" : "2";
  const expected = new Set([
    "set vlans vlan-trust vlan-id 3",
    "set vlans vlan-trust l3-interface irb.0",
    `set interfaces irb unit 0 family inet address 192.168.${lanOctet}.1/24`,
  ]);
  return lines.length === expected.size && lines.every((line) => expected.delete(line));
}

function readObservation(text: string, device: DeviceCatalogEntry, target: SrxFactoryTarget, commands: readonly string[]):
  Readback<{ factory: SrxFactoryObservation; junos: string; chassis?: readonly string[] }> {
  if (!validTarget(device, target)) return { error: "Chọn đúng profile SRX và hoàn tất thiết kế cổng trước khi đọc console." };
  const captured = transcript(text, commands);
  if (!captured) return { error: "Dán đủ nhóm lệnh chỉ đọc theo thứ tự từ cùng console SRX, kèm dấu nhắc cuối và bỏ phân trang." };
  const [identity, clustering, configured, references, count, factoryLan, ephemeral, chassis] = captured.output;
  const model = identity.filter((line) => /^Model:/i.test(line));
  const version = identity.filter((line) => /^Junos:/i.test(line));
  const hostname = identity.filter((line) => /^Hostname:/i.test(line));
  const consoleHost = captured.consoleName.split("@")[1];
  const junos = /^Junos:\s*(24\.4R2-S5(?:\.\d+)?)$/i.exec(version[0] ?? "")?.[1];
  if (model.length !== 1 || /^Model:\s*(\S+)$/i.exec(model[0])?.[1].toUpperCase() !== device.model ||
    version.length !== 1 || !junos || hostname.length > 1 ||
    (consoleHost && hostname[0] && /^Hostname:\s*(\S+)$/i.exec(hostname[0])?.[1].toLowerCase() !== consoleHost)) {
    return { error: "Đối chiếu model, hostname console và Junos OS 24.4R2-S5 trên chính thiết bị đích." };
  }
  if (clustering.length !== 1 || !/^error: Chassis cluster is not enabled\.$/i.test(clustering[0])) {
    return { error: "Thiết bị phải báo Chassis cluster is not enabled. Chọn quy trình phù hợp nếu SRX đang ghép cặp." };
  }
  if (references.length !== 1 || !/^Count:\s+0 lines?$/i.test(references[0])) {
    return { error: "Còn cấu hình cổng, AE hoặc thiết lập khác ngoài mẫu factory. Đối chiếu tham chiếu, cấu hình kế thừa và ephemeral instance trước khi dùng CLI tự sinh." };
  }
  if (ephemeral.length !== 1 || !/^Count:\s+0 lines?$/i.test(ephemeral[0])) {
    return { error: "Cần đối chiếu ephemeral instance mặc định đang trống trước khi dùng CLI mạng của SRX mới." };
  }
  const ports = currentPorts(configured, target);
  if (!ports) return { error: "Cổng đã chọn cần để trống hoặc có đúng cấu hình vlan-trust trực tiếp từ xuất xưởng." };
  if (Object.values(ports).includes("factory-trust") && !factoryLanMatches(factoryLan, device.model)) {
    return { error: "Đối chiếu vlan-trust ID 3 và địa chỉ irb.0 xuất xưởng của đúng model trước khi tháo cổng." };
  }
  const rawCount = count.length ? /^set chassis aggregated-devices ethernet device-count (\d+)$/.exec(count[0])?.[1] : "0";
  if (count.length > 1 || rawCount === undefined || !integerInRange(rawCount, 0, 128)) {
    return { error: "Đọc lại giá trị device-count của Ethernet AE từ console." };
  }
  return { observation: {
    factory: { targetKey: srxFactoryKey(device, target), ports, aeCount: Number(rawCount) },
    junos: junos.toUpperCase(), chassis,
  } };
}

export function readSrxFactoryObservation(text: string, device: DeviceCatalogEntry, target: SrxFactoryTarget): Readback {
  const result = readObservation(text, device, target, srxFactoryCommands(target));
  return result.observation ? { observation: result.observation.factory } : { error: result.error };
}

export function readSrxClusterFactoryObservation(text: string, device: DeviceCatalogEntry, target: SrxFactoryTarget):
  Readback<SrxClusterFactoryObservation> {
  const result = readObservation(text, device, target, srxClusterFactoryCommands(target));
  if (!result.observation) return { error: result.error };
  const { factory, junos, chassis } = result.observation;
  const row = chassis?.length === 1 ? /^Chassis[ \t]+([A-Z0-9]{6,32})[ \t]+(SRX[0-9]+)$/i.exec(chassis[0]) : null;
  const serial = row?.[1].toUpperCase();
  if (row?.[2].toUpperCase() !== device.model || !serial || !/[A-Z]/.test(serial) || !/[0-9]/.test(serial)) {
    return { error: "Dán đúng một dòng Chassis chứa serial và model khớp từ cùng console SRX." };
  }
  return { observation: { ...factory, serial, junos } };
}
