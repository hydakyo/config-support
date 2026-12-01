import { catalyst1000SimProfile } from "./catalyst1000Catalog.ts";
import type { DeviceCatalogEntry } from "./model.ts";

export const catalyst1000Commands = ["show switch detail", "show switch hstack-ports", "show version"] as const;
export const catalyst1000ObservationMaxLength = 48_000;

export interface Catalyst1000Observation {
  activeMember: 1 | 2;
  hostname: string;
  model: string;
  version: string;
}

const separator = /^(?:-+ )*-+$/;
const roleHeader = /^Switch# Role Mac Address Priority Version State$/i;
const ringHeader = /^Switch# Port 1 Port 2 Port 1 Port 2$/i;
const statusHeader = /^(Te|Gi) Ports Stack Port Operational Status Next Reload Status Media Type$/i;
const versionHeader = /^Switch Ports Model SW Version SW Image$/i;

export function readCatalyst1000Observation(text: string, device: DeviceCatalogEntry, hostname: string):
  Catalyst1000Observation | { error: string } {
  const profile = catalyst1000SimProfile(device);
  if (!profile) return { error: "Kiểm tra model Catalyst 1000 và phiên bản IOS đã chọn." };
  const fullOutput = "Dán đủ ba lệnh của Single IP Management theo thứ tự, kèm prompt từ cùng console.";
  const normalized = text.replace(/\r\n/g, "\n");
  if (text.length > catalyst1000ObservationMaxLength || /[^\t\n\x20-\x7e\u00a0]|-- *More *--|^\s*%/im.test(normalized)) {
    return { error: fullOutput };
  }
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const sections: string[][] = [];
  let consoleName = "";
  for (const [index, line] of lines.entries()) {
    const prompt = roleHeader.test(line) || ringHeader.test(line) ? undefined : /^([A-Za-z0-9-]+) *# *(.*)$/.exec(line);
    if (prompt) {
      const name = prompt[1].toLowerCase();
      if (consoleName && name !== consoleName) return { error: fullOutput };
      consoleName = name;
      if (!prompt[2] && index === lines.length - 1) break;
      if (prompt[2].toLowerCase() !== catalyst1000Commands[sections.length]) return { error: fullOutput };
      sections.push([]);
    } else {
      if (!sections.length) return { error: fullOutput };
      sections.at(-1)!.push(line);
    }
  }
  if (sections.length !== catalyst1000Commands.length || sections.some((section) => !section.length)) return { error: fullOutput };

  const [detail, ports, version] = sections;
  const roleStart = detail.findIndex((line) => roleHeader.test(line));
  const ringStart = detail.findIndex((line) => ringHeader.test(line));
  if (roleStart < 0 || ringStart !== roleStart + 5 || !separator.test(detail[roleStart + 1] ?? "") ||
    !/^Stack Port Status Neighbors$/i.test(detail[ringStart - 1] ?? "") ||
    !separator.test(detail[ringStart + 1] ?? "") || detail.length !== ringStart + 4) {
    return { error: "show switch detail cần đủ bảng hai member và trạng thái hai cổng của từng switch." };
  }
  const macs = new Set<string>();
  const memberIds = new Set<string>();
  let activeMember: 1 | 2 | undefined;
  for (const line of detail.slice(roleStart + 2, ringStart - 1)) {
    const row = /^(\* ?)?([12]) (Master|Active|Member) ([0-9a-f]{4}(?:\.[0-9a-f]{4}){2}) (\d{1,2}) \S+ Ready$/i.exec(line);
    if (!row) return { error: "Hai switch cần đúng ID 1 và 2, ở trạng thái Ready." };
    const [, star, id, role, rawMac, priority] = row;
    const mac = rawMac.toLowerCase();
    const master = role.toLowerCase() !== "member";
    if (memberIds.has(id) || Boolean(star) !== master || (master && activeMember) || macs.has(mac) || mac === "0000.0000.0000" ||
      (Number.parseInt(mac.slice(0, 2), 16) & 1) || Number(priority) < 1 || Number(priority) > 15) {
      return { error: "Cần một Master và một Member Ready với hai MAC chassis khác nhau." };
    }
    memberIds.add(id);
    macs.add(mac);
    if (master) activeMember = id === "1" ? 1 : 2;
  }
  if (!activeMember || memberIds.size !== 2) return { error: "Cần đúng một Master và một Member Ready." };
  const connected = new Set<string>();
  for (const line of detail.slice(ringStart + 2)) {
    const row = /^([12]) (Ok|Down) (Ok|Down) ([12]|None) ([12]|None)$/i.exec(line);
    if (!row || connected.has(row[1])) return { error: "Bảng trạng thái cổng ghép cần đúng hai switch." };
    const [, id, first, second, peerA, peerB] = row.map((value) => value.toLowerCase());
    const actual = [first, second, peerA, peerB].join(" ");
    const wanted = id === "1" ? "ok down 2 none" : "down ok none 1";
    if (actual !== wanted) return { error: "Cần đúng sơ đồ một cáp, hstack 1 của member 1 nối hstack 2 của member 2." };
    connected.add(id);
  }

  const expected = new Map<string, string>();
  for (const member of [1, 2] as const) {
    for (const [index, port] of profile.uplinks.entries()) {
      const name = port.replace("1/", `${member}/`).toLowerCase();
      expected.set(name, index === 0 ? `${member} stack port stack port fiber` : "na n/w port n/w port fiber");
    }
  }
  if (!/^Horizontal stack port status *:$/i.test(ports[0]) ||
    ports[1]?.match(statusHeader)?.[1]?.toLowerCase() !== profile.uplinks[0].slice(0, 2).toLowerCase() ||
    !separator.test(ports[2] ?? "") || ports.length !== expected.size + 3) {
    return { error: "show switch hstack-ports cần đủ cả bốn uplink của từng switch." };
  }
  for (const line of ports.slice(3)) {
    const [port, ...status] = line.toLowerCase().split(" ");
    if (status.join(" ") !== expected.get(port)) {
      return { error: "Mapping cổng ghép, chế độ đang chạy hoặc chế độ sau reload chưa khớp thiết kế." };
    }
    expected.delete(port);
  }

  const header = version.findIndex((line) => versionHeader.test(line));
  if (header < 0 || header !== version.findLastIndex((line) => versionHeader.test(line)) || !separator.test(version[header + 1] ?? "")) {
    return { error: "show version cần bảng Switch, Model, SW Version và SW Image." };
  }
  const rows = version.slice(header + 2).filter((line) => /^(?:\* ?)?\d+ /.test(line));
  const seen = new Set<string>();
  for (const line of rows) {
    const row = /^(\* ?)?([12]) \d+ (\S+) (\S+) C1000-UNIVERSALK9-M$/i.exec(line);
    if (!row || seen.has(row[2]) || row[3].toUpperCase() !== device.model || row[4].toUpperCase() !== device.version ||
      Boolean(row[1]) !== (Number(row[2]) === activeMember)) {
      return { error: `show version cần cả hai switch đúng ${device.model}, IOS ${device.version} và cùng Master.` };
    }
    seen.add(row[2]);
  }
  if (seen.size !== 2) return { error: "show version cần đủ dòng IOS của cả hai switch." };
  return { activeMember, hostname: hostname.toLowerCase(), model: device.model, version: device.version };
}
