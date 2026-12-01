type Member = 1 | 2;
type Role = "master" | "standby";

export const huaweiStackCommands = ["display version", "display stack", "display stack topology"] as const;
export const huaweiStackDadCommands = [...huaweiStackCommands, "display dual-active"] as const;
export const huaweiStackObservationMaxLength = 32_000;

export interface HuaweiStackTarget {
  model: string;
  version: string;
  build: string;
}

export interface HuaweiStackObservation {
  key: string;
  host: string;
  master: Member;
  macs: readonly [string, string];
}

export interface HuaweiStackDadObservation {
  ring: HuaweiStackObservation;
  ports: readonly [string, string];
  domain: number | null;
}

type Reading<T> = { observation: T; error?: never } | { error: string; observation?: never };
type CommandCapture = { host: string; outputs: string[][] };

export function huaweiStackKey({ model, version, build }: HuaweiStackTarget): string {
  return JSON.stringify([model.toUpperCase(), version.toUpperCase(), build.toUpperCase()]);
}

function readCommandOutputs(text: string, commands: readonly string[]): CommandCapture | undefined {
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|--\s*more\s*--/i.test(normalized)) return;
  const outputs: string[][] = [];
  let host: string | undefined;
  let closed = false;
  for (const source of normalized.split("\n")) {
    const line = source.trim().replace(/[ \t\u00a0]+/g, " ");
    if (!line) continue;
    const echo = /^<([\w.-]{1,64})>\s*(.*)$/.exec(line);
    const output = outputs.at(-1);
    if (!echo) {
      if (!output || closed || /^[<\[\^]|^(?:error|failure):/i.test(line)) return;
      output.push(line);
      continue;
    }
    const [, name, command] = echo;
    if ((host && host.toLowerCase() !== name.toLowerCase()) || (output && !output.length)) return;
    host ??= name;
    if (!command) {
      if (!output || closed) return;
      closed = true;
    } else {
      if (command.toLowerCase() !== commands[outputs.length]) return;
      outputs.push([]);
      closed = false;
    }
  }
  if (host && closed && outputs.length === commands.length) return { host, outputs };
}

function memberId(value: string): Member | undefined {
  if (value === "1") return 1;
  if (value === "2") return 2;
}

function versionMembers(lines: string[], target: HuaweiStackTarget): Map<Member, Role> | undefined {
  const headers = lines.filter((line) => /^Huawei YunShan OS$/i.test(line));
  const releases = lines.filter((line) => /^Version\b/i.test(line));
  const patches = lines.filter((line) => /^Patch Version\s*:/i.test(line));
  const release = /^Version\s+\d+(?:\.\d+){2,3}\s+\(S5700\s+(V600R\d{3}C\d{2})(SPC\d+)?\)$/i.exec(releases[0] ?? "");
  if (headers.length !== 1 || releases.length !== 1 || !release ||
    release[1].toUpperCase() !== target.version.toUpperCase() ||
    (release[2] ?? "").toUpperCase() !== target.build.toUpperCase() ||
    patches.some((line) => !/^Patch Version\s*:\s*(?:-|none|null|n\/a)?$/i.test(line))) return;

  const model = target.model.toUpperCase();
  const members = new Map<Member, Role>();
  const boardRows = new Set<Member>();
  let current: Member | undefined;
  for (const line of lines) {
    const member = /^([\w-]+)\s*\(([a-z]+)\)\s+(\d+)\s*:\s*uptime is\b/i.exec(line);
    if (member) {
      const id = memberId(member[3]);
      const role = member[2].toLowerCase();
      if (!id || members.has(id) || member[1].toUpperCase() !== model ||
        (role !== "master" && role !== "standby")) return;
      current = id;
      members.set(id, role);
    } else if (/^(?:\d+\.\s*)?Board Type\s*:/i.test(line)) {
      const board = line.split(":", 2)[1].trim().toUpperCase();
      if (!current || boardRows.has(current) || board !== model) return;
      boardRows.add(current);
    }
  }
  if (members.size === 2) return members;
}

function stackMembers(lines: string[], target: HuaweiStackTarget, roles: Map<Member, Role>) {
  const [header, ...rows] = lines.filter((line) => !/^-{3,}$/.test(line));
  if (!/^MemberID Role MAC Priority DeviceType Description$/i.test(header ?? "") || rows.length !== 2) return;
  const macs = new Map<Member, string>();
  let master: Member | undefined;
  for (const line of rows) {
    const row = /^(\d+) (Master|Standby) ([\da-f]{4}(?:-[\da-f]{4}){2}) (\d+) ([\w-]+)(?: .+)?$/i.exec(line);
    if (!row) return;
    const id = memberId(row[1]);
    const role = row[2].toLowerCase();
    const mac = row[3].toLowerCase();
    if (!id || macs.has(id) || roles.get(id) !== role || row[5].toUpperCase() !== target.model.toUpperCase() ||
      mac === "0000-0000-0000" || Number.parseInt(mac.slice(0, 2), 16) % 2 !== 0) return;
    if (role === "master") {
      if (master) return;
      master = id;
    }
    macs.set(id, mac);
  }
  const first = macs.get(1);
  const second = macs.get(2);
  if (master && first && second && first !== second) return { master, macs: [first, second] as const };
}

function stackEndpointPort(name: string, member: string) {
  // The 12GE dedicated sockets are marked 10G[STACK] 5 and 6 on the panel.
  const endpoint = /^10ge([12])\/0\/([56])$/i.exec(name);
  return endpoint?.[1] === member ? endpoint[2] : undefined;
}

function completeRing(lines: string[]): boolean {
  const [ring, groups, header, ...rows] = lines.filter((line) => !/^-{3,}$/.test(line));
  if (!/^Stack Topology Type:\s*Ring$/i.test(ring ?? "") || !/^Stack-Port 1 Stack-Port 2$/i.test(groups ?? "") ||
    !/^MemberID Status Neighbor Status Neighbor$/i.test(header ?? "")) return false;
  const [first, second, links, columns, ...details] = rows;
  const speedColumn = /^Stack-Port Port Speed Status PeerPort PeerStatus$/i.test(columns ?? "");
  const expectedNeighbors = new Set(["1 up 2 up 2", "2 up 1 up 1"]);
  if (![first, second].every((row) => expectedNeighbors.delete(row?.toLowerCase())) ||
    !/^Stack Link:$/i.test(links ?? "") || (!speedColumn && !/^Stack-Port Port Status PeerPort PeerStatus$/i.test(columns ?? "")) ||
    details.length !== 4) return false;

  const paths = new Map<string, { local: string; remote: string; speed?: string }>();
  const endpoints = new Set<string>();
  for (const line of details) {
    const row = /^Stack-Port([12])\/([12]) (\S+)(?: (1[02]GE))? up (\S+) up$/i.exec(line);
    if (!row || Boolean(row[4]) !== speedColumn) return false;
    const [, member, port, localName, speed, remoteName] = row;
    const key = `${member}/${port}`;
    const local = localName.toLowerCase();
    const remote = remoteName.toLowerCase();
    const localPort = stackEndpointPort(local, member);
    const remotePort = stackEndpointPort(remote, member === "1" ? "2" : "1");
    if (paths.has(key) || endpoints.has(local) || !localPort || !remotePort || localPort === remotePort) return false;
    endpoints.add(local);
    paths.set(key, { local, remote, speed: speed?.toUpperCase() });
  }
  for (const [firstPort, secondPort] of [["1/1", "2/2"], ["1/2", "2/1"]]) {
    const left = paths.get(firstPort);
    const right = paths.get(secondPort);
    if (!left || !right || left.local !== right.remote || left.remote !== right.local || left.speed !== right.speed) return false;
  }
  return true;
}

function verifyRing(capture: CommandCapture, target: HuaweiStackTarget): Reading<HuaweiStackObservation> {
  const roles = versionMembers(capture.outputs[0], target);
  if (!roles) return { error: "Đối chiếu firmware, bản vá và đúng hai chassis member 1 và 2 trong display version." };
  const members = stackMembers(capture.outputs[1], target, roles);
  if (!members) return { error: "display stack phải khớp hai SKU, vai trò Master và Standby, cùng hai MAC chassis khác nhau." };
  if (!completeRing(capture.outputs[2])) {
    return { error: "display stack topology phải báo Ring, cả hai đường stack Up, cổng Stack-Port 1 ↔ 2 và cổng 10G[STACK] 5 ↔ 6 nối đúng member." };
  }
  return { observation: { key: huaweiStackKey(target), host: capture.host, ...members } };
}

export function readHuaweiStackObservation(text: string, target: HuaweiStackTarget): Reading<HuaweiStackObservation> {
  if (text.length > huaweiStackObservationMaxLength) return { error: "Kết quả Huawei Stack vượt giới hạn nhập." };
  const capture = readCommandOutputs(text, huaweiStackCommands);
  if (!capture) return { error: "Dán cả ba lệnh theo thứ tự từ cùng một console. Giữ nguyên dấu nhắc <hostname> và dấu nhắc cuối." };
  return verifyRing(capture, target);
}

function parseDadDomain(value: string): number | null | undefined {
  if (/^(?:--|None)$/i.test(value)) return null;
  if (/^\d{1,10}$/.test(value)) return Number(value);
}

function dadDomain(lines: string[], ports: readonly [string, string]): number | null | undefined {
  const [domainLine, status, mode, direct, first, second, relay, noRelay, configurable, noExclusions, fixed, ...excluded] = lines;
  const domain = parseDadDomain(/^Stack domainID:\s*(\S+)$/i.exec(domainLine ?? "")?.[1] ?? "");
  if (domain === undefined || !/^Dual-active status:\s*Normal$/i.test(status ?? "") ||
    !/^Dual-active detect mode:\s*Direct$/i.test(mode ?? "") ||
    !/^Dual-active direct detect interfaces configured:$/i.test(direct ?? "") ||
    !/^Dual-active relay detect interfaces configured:$/i.test(relay ?? "") || noRelay !== "--" ||
    !/^Excluded ports\(configurable\):$/i.test(configurable ?? "") || noExclusions !== "--" ||
    !/^Excluded ports\(can not be configured\):$/i.test(fixed ?? "")) return;

  const expected = new Set(ports);
  for (const line of [first, second]) {
    const row = /^(\S+) up \(Physical\) up \(Protocol\) (\S+) \(PeerDomain\)$/i.exec(line ?? "");
    if (!row || !expected.delete(row[1].toUpperCase()) || parseDadDomain(row[2]) !== domain) return;
  }
  if (excluded.length === 1 && excluded[0] === "--") return domain;
  const seen = new Set<string>(ports);
  for (const line of excluded) {
    const port = line.toUpperCase();
    if (!/^(?:10)?GE[12]\/0\/[1-9]\d*$/.test(port) || seen.has(port)) return;
    seen.add(port);
  }
  return domain;
}

export function readHuaweiStackDadObservation(text: string, target: HuaweiStackTarget, expectedRing: HuaweiStackObservation,
  ports: readonly [string, string], plannedHostname?: string): Reading<HuaweiStackDadObservation> {
  if (text.length > huaweiStackObservationMaxLength) return { error: "Kết quả Huawei DAD vượt giới hạn nhập." };
  const capture = readCommandOutputs(text, huaweiStackDadCommands);
  if (!capture) return { error: "Dán cả bốn lệnh theo thứ tự từ cùng một console. Giữ nguyên dấu nhắc <hostname> và dấu nhắc cuối." };

  const checked = verifyRing(capture, target);
  if (!checked.observation) return { error: checked.error };
  const ring = checked.observation;
  const host = ring.host.toLowerCase();
  if (ring.key !== expectedRing.key || ring.master !== expectedRing.master ||
    !ring.macs.every((mac, index) => mac === expectedRing.macs[index]) ||
    (host !== expectedRing.host.toLowerCase() && host !== plannedHostname?.toLowerCase())) {
    return { error: "Vòng stack hoặc Master đã thay đổi. Đọc lại trạng thái vòng trước khi đối chiếu DAD." };
  }

  const selected = [ports[0].toUpperCase(), ports[1].toUpperCase()] as const;
  if (!/^(?:10)?GE1\/0\/[1-9]\d*$/.test(selected[0]) || !/^(?:10)?GE2\/0\/[1-9]\d*$/.test(selected[1]) ||
    stackEndpointPort(selected[0], "1") || stackEndpointPort(selected[1], "2")) {
    return { error: "Chọn một cổng dịch vụ DAD chuyên dụng trên từng member." };
  }
  const domain = dadDomain(capture.outputs[3], selected);
  if (domain === undefined) {
    return { error: "display dual-active phải báo Normal và Direct. Cả hai cổng đã chọn phải báo Physical và Protocol Up, PeerDomain khớp Stack domainID, danh sách ngoại lệ tự cấu hình để trống." };
  }
  return { observation: { ring, ports: selected, domain } };
}
