import { catalyst1300StackProfile } from "./catalyst1300Catalog.ts";

type Member = 1 | 2;
type StackPort = "te3" | "te4";
type StackTopology = "ring" | "chain";

interface Catalyst1300Target {
  model: string;
  version: string;
  hostname: string;
}
export interface Catalyst1300Observation extends Catalyst1300Target {
  activeMember: Member;
  standbyMember: Member;
}

export const catalyst1300Commands = [
  "show stack",
  "show stack links details",
  "show system",
  "show software versions unit 1",
  "show software versions unit 2",
] as const;

export const catalyst1300ObservationMaxLength = 24_000;

const captureHelp = "Dán đủ năm lệnh theo thứ tự, kèm prompt # của cùng một console. Bỏ lọc output và tắt phân trang.";
const prompt = /^([a-z0-9][a-z0-9.-]{0,63})# *(.*)$/i;
const anyPrompt = /^[\w.-]*(?:\([^\s#>]+\))*[>#]/;
const separator = /^-+(?: -+)*$/;
const topologyLine = /^Topology is (Ring|Chain)$/i;
const unitHeader = /^Unit Id MAC Address Role Network Port Type Uplink Port Type$/i;
const wrappedUnitHeader = /^Unit Id MAC Address Role Network Uplink$/i;
const linkHeader = /^Unit Id Link Status Speed Neighbor Unit Id Neighbor Link Neighbor Mac Address$/i;
const wrappedLinkHeader = /^Unit Id Link Status Speed Neighbor Neighbor Neighbor$/i;
const modelHeader = /^Unit Type$/i;
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/;

function member(value: string): Member | undefined {
  if (value === "1") return 1;
  if (value === "2") return 2;
}

function stackPort(value: string): StackPort | undefined {
  if (value === "te3" || value === "te4") return value;
}

function topology(line: string): StackTopology | undefined {
  const mode = topologyLine.exec(line)?.[1]?.toLowerCase();
  if (mode === "ring" || mode === "chain") return mode;
}

function validMac(mac: string): boolean {
  return macPattern.test(mac) && mac !== "00:00:00:00:00:00" && Number.parseInt(mac.slice(0, 2), 16) % 2 === 0;
}

function readSections(text: string): { hostname: string; sections: string[][] } | { error: string } {
  if (text.length > catalyst1300ObservationMaxLength) {
    return { error: `Output dài hơn ${catalyst1300ObservationMaxLength} ký tự. ${captureHelp}` };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[^\t\n\x20-\x7e]|-- *More *--|\||^\s*%/im.test(normalized)) return { error: captureHelp };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean);
  const sections: string[][] = [];
  let hostname: string | undefined;
  for (const [index, line] of lines.entries()) {
    const match = prompt.exec(line);
    if (match) {
      const actualHost = match[1].toLowerCase();
      if (hostname && hostname !== actualHost) return { error: captureHelp };
      hostname ??= actualHost;
      const command = match[2].toLowerCase();
      if (!command && index === lines.length - 1) break;
      if (command !== catalyst1300Commands[sections.length]) return { error: captureHelp };
      sections.push([]);
      continue;
    }
    const current = sections.at(-1);
    if (!current || anyPrompt.test(line) || /^show\s+/i.test(line)) return { error: captureHelp };
    current.push(line);
  }
  if (!hostname || sections.length !== catalyst1300Commands.length || sections.some((section) => !section.length)) {
    return { error: captureHelp };
  }
  return { hostname, sections };
}

function readMembers(lines: string[]): {
  activeMember: Member;
  standbyMember: Member;
  macs: Map<Member, string>;
  stackTopology: StackTopology;
} | { error: string } {
  const tableError = "Thiếu bảng đầy đủ của `show stack`. Stack cần đúng hai unit 1 và 2.";
  const stackTopology = topology(lines[0]);
  if (!stackTopology) return { error: tableError };
  let header = /^Units stack mode: (?:Native|Hybrid)$/i.test(lines[1] ?? "") ? 2 : 1;
  if (wrappedUnitHeader.test(lines[header] ?? "") && /^Port Port$/i.test(lines[header + 1] ?? "") &&
    /^Type Type$/i.test(lines[header + 2] ?? "")) {
    header += 3;
  } else if (unitHeader.test(lines[header] ?? "")) {
    header += 1;
  } else {
    return { error: tableError };
  }
  if (!separator.test(lines[header] ?? "") || lines.length !== header + 3) return { error: tableError };

  const macs = new Map<Member, string>();
  let activeMember: Member | undefined;
  let standbyMember: Member | undefined;
  for (const row of lines.slice(header + 1)) {
    const match = /^(\d+) (\S+) (\S+) gi te$/i.exec(row);
    if (!match) return { error: tableError };
    const id = member(match[1]);
    const mac = match[2].toLowerCase();
    const role = match[3].toLowerCase();
    if (!id || macs.has(id) || !validMac(mac) || [...macs.values()].includes(mac)) return { error: tableError };
    macs.set(id, mac);
    if (role === "active" && !activeMember) activeMember = id;
    else if (role === "standby" && !standbyMember) standbyMember = id;
    else return { error: "Bảng `show stack` cần một unit Active và một unit Standby." };
  }
  if (!activeMember || !standbyMember) return { error: "Bảng `show stack` cần một unit Active và một unit Standby." };
  return { activeMember, standbyMember, macs, stackTopology };
}

function linkError(lines: string[], macs: Map<Member, string>, stackTopology: StackTopology, expectedSpeed: "10G" | "25G"): string | undefined {
  const tableError = "Dán đầy đủ bảng `show stack links details` với cả bốn đầu cáp te3/te4 của hai unit.";
  const rows = [...lines];
  const statedTopology = /^Topology is /i;
  if (statedTopology.test(rows[0] ?? "") && topology(rows.shift()!) !== stackTopology) {
    return "Topology trong `show stack links details` cần khớp với `show stack`.";
  }
  if (statedTopology.test(rows.at(-1) ?? "") && topology(rows.pop()!) !== stackTopology) {
    return "Topology trong `show stack links details` cần khớp với `show stack`.";
  }
  const title = rows.shift() ?? "";
  if (wrappedLinkHeader.test(title) && /^Unit Id Link Mac Address$/i.test(rows[0] ?? "")) {
    rows.shift();
  } else if (!linkHeader.test(title)) {
    return tableError;
  }
  if (!separator.test(rows.shift() ?? "") || rows.length !== 4) return tableError;

  const endpoints = new Map<string, string>();
  for (const row of rows) {
    const match = /^(\d+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+)$/i.exec(row.toLowerCase());
    if (!match) return tableError;
    const [, unit, local, status, speed, neighbor, remote, remoteMac] = match;
    const id = member(unit);
    const ownPort = stackPort(local);
    const peerId = member(neighbor);
    const peerPort = stackPort(remote);
    if (!id || !ownPort || endpoints.has(`${id}/${ownPort}`)) return tableError;
    if (status !== "active" || speed !== expectedSpeed.toLowerCase()) {
      return `Cổng stack ${ownPort} của unit ${id} cần Active ở ${expectedSpeed}. Kiểm tra hai cáp stack.`;
    }
    if (!peerId || peerId === id || !peerPort || macs.get(peerId) !== remoteMac) {
      return `Kiểm tra cổng stack ${ownPort} của unit ${id}. Unit, cổng và MAC đầu đối diện phải khớp với cùng một cặp switch.`;
    }
    endpoints.set(`${id}/${ownPort}`, `${peerId}/${peerPort}`);
  }
  for (const [local, neighbor] of endpoints) {
    if (endpoints.get(neighbor) !== local) return "Ánh xạ hai đầu cáp te3/te4 trong bảng chưa khớp chiều đi và chiều về.";
  }
}

function modelError(lines: string[], model: string): string | undefined {
  const header = lines.findIndex((line) => modelHeader.test(line));
  const tableError = "Bảng Unit/Type trong `show system` cần đúng hai dòng cho unit 1 và 2.";
  if (header < 0 || header !== lines.findLastIndex((line) => modelHeader.test(line)) ||
    !separator.test(lines[header + 1] ?? "")) return tableError;

  const units = new Set<Member>();
  const rows = lines.slice(header + 2);
  for (const row of rows) {
    if (!/^\d+\s/.test(row)) break;
    const match = /^(\d+) ([a-z0-9-]+)$/i.exec(row);
    if (!match) return tableError;
    const id = member(match[1]);
    if (!id || units.has(id)) return tableError;
    if (match[2].toUpperCase() !== model) return `Unit ${id} trong show system cần đúng model ${model} đã chọn.`;
    units.add(id);
  }
  if (units.size !== 2 || rows.slice(units.size).some((row) => /^\d+ +C1300/i.test(row))) return tableError;
}

function versionError(lines: string[], unit: Member, version: string): string | undefined {
  const versions = lines.filter((line) => /^Active-image version\s*:/i.test(line));
  const observed = /^Active-image version\s*:\s*(\d+\.\d+\.\d+\.\d+)$/i.exec(versions[0] ?? "")?.[1];
  const statedUnits = lines.flatMap((line) => {
    const match = /^Unit(?: +ID\s*:\s*| +)(\d+)(?:$|\s|:)/i.exec(line);
    return match ? [match[1]] : [];
  });
  if (versions.length !== 1 || !observed || statedUnits.some((value) => member(value) !== unit)) {
    return `Dán đúng bảng show software versions unit ${unit} có mục Active-image version cho unit ${unit}.`;
  }
  if (observed !== version) return `Unit ${unit} cần chạy firmware ${version} đã chọn.`;
  const nextBoot = lines.filter((line) => /^In-active-image version\s*:.*\(active after reboot\)$/i.test(line));
  if (nextBoot.some((line) => /^In-active-image version\s*:\s*(\d+\.\d+\.\d+\.\d+) \(active after reboot\)$/i.exec(line)?.[1] !== version)) {
    return `Unit ${unit} đang chọn image khác firmware ${version} cho lần khởi động tiếp theo. Kiểm tra show bootvar và đọc lại trạng thái.`;
  }
}

export function readCatalyst1300Observation(text: string, target: Catalyst1300Target): Catalyst1300Observation | { error: string } {
  const model = target.model.toUpperCase();
  const profile = catalyst1300StackProfile(model, target.version);
  if (!profile) {
    return { error: "Chọn đúng model và firmware Catalyst 1300 hoặc 1300X được hỗ trợ." };
  }
  const capture = readSections(text);
  if ("error" in capture) return capture;
  const { hostname, sections: [stack, links, system, unit1, unit2] } = capture;
  if (hostname !== target.hostname.toLowerCase() && !/^switch[0-9a-f]{6}$/.test(hostname)) {
    return { error: `Dùng console có tên mặc định dạng switchXXXXXX hoặc hostname ${target.hostname} đã chọn.` };
  }

  const observation = readMembers(stack);
  if ("error" in observation) return observation;
  const { activeMember, standbyMember, macs, stackTopology } = observation;
  const error = linkError(links, macs, stackTopology, profile.speed) ?? modelError(system, model) ??
    versionError(unit1, 1, target.version) ?? versionError(unit2, 2, target.version);
  return error ? { error } : { model, version: target.version, hostname, activeMember, standbyMember };
}
