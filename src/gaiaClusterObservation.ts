import { parseGaiaIdentity } from "./identityGaia.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { gaiaModels, gaiaOs, gaiaVersion } from "./platforms/gaia.ts";
import { isUnicastIpv4, validHostname } from "./validator.ts";

export const gaiaClusterStatusCommands = ["show version all", "show asset system", "show cluster state", "show cluster statistics sync"] as const;

type AddressPair = { a: string; b: string };
type ClusterFailback = "active-up" | "primary-up";
export type GaiaClusterTarget = {
  clusterName: string;
  failback: ClusterFailback;
  nameA: string;
  nameB: string;
  syncPort: string;
  syncA: string;
  syncB: string;
  addresses?: readonly AddressPair[];
  fingerprint: string;
};
export type GaiaClusterStatus = {
  targetKey: string;
  serial: string;
  osBuild: string;
  localName: string;
  peerName: string;
  localAddress: string;
  peerAddress: string;
  active: boolean;
};
type StatusReadback = { observation: GaiaClusterStatus; error?: never } | { error: string; observation?: never };

const prompt = /^([a-z0-9][a-z0-9-]{0,23})>[ \t]*(.*)$/i;
const serialNumber = /^[a-z0-9][a-z0-9-]{4,30}[a-z0-9]$/i;
const osBuild = /^\d{1,8}$/;
const stateHeader = /^ID\s+Unique Address\s+Assigned Load\s+State\s+Name$/i;
const memberRow = /^([1-9]\d*)(?:\s+(\(local\)))?\s+(\S+)\s+(\d+)%\s+(ACTIVE|STANDBY)\s+(\S+)$/i;
const stateFooter = /^(?:Active PNOTEs|Last member state change event|Last cluster failover event|Cluster failover count):/i;

export function gaiaClusterStatusKey(device: DeviceCatalogEntry, target: GaiaClusterTarget): string {
  return JSON.stringify([device.vendor, device.os, device.model, device.version, device.build, device.hardwareRevision,
    target.clusterName, target.failback, target.nameA, target.nameB, target.syncPort, target.syncA, target.syncB,
    target.addresses?.map(({ a, b }) => [a, b]) ?? [], target.fingerprint]);
}

function addressPairs(target: GaiaClusterTarget): readonly AddressPair[] {
  return [{ a: target.syncA, b: target.syncB }, ...(target.addresses ?? [])];
}

function validTarget(device: DeviceCatalogEntry, target: GaiaClusterTarget) {
  return device.vendor === "checkpoint" && device.os === gaiaOs && device.version === gaiaVersion &&
    gaiaModels.some((model) => model === device.model) && [target.nameA, target.nameB].every(validHostname) &&
    target.nameA.toLowerCase() !== target.nameB.toLowerCase() && Boolean(target.fingerprint) &&
    (target.failback === "active-up" || target.failback === "primary-up") &&
    /^eth[1-8]$/.test(target.syncPort) && device.ports.some((port) => port.name === target.syncPort && port.physical && port.cliNameVerified !== false) &&
    addressPairs(target).every(({ a, b }) => isUnicastIpv4(a) && isUnicastIpv4(b) && a !== b);
}

function transcript(text: string) {
  if (text.length > 100_000) return;
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]|\p{Cf}|--[ \t]*more[ \t]*--/iu.test(clean)) return;
  const output: string[][] = [];
  let host: string | undefined;
  let complete = false;
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (complete || /^(?:CLINFR\d+\b|\[(?:Global|Local)\]|%\s*(?:error|invalid|incomplete|ambiguous)|error:|(?:syntax error|permission denied|invalid command)\b)/i.test(line)) return;
    const echo = prompt.exec(line);
    if (echo) {
      const localHost = echo[1].toLowerCase();
      if (host !== undefined && host !== localHost) return;
      host = localHost;
      const command = echo[2].replace(/[ \t]+/g, " ").toLowerCase();
      if (command === gaiaClusterStatusCommands[output.length]) output.push([]);
      else if (!command && output.length === gaiaClusterStatusCommands.length) complete = true;
      else return;
    } else if (output.length) {
      output[output.length - 1].push(line);
    } else {
      return;
    }
  }
  if (host && complete && output.every((section) => section.length)) return { host, output };
}

function stateRows(lines: readonly string[], target: GaiaClusterTarget) {
  const modes = lines.filter((line) => /^Cluster Mode:/i.test(line));
  const mode = /^Cluster Mode:\s*High Availability\s+\((Active Up|Primary Up)\)(?:\s+with IGMP Membership)?$/i.exec(modes[0] ?? "")?.[1];
  if (modes.length !== 1 || mode?.toLowerCase().replace(" ", "-") !== target.failback) return;
  const problems = lines.filter((line) => /^Active PNOTEs:/i.test(line));
  if (problems.length > 1 || (problems.length && !/^Active PNOTEs:\s*None$/i.test(problems[0]))) return;
  const header = lines.findIndex((line) => stateHeader.test(line));
  if (header < 0 || lines.findLastIndex((line) => stateHeader.test(line)) !== header) return;
  const footer = lines.findIndex((line, index) => index > header && stateFooter.test(line));
  const rows = lines.slice(header + 1, footer < 0 ? undefined : footer);
  if (rows.length !== 2 || (footer >= 0 && lines.slice(footer).some((line) => /^\d+\s+(?:\(local\)\s+)?\S+\s+\d+%\s/i.test(line)))) return;
  const first = memberRow.exec(rows[0]);
  const second = memberRow.exec(rows[1]);
  if (!first || !second || first[1] === second[1] || Boolean(first[2]) === Boolean(second[2])) return;
  if (target.failback === "primary-up" &&
    (first[6].toLowerCase() !== target.nameA.toLowerCase() || !(Number(first[1]) < Number(second[1])))) return;
  const lookup = (row: RegExpExecArray) => {
    const active = row[5].toUpperCase() === "ACTIVE";
    if (row[4] !== (active ? "100" : "0")) return;
    return { name: row[6].toLowerCase(), address: row[3], active };
  };
  const local = lookup(first[2] ? first : second);
  const peer = lookup(first[2] ? second : first);
  if (local && peer && local.active !== peer.active) return { local, peer };
}

function syncHealthy(lines: readonly string[], port: string) {
  const status = lines.filter((line) => /^Sync status:/i.test(line));
  const interfaces = lines.flatMap((line, index) => (/^Sync Interface:$/i.test(line) ? [index] : []));
  const name = /^Name\s*\.{2,}\s+(\S+)$/i.exec(lines[(interfaces[0] ?? -2) + 1] ?? "")?.[1];
  return status.length === 1 && /^Sync status:\s*OK$/i.test(status[0]) &&
    interfaces.length === 1 && name?.toLowerCase() === port;
}

export function readGaiaClusterStatus(text: string, device: DeviceCatalogEntry, target: GaiaClusterTarget): StatusReadback {
  if (!validTarget(device, target)) return { error: "Hoàn tất model, tên node và thiết kế Sync trước khi đọc trạng thái ClusterXL." };
  const capture = transcript(text);
  if (!capture) return { error: "Dán đủ bốn lệnh chỉ đọc theo thứ tự từ cùng console Gaia Clish, kèm prompt cuối." };
  const [version, asset, state, sync] = capture.output;
  const parsed = parseGaiaIdentity([...version, ...asset].join("\n"));
  const serials = asset.filter((line) => /^Serial Number:/i.test(line));
  const serial = /^Serial Number:\s*(\S+)$/i.exec(serials[0] ?? "")?.[1];
  const build = parsed && "identity" in parsed && parsed.identity.observedOsBuild;
  if (version.some((line) => /^Platform:/i.test(line)) || asset.some((line) => /^(?:Product version|OS build)\b/i.test(line)) ||
    !parsed || !("identity" in parsed) || parsed.identity.model !== device.model || parsed.identity.version !== device.version ||
    !build || !osBuild.test(build) || (device.build && device.build !== build) || serials.length !== 1 ||
    !serial || !serialNumber.test(serial) || !/\d/.test(serial)) {
    return { error: "Đối chiếu model, Gaia R82, OS build và serial từ console của gateway được chọn." };
  }
  const members = stateRows(state, target);
  if (!members) return { error: "Kết quả cần đúng chế độ High Availability, thứ tự ưu tiên theo thiết kế và một node ACTIVE, một node STANDBY với tải 100% và 0%." };
  const { local, peer } = members;
  const a = target.nameA.toLowerCase();
  const b = target.nameB.toLowerCase();
  const localIsA = local.name === a;
  if (capture.host !== local.name || (!localIsA && local.name !== b) || peer.name !== (localIsA ? b : a) ||
    !addressPairs(target).some(({ a, b }) => local.address === (localIsA ? a : b) && peer.address === (localIsA ? b : a))) {
    return { error: "Tên, prompt hoặc cặp địa chỉ trong bảng ClusterXL khác thiết kế. Đối chiếu hai node tại SmartConsole rồi đọc lại." };
  }
  if (!syncHealthy(sync, target.syncPort)) {
    return { error: "Đợi Sync status báo OK và đối chiếu tên Sync Interface đúng cổng đã chọn rồi đọc lại." };
  }
  return { observation: { targetKey: gaiaClusterStatusKey(device, target), serial: serial.toUpperCase(), osBuild: build,
    localName: localIsA ? target.nameA : target.nameB, peerName: localIsA ? target.nameB : target.nameA,
    localAddress: local.address, peerAddress: peer.address, active: local.active } };
}

export function gaiaClusterActive(a: GaiaClusterStatus | undefined, b: GaiaClusterStatus | undefined,
  device: DeviceCatalogEntry, target: GaiaClusterTarget): "a" | "b" | undefined {
  if (!a || !b || !validTarget(device, target)) return;
  const key = gaiaClusterStatusKey(device, target);
  if (a.targetKey !== key || b.targetKey !== key || ![a.serial, b.serial].every((serial) => serialNumber.test(serial) && /\d/.test(serial)) ||
    a.serial.toUpperCase() === b.serial.toUpperCase() || !osBuild.test(a.osBuild) || a.osBuild !== b.osBuild ||
    (device.build && device.build !== a.osBuild) ||
    a.localName !== target.nameA || a.peerName !== target.nameB || b.localName !== target.nameB || b.peerName !== target.nameA ||
    a.localAddress !== b.peerAddress || b.localAddress !== a.peerAddress ||
    !addressPairs(target).some((pair) => pair.a === a.localAddress && pair.b === b.localAddress) ||
    typeof a.active !== "boolean" || typeof b.active !== "boolean" || a.active === b.active) return;
  return a.active ? "a" : "b";
}
