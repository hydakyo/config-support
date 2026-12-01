import { parseCiscoIdentity } from "./identityCisco.ts";
import type { DeviceCatalogEntry } from "./model.ts";
import { sanFosOs } from "./platforms/sanFos.ts";
import { isMds9132t, isMds9132tExpansionPort, isMdsMultiservice, mds9132t, sanMdsOs } from "./platforms/sanMds.ts";

export type SanPortLicenseState = "assigned" | "unassigned" | "ineligible";
type LicenseTable = {
  states: ReadonlyMap<string, SanPortLicenseState>;
  verifiedMds9132t?: true;
  verifiedMdsMultiservice?: true;
  chassisSerial?: string;
};
type LicenseReadback = LicenseTable | { error: string };
export type SanPortLicenseObservation = LicenseTable & { targetKey: string };

export const mdsBoundLicenseCommands = ["show version", "show inventory", "show port-license"] as const;
export const mds9132tLicenseCommands = mdsBoundLicenseCommands;
export const mdsLicenseChassisConflictMessage = "A và B đang có cùng serial chassis. Đọc lại đúng console của từng switch trước khi mở cổng FC.";

const maxLength = 32_000;
const fosPrompt = /^([\w.-]+:(?:(?:FID|AD)\d+:)?[\w.-]+(?:#?>|#))\s*(.*)$/i;
const mdsPrompt = /^([\w.-]+[#>])\s*(.*)$/;
const clippedOutput = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]|--\s*more\s*--|^\s*(?:\.\.\.|…|%.*(?:error|invalid|ambiguous|incomplete|denied))\s*$/im;
const separator = /^-{3,}$/;

export function sanPortLicenseCommand(os: string | undefined): string {
  return os === sanFosOs ? "license --show -port" : os === sanMdsOs ? "show port-license" : "";
}

function printedCommand(line: string) {
  return line.toLowerCase().replace(/\s+/g, " ");
}

function singleCapture(text: string, command: string, prompt: RegExp, expectedHostname?: string) {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  const first = prompt.exec(lines[0] ?? "");
  const last = prompt.exec(lines.at(-1) ?? "");
  if (first && printedCommand(first[2]) !== command) return;
  if (last && (last[2] || (first && first[1].toLowerCase() !== last[1].toLowerCase()))) return;
  if (expectedHostname !== undefined) {
    const hostname = first?.[1].split(":")[0].replace(/[>#]$/, "").toLowerCase();
    if (!expectedHostname.trim()) return { error: "Nhập hostname của fabric trước khi đọc bảng giấy phép." };
    if (!first || !last || hostname !== expectedHostname.trim().toLowerCase() || /:AD\d+:/i.test(first[1])) {
      return { error: `Giữ dòng lệnh và dấu nhắc cuối từ console ${expectedHostname} của fabric.` };
    }
  }
  const startsWithCommand = first !== null || printedCommand(lines[0] ?? "") === command;
  const body = lines.slice(startsWithCommand ? 1 : 0, last ? -1 : undefined);
  if (body.some((line) => prompt.test(line) || printedCommand(line) === command)) return;
  return { body };
}

export function sanPortLicenseTargetKey(device: DeviceCatalogEntry, hostname: string) {
  return JSON.stringify([device.vendor, device.model, device.os, device.version, device.build, device.hardwareRevision,
    hostname.trim().toLowerCase()]);
}

export function sanPortLicenseStates(observation: SanPortLicenseObservation | undefined, device: DeviceCatalogEntry, hostname: string) {
  if (observation?.targetKey === sanPortLicenseTargetKey(device, hostname)) return observation.states;
}

export function conflictingMdsLicenseChassis(observations: Partial<Record<'A' | 'B', SanPortLicenseObservation>> | undefined,
  device: DeviceCatalogEntry, hostnameA: string, hostnameB: string) {
  const a = observations?.A;
  const b = observations?.B;
  return Boolean(a?.chassisSerial && a.chassisSerial === b?.chassisSerial &&
    sanPortLicenseStates(a, device, hostnameA) && sanPortLicenseStates(b, device, hostnameB));
}

export function mergeSanPortLicenseObservation(previous: SanPortLicenseObservation | undefined, next: SanPortLicenseObservation) {
  if (previous?.targetKey !== next.targetKey) return next;
  // A later table that omits a port cannot clear an explicit negative state.
  const states = new Map(next.states);
  for (const [name, state] of previous.states) {
    if (state !== "assigned" && !states.has(name)) states.set(name, state);
  }
  // A masked re-read does not resolve a previously identified chassis conflict.
  const chassisSerial = next.chassisSerial ?? previous.chassisSerial;
  return { ...next, states, ...(chassisSerial ? { chassisSerial } : {}) };
}

export function invalidateMds9132tExpansion(observation: SanPortLicenseObservation): SanPortLicenseObservation {
  // Withdraw positive expansion evidence without losing explicit unlicensed port states.
  return { targetKey: observation.targetKey, states: new Map([...observation.states].filter(([port, state]) =>
    !isMds9132tExpansionPort(port) || state !== "assigned")) };
}

function readBoundMdsLicense(text: string, device: DeviceCatalogEntry, hostname: string): LicenseReadback {
  const expected = hostname.trim().toLowerCase();
  const captureError = { error: `Dán đủ show version, show inventory và show port-license từ cùng console ${hostname} của fabric.` };
  if (!expected || text.length > maxLength || clippedOutput.test(text)) return captureError;
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean);
  const prompts = lines.flatMap((line, index) => {
    const match = mdsPrompt.exec(line);
    return match ? [{ hostname: match[1].slice(0, -1).toLowerCase(), command: printedCommand(match[2]), index }] : [];
  });
  if (prompts.length !== 4 || prompts[0].index !== 0 || prompts[3].index !== lines.length - 1 ||
      prompts.some((prompt, index) => prompt.hostname !== expected || prompt.command !== (mdsBoundLicenseCommands[index] ?? ""))) return captureError;

  const licenseStart = prompts[2].index;
  const detected = parseCiscoIdentity([...lines.slice(0, licenseStart), lines[prompts[3].index]].join("\n"));
  const identity = detected && "identity" in detected ? detected.identity : undefined;
  if (identity?.os !== sanMdsOs || identity.model !== device.model || identity.version !== device.version) {
    return { error: `PID chassis hoặc NX-OS trong kết quả khác profile ${device.model} · ${device.version}.` };
  }
  const names = lines.slice(1, prompts[1].index).filter((line) => /^Device name\s*:/i.test(line));
  const deviceName = names[0]?.match(/^Device name\s*:\s*([\w.-]+)$/i)?.[1].toLowerCase();
  if (names.length && (names.length !== 1 || deviceName !== expected)) {
    return { error: `Device name trong show version cần khớp hostname ${hostname} của fabric.` };
  }
  const result = readSanPortLicense(lines.slice(licenseStart).join("\n"), sanMdsOs, hostname);
  if ("error" in result) return result;
  const inventory = lines.slice(prompts[1].index + 1, licenseStart);
  const chassis = inventory.findIndex((line) => /^NAME:\s*"Chassis"\s*,\s*DESCR:/i.test(line));
  const chassisSerial = inventory[chassis + 1]?.match(/,\s*SN:\s*([A-Z]{3}\d{4}[A-Z\d]{4})\s*$/i)?.[1].toUpperCase();
  return chassisSerial ? { ...result, chassisSerial } : result;
}

export function readMds9132tExpansion(text: string, device: DeviceCatalogEntry, hostname: string): LicenseReadback {
  if (!isMds9132t(device)) return { error: `Chọn profile ${mds9132t.model} để đối chiếu license mở rộng.` };
  const result = readBoundMdsLicense(text, device, hostname);
  if ("error" in result) return result;
  if (result.states.size !== mds9132t.fullPorts || !device.ports.every(({ name }) => result.states.has(name))) {
    return { error: `Chưa thấy đủ fc1/1–32 trong show port-license. Kiểm tra module ${mds9132t.module} và dán lại toàn bộ bảng.` };
  }
  return { states: result.states, verifiedMds9132t: true };
}

export function readMdsMultiserviceLicense(text: string, device: DeviceCatalogEntry, hostname: string): LicenseReadback {
  if (!isMdsMultiservice(device)) return { error: "Chọn profile Cisco MDS 9220i hoặc 9250i để đối chiếu license FC." };
  const result = readBoundMdsLicense(text, device, hostname);
  if ("error" in result) return result;
  if (result.states.size !== device.ports.length || !device.ports.every(({ name }) => result.states.has(name))) {
    return { error: `Cần đủ bảng ${device.ports.length} cổng FC của ${device.model}. Dán lại toàn bộ kết quả show port-license.` };
  }
  return { ...result, verifiedMdsMultiservice: true };
}

const mdsAvailable = /^Available (?:FC )?port activation licenses are \d+$/i;
const mdsIpsAvailable = /^Available IPS port activation licenses are \d+$/i;
const mdsHeader = /^Interface\s+Cookie\s+Port Activation License$/i;
const mdsRow = /^(fc[1-9]\d{0,2}\/[1-9]\d{0,2}|fcip\d+|IPStorage[1-9]\d*\/[1-9]\d*)\s+\d+\s+(acquired|eligible|ineligible)$/i;
const mdsStates = { acquired: "assigned", eligible: "unassigned", ineligible: "ineligible" } as const;

function readMds(lines: readonly string[]) {
  const header = lines.findIndex((line) => mdsHeader.test(line));
  if (header < 0) return;
  if (lines.slice(0, header).some((line) => !separator.test(line) && !mdsAvailable.test(line) && !mdsIpsAvailable.test(line))) return;
  if (lines.slice(0, header).filter((line) => mdsAvailable.test(line)).length > 1) return;

  const states = new Map<string, SanPortLicenseState>();
  const names = new Set<string>();
  const rows = lines.slice(header + 1);
  if (separator.test(rows[0] ?? "")) rows.shift();
  if (separator.test(rows.at(-1) ?? "")) rows.pop();
  for (const line of rows) {
    const row = mdsRow.exec(line);
    if (!row) return;
    const name = row[1].toLowerCase();
    if (names.has(name)) return;
    names.add(name);
    // Only physical FC interfaces are used by the wizard.
    if (/^fc\d/.test(name)) states.set(name, mdsStates[row[2].toLowerCase() as keyof typeof mdsStates]);
  }
  if (states.size > 0) return states;
}

const fosAvailable = /^\d+\s+(?:(SFP(?:-DD)?|QSFP)-based )?ports are available in this switch$/i;
const fosAssignment = /^(?:(SFP(?:-DD)?|QSFP)-based )?ports assigned to (?:the )?(base switch (?:allowance|license)|(?:Double Density |Q-Flex )?Ports on Demand license|full POD license):(?:\s*(.+))?$/i;
const fosUnassigned = /^(?:(SFP(?:-DD)?|QSFP)-based )?ports (?:that are not assigned|not assigned to a license):(?:\s*(.+))?$/i;
const fosList = /^(?:0|[1-9]\d{0,3})\*?(?:\s*,\s*(?:0|[1-9]\d{0,3})\*?)*$/;
const fosSummaries = [
  /^(?:Dynamic|Static) POD method is in use$/i,
  /^(?:No )?(?:Full POD|(?:Double Density |Q-Flex )?Ports on Demand) license is (?:not )?installed$/i,
  /^\d+\s+(?:(?:SFP(?:-DD)?|QSFP)-based )?(?:ports are assigned to .+|port assignments are provisioned .+)$/i,
  /^\d+\s+license reservations? (?:is|are) still available for use by unassigned ports$/i,
  /^\d+\s+license assignments? (?:is|are) held by offline ports \(indicated by \*\)$/i,
];
const noPorts = /^none$/i;

function readFos(lines: readonly string[]) {
  const states = new Map<string, SanPortLicenseState>();
  const groups = new Set<string>();
  const availability = new Set<string>();
  const assignedMedia = new Set<string>();
  const unassignedMedia = new Set<string>();
  let group: { state: "assigned" | "unassigned"; listing?: "ports" | "none" } | undefined;

  function addList(line: string): boolean {
    if (!group || group.listing === "none") return false;
    if (noPorts.test(line)) {
      if (group.listing) return false;
      group.listing = "none";
      return true;
    }
    if (!fosList.test(line)) return false;
    for (const item of line.split(",")) {
      // Fabric OS marks an offline port with "*", which does not release its assignment.
      const name = item.trim().replace(/\*$/, "");
      if (states.has(name)) return false;
      states.set(name, group.state);
    }
    group.listing = "ports";
    return true;
  }

  for (const line of lines) {
    if (fosList.test(line) || noPorts.test(line)) {
      if (!addList(line)) return;
      continue;
    }
    if (group && !group.listing) return;
    group = undefined;
    const assigned = fosAssignment.exec(line);
    const unassigned = fosUnassigned.exec(line);
    if (assigned || unassigned) {
      const media = (assigned?.[1] ?? unassigned?.[1] ?? "").toLowerCase();
      const label = assigned?.[2].toLowerCase() ?? "unassigned";
      const key = [media, label].join("/");
      if (groups.has(key)) return;
      groups.add(key);
      (assigned ? assignedMedia : unassignedMedia).add(media);
      group = { state: assigned ? "assigned" : "unassigned" };
      const inline = assigned?.[3] ?? unassigned?.[2];
      if (inline && !addList(inline)) return;
      continue;
    }
    const available = fosAvailable.exec(line);
    if (available) {
      const media = (available[1] ?? "").toLowerCase();
      if (availability.has(media)) return;
      availability.add(media);
    } else if (!fosSummaries.some((pattern) => pattern.test(line))) return;
  }

  if (group && !group.listing) return;
  if (!availability.size || !assignedMedia.size || !states.size ||
    [...assignedMedia].some((media) => !unassignedMedia.has(media))) return;
  return states;
}

export function readSanPortLicense(text: string, os: string | undefined, expectedHostname?: string): LicenseReadback {
  const command = sanPortLicenseCommand(os);
  if (!command) return { error: "Chọn profile SAN Fabric OS hoặc Cisco MDS để đối chiếu license." };
  if (text.length > maxLength || clippedOutput.test(text)) {
    return { error: `Dán lại kết quả đầy đủ từ ${command}. Bỏ lọc, phân trang và ký tự điều khiển.` };
  }
  const fos = os === sanFosOs;
  const capture = singleCapture(text, command, fos ? fosPrompt : mdsPrompt, expectedHostname);
  if (capture?.error !== undefined) return { error: capture.error };
  const body = capture?.body;
  const states = body && (fos ? readFos(body) : readMds(body));
  if (!states) {
    return { error: `Chưa đọc được bảng cổng. Dán đầy đủ kết quả ${command} từ một switch.` };
  }
  return { states };
}
