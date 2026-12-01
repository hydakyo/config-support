import { vsfCablePairs, vsfSkuProfile, vsfTargetMessage } from "./vsfCatalog.ts";

type MemberId = 1 | 2;
type MemberRole = "conductor" | "standby";

export interface VsfObservation {
  conductor: MemberId;
  standby: MemberId;
  splitDetection: "none" | "mgmt" | "vlan";
  topology?: "chain";
  madVlan?: string;
  madPorts?: readonly [string, string];
  consoleHost?: string;
  memberSerials?: readonly [string, string];
}

type VsfTarget = { model: string; version: string; member1Serial?: string; member2Serial?: string };
type VsfMadSelection = { vlan: string; ports: readonly [string, string] };

export const vsfStatusCommand = "show vsf detail";
export const vsfSplitStatusCommand = "show vsf split-detection status";
export const vsfProtectionCommands = [vsfStatusCommand, "show vsf link", vsfSplitStatusCommand] as const;
export const vsfChainProtectionCommands = [vsfStatusCommand, "show vsf link detail", vsfSplitStatusCommand] as const;
export const vsfObservationMaxLength = 12_000;

const fullOutput = `Dán đầy đủ kết quả \`${vsfStatusCommand}\` từ một stack và bỏ các lệnh khác.`;
const headerFields = new Set([
  "mac address", "egress shape", "egress shape rate", "secondary", "topology", "status", "uptime",
  "split detection method", "software version", "force autojoin", "autojoin eligibility status",
  "autojoin ineligibility reason", "name", "contact", "location",
]);
const chainHeaderFields = new Set([...headerFields, "operational port speed", "split detection vlan"]);
const memberFields = new Set([
  "mac address", "type", "model", "status", "rom version", "serial number", "uptime",
  "cpu utilization", "memory utilization", "vsf link 1", "vsf link 2",
]);
const commandEcho = /^(?:([\w.-]+(?:\([\w-]+\))?#)\s*)?show vsf detail$/i;
const cliPrompt = /^([\w.-]+(?:\([\w-]+\))?#)$/;
const outputField = /^([a-z][a-z0-9 ]*?) *: *(.*)$/i;
const linkState = /^up *, *connected to peer member ([12]) *, *link ([12])$/i;

function memberId(text: string): MemberId | undefined {
  if (text === "1") return 1;
  if (text === "2") return 2;
}

function consoleHost(prompt?: string) {
  return prompt?.replace(/(?:\([\w-]+\))?#$/, "").toLowerCase();
}

export function validVsfSerial(serial: string): boolean {
  return /^[a-z0-9][a-z0-9-]{2,31}(?![\s\S])/i.test(serial) &&
    !/^(?:(.)\1+|unknown|unavailable|not-available|not-present|default|null|none|invalid|placeholder|serial-number)$/i.test(serial);
}

function validMac(mac: string): boolean {
  return /^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/.test(mac) &&
    mac !== "00:00:00:00:00:00" && Number.parseInt(mac.slice(0, 2), 16) % 2 === 0;
}

function validMadVlan(vlan: string) {
  return /^[1-9]\d{0,3}$/.test(vlan) && Number(vlan) >= 2 && Number(vlan) <= 4094;
}

interface ObservedMember {
  role: MemberRole;
  serial: string;
  mac: string;
  peerLinks: [MemberId, MemberId?];
}

function readLink(data: Map<string, string>, member: MemberId, link: MemberId): MemberId | undefined {
  const neighbor = (data.get(`vsf link ${link}`) ?? "").match(linkState);
  return neighbor && Number(neighbor[1]) === 3 - member ? memberId(neighbor[2]) : undefined;
}

function readMember(data: Map<string, string>, id: MemberId, model: string, expectedSerial: string, chain: boolean): ObservedMember | { error: string } {
  if (data.get("type")?.toUpperCase() !== model) return { error: `Member ${id} chưa đúng SKU ${model} đã chọn.` };
  const role = data.get("status")?.toLowerCase();
  if (role !== "conductor" && role !== "standby") return { error: `Member ${id} cần ở trạng thái Conductor hoặc Standby.` };
  const serial = data.get("serial number") ?? "";
  const mac = data.get("mac address")?.toLowerCase() ?? "";
  if (!validVsfSerial(serial) || !validMac(mac)) return { error: `Thiếu serial hoặc địa chỉ MAC hợp lệ của member ${id}. ${fullOutput}` };
  if (expectedSerial && serial !== expectedSerial) return { error: `Serial của member ${id} chưa khớp với bản thiết kế.` };
  const first = readLink(data, id, 1);
  if (!first) return { error: `VSF link 1 của member ${id} cần Up và kết nối đến member ${3 - id}.` };
  if (chain) {
    const link2 = data.get("vsf link 2")?.toLowerCase();
    if (first !== 1 || (link2 !== "" && link2 !== "down")) {
      return { error: `CX 6100 cần VSF link 1 của member ${id} kết nối với link 1 đầu kia và link 2 để trống hoặc Down.` };
    }
    return { role, serial, mac, peerLinks: [first] };
  }
  const second = readLink(data, id, 2);
  if (!second) return { error: `VSF link 2 của member ${id} cần Up và kết nối đến member ${3 - id}.` };
  if (first === second) return { error: `Hai link của member ${id} đang cùng trỏ đến một link ở đầu đối diện.` };
  return { role, serial, mac, peerLinks: [first, second] };
}

export function readVsfObservation(text: string, expected: VsfTarget, bindSerials = false): VsfObservation | { error: string } {
  const model = expected.model.toUpperCase();
  const profile = vsfSkuProfile(model, expected.version);
  if (!profile) return { error: vsfTargetMessage };
  const prefix = profile.imagePrefix;
  const chain = profile.family === "6100";
  const serial1 = expected.member1Serial?.trim() ?? "";
  const serial2 = expected.member2Serial?.trim() ?? "";
  if ([serial1, serial2].some((serial) => serial && !validVsfSerial(serial)) ||
      (serial1 && serial1.toLowerCase() === serial2.toLowerCase())) {
    return { error: "Nếu khai báo serial trong thiết kế, nhập serial hợp lệ và khác nhau cho hai member." };
  }
  if (text.length > vsfObservationMaxLength) return { error: `Kết quả dài hơn ${vsfObservationMaxLength} ký tự. ${fullOutput}` };
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|-- *more *--/i.test(normalized)) return { error: fullOutput };
  const lines = normalized.split("\n").map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const opening = lines[0]?.match(commandEcho);
  if (opening) lines.shift();
  const closing = lines.at(-1)?.match(cliPrompt);
  if (closing) lines.pop();
  const firstHost = consoleHost(opening?.[1]);
  const lastHost = consoleHost(closing?.[1]);
  if (firstHost && lastHost && firstHost !== lastHost) return { error: fullOutput };
  if (lines[0]?.toLowerCase() === "vsf stack") lines.shift();
  const host = firstHost ?? lastHost;

  const header = new Map<string, string>();
  const members = new Map<MemberId, Map<string, string>>();
  let block = header;
  for (const line of lines) {
    const headerLine = block === header
      ? line.replace(/^VSF Stack MAC Address(?= *:)/i, "MAC Address").replace(/^Location$/i, "Location :")
      : line;
    const field = headerLine.match(outputField);
    if (!field) return { error: fullOutput };
    const key = field[1].toLowerCase();
    const value = field[2];
    if (key === "member id") {
      const id = memberId(value);
      if (!id) return { error: "Stack cần có đúng member 1 và member 2." };
      if (members.has(id)) return { error: `Member ${id} xuất hiện nhiều lần. ${fullOutput}` };
      block = new Map();
      members.set(id, block);
      continue;
    }
    const knownFields = block === header ? (chain ? chainHeaderFields : headerFields) : memberFields;
    if (!knownFields.has(key) || block.has(key)) return { error: `Kết quả có trường lạ hoặc bị lặp. ${fullOutput}` };
    block.set(key, value);
  }
  if (header.get("software version")?.toUpperCase() !== `${prefix}.${expected.version}`) {
    return { error: `Software Version của stack phải đúng ${prefix}.${expected.version}.` };
  }
  const topology = chain ? "Chain" : "Ring";
  if (header.get("secondary") !== "2" || header.get("topology")?.toLowerCase() !== topology.toLowerCase() ||
      header.get("status")?.toLowerCase() !== "no split") {
    return { error: `Stack cần có Secondary 2, Topology ${topology} và Status No Split.` };
  }
  const speed = header.get("operational port speed");
  if (chain && speed !== undefined && speed.toUpperCase() !== profile.speed) {
    return { error: `Operational Port Speed cần đúng ${profile.speed} theo profile CX 6100.` };
  }
  const expectedMethod = chain ? "vlan" : "mgmt";
  const splitDetection = header.get("split detection method")?.toLowerCase();
  if (splitDetection !== "none" && splitDetection !== expectedMethod) {
    return { error: `Split Detection Method phải là None hoặc ${expectedMethod}.` };
  }
  const madVlan = header.get("split detection vlan") || undefined;
  if (chain && madVlan && (splitDetection !== "vlan" || !validMadVlan(madVlan))) {
    return { error: "Split Detection VLAN cần là VLAN MAD hợp lệ từ 2 đến 4094." };
  }

  const firstBlock = members.get(1);
  const secondBlock = members.get(2);
  if (!firstBlock || !secondBlock) return { error: "Chưa thấy đủ member 1 và member 2 trong kết quả VSF." };
  const first = readMember(firstBlock, 1, model, serial1, chain);
  if ("error" in first) return first;
  const second = readMember(secondBlock, 2, model, serial2, chain);
  if ("error" in second) return second;
  if (first.role === second.role) return { error: "Stack cần đúng một Conductor và một Standby." };
  if (first.serial.toLowerCase() === second.serial.toLowerCase() || first.mac === second.mac) {
    return { error: "Hai member phải có serial và địa chỉ MAC khác nhau." };
  }
  if (first.peerLinks.some((peerLink, index) => !peerLink || second.peerLinks[peerLink - 1] !== index + 1)) {
    return { error: "Kết quả VSF link hai đầu chưa khớp. Kiểm tra đấu dây rồi chạy lại lệnh." };
  }
  const identity = { ...(host ? { consoleHost: host } : {}),
    ...(chain ? { topology: "chain" as const, ...(madVlan ? { madVlan } : {}) } : {}),
    ...(bindSerials ? { memberSerials: [first.serial, second.serial] as const } : {}) };
  return first.role === "conductor" ? { conductor: 1, standby: 2, splitDetection, ...identity }
    : { conductor: 2, standby: 1, splitDetection, ...identity };
}

export function checkVsfSplitStatus(text: string, expectedHost?: string): string | undefined {
  const hint = `Dán đầy đủ kết quả \`${vsfSplitStatusCommand}\`.`;
  if (text.length > vsfObservationMaxLength || /[^\x09\x0a\x0d\x20-\x7e\u00a0]|\r(?!\n)/.test(text)) return hint;
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const opening = lines[0]?.match(/^(?:([\w.-]+(?:\([\w-]+\))?#) *)?show vsf split-detection status$/i);
  if (opening) lines.shift();
  const closing = lines.at(-1)?.match(cliPrompt);
  if (closing) lines.pop();
  const firstHost = consoleHost(opening?.[1]);
  const lastHost = consoleHost(closing?.[1]);
  if (firstHost && lastHost && firstHost !== lastHost) return hint;
  const host = firstHost ?? lastHost;
  if (host && expectedHost && host !== expectedHost) return "Kết quả này đến từ console khác. Chạy lại lệnh trên stack đã dùng cho show vsf detail.";
  if (lines.length !== 2 || !/^split detection method *: *mgmt$/i.test(lines[0])) return "Split Detection Method cần là mgmt.";
  if (!/^split detection operational status *: *up$/i.test(lines[1])) {
    return "Split Detection Operational Status cần Up. Kiểm tra trạng thái hai cổng MGMT và đường Ethernet giữa chúng.";
  }
}

function checkVsfLinks(linkLines: readonly string[], lower: number): string | undefined {
  const links = new Map<string, { port: string; peer: string }>();
  const seenMembers = new Set<number>();
  let member: MemberId | undefined;
  const incomplete = "Cần kết quả show vsf link đầy đủ của member 1 và 2.";
  for (const line of linkLines) {
    const heading = /^VSF Member:? ([12])$/i.exec(line);
    if (heading) {
      member = memberId(heading[1]);
      if (!member || seenMembers.has(member)) return incomplete;
      seenMembers.add(member);
      continue;
    }
    if (!member) return incomplete;
    if (/^(?:Link Peer Peer|Link State Member Link Interfaces|--+(?: --+)+)$/i.test(line)) continue;
    const row = /^([12]) up ([12]) ([12]) ([12]\/1\/[1-9]\d*)$/i.exec(line);
    if (!row || row[4][0] !== String(member) || Number(row[2]) !== 3 - member) {
      return "Mỗi member cần hai link VSF Up, mỗi link chỉ dùng một cổng và kết nối đến member còn lại.";
    }
    const key = `${member}/${row[1]}`;
    if (links.has(key)) return "Mỗi link VSF cần xuất hiện đúng một lần.";
    links.set(key, { port: row[4], peer: `${row[2]}/${row[3]}` });
  }
  const pairs = vsfCablePairs(lower);
  if (links.size !== 4 || [...links].some(([key, { port, peer }]) => {
    const remote = links.get(peer);
    return remote?.peer !== key || !pairs.some(([a, b]) => (a === port && b === remote.port) || (b === port && a === remote.port));
  }) || new Set([...links.values()].map(({ port }) => port)).size !== 4) {
    return `Cổng VSF chưa đúng bảng đấu dây. Cần hai đường ${pairs.map(([a, b]) => `${a} ↔ ${b}`).join(" và ")}.`;
  }
}

function checkVsfChainLinks(lines: readonly string[], lower: number, model: string): string | undefined {
  const incomplete = "Cần kết quả show vsf link detail đầy đủ của hai member với đúng VSF Link 1.";
  const down = "VSF Link 1 cần đủ bốn đầu cáp Up với Status Code S, đúng SKU và kết nối đến member còn lại.";
  const pairs = vsfCablePairs(lower);
  const connections = new Map<string, string>();
  const peerMacs = new Map<number, string>();
  const seenMembers = new Set<number>();
  let member: MemberId | undefined;
  let linkSeen = false;
  let inLegend = false;
  for (const line of lines) {
    if (/^flag abbreviation *:$/i.test(line)) {
      if (connections.size !== 4 || inLegend) return incomplete;
      inLegend = true;
      continue;
    }
    if (inLegend) {
      if (!/^[A-Z]{1,3} - .+$/.test(line)) return incomplete;
      continue;
    }
    const heading = /^VSF Member: ([12])$/i.exec(line);
    if (heading) {
      member = memberId(heading[1]);
      if (!member || seenMembers.has(member)) return incomplete;
      seenMembers.add(member);
      linkSeen = false;
      continue;
    }
    if (member && /^Link 1$/i.test(line) && !linkSeen) {
      linkSeen = true;
      continue;
    }
    if (!member || !linkSeen || /^Link\b/i.test(line)) return incomplete;
    const description = /^Description: link 1 connected to member ([12])$/i.exec(line);
    if (description && Number(description[1]) !== 3 - member) return down;
    if (description || /^(?:Port State Status Code Peer Interface Peer System MAC Peer Product Type|--+(?: --+)+)$/i.test(line)) {
      continue;
    }
    const row = /^([12]\/1\/[1-9]\d*) up S ([12]\/1\/[1-9]\d*) ([0-9a-f:]+) ([a-z0-9-]+)$/i.exec(line);
    if (!row || row[1][0] !== String(member) || row[2][0] !== String(3 - member) ||
        row[4].toUpperCase() !== model || !validMac(row[3].toLowerCase()) || connections.has(row[1])) return down;
    const mac = row[3].toLowerCase();
    if (peerMacs.has(member) && peerMacs.get(member) !== mac) return down;
    peerMacs.set(member, mac);
    connections.set(row[1], row[2]);
  }
  if (connections.size !== 4 || peerMacs.size !== 2 || new Set(peerMacs.values()).size !== 2 ||
      pairs.some(([a, b]) => connections.get(a) !== b || connections.get(b) !== a)) {
    return `Cổng VSF chưa đúng bảng đấu dây. Cần hai đường ${pairs.map(([a, b]) => `${a} ↔ ${b}`).join(" và ")}.`;
  }
}

function checkVsfMadStatus(lines: readonly string[], { vlan, ports }: VsfMadSelection): string | undefined {
  if (lines.length !== 4 || !/^split detection method *: *vlan$/i.test(lines[0])) {
    return "Dán đủ kết quả show vsf split-detection status với Split Detection Method là vlan.";
  }
  const observedVlan = /^split detection vlan *: *([1-9]\d{0,3})$/i.exec(lines[1])?.[1];
  if (observedVlan !== vlan) return "Split Detection VLAN chưa khớp VLAN MAD đã chọn.";
  const observedPorts = /^split detection vlan interfaces *: *([12]\/1\/[1-9]\d*) *, *([12]\/1\/[1-9]\d*)$/i.exec(lines[2]);
  if (!observedPorts || observedPorts[1] === observedPorts[2] ||
      ports.some((port) => port !== observedPorts[1] && port !== observedPorts[2])) {
    return "Cổng split detection chưa khớp hai cổng MAD của thiết kế.";
  }
  if (!/^split detection operational status *: *up$/i.test(lines[3])) {
    return "Split Detection Operational Status cần Up. Kiểm tra đường dây trực tiếp và hai cổng access trong VLAN MAD.";
  }
}

function readProtection(text: string, target: VsfTarget, previous: VsfObservation, mad?: VsfMadSelection): VsfObservation | { error: string } {
  const incomplete = { error: "Dán đủ ba lệnh kiểm tra VSF từ console đã đọc, gồm dòng lệnh có hostname và dấu nhắc cuối." };
  const { consoleHost: expectedHost, memberSerials } = previous;
  const model = target.model.toUpperCase();
  const profile = vsfSkuProfile(model, target.version);
  if (!expectedHost || !memberSerials || !profile) return { error: "Đọc lại show vsf detail để xác định console và serial hai member." };
  if ((profile.family === "6100") !== Boolean(mad) || (previous.topology === "chain") !== Boolean(mad)) {
    return { error: "Chọn phương thức split detection đúng profile VSF." };
  }
  if (mad && (!validMadVlan(mad.vlan) || !/^1\/1\/[1-9]\d*$/.test(mad.ports[0]) || !/^2\/1\/[1-9]\d*$/.test(mad.ports[1]) ||
      vsfCablePairs(profile.lower).flat().some((port) => mad.ports.includes(port)))) {
    return { error: "Chọn VLAN MAD hợp lệ và một cổng riêng trên mỗi member, ngoài các cổng VSF." };
  }
  if (text.length > vsfObservationMaxLength || /[^\x09\x0a\x0d\x20-\x7e\u00a0]|\r(?!\n)/.test(text)) return incomplete;
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/[ \t\u00a0]+/g, " ")).filter(Boolean);
  const detailPrompt = lines[0]?.match(commandEcho)?.[1];
  const linkEcho = mad ? /^([\w.-]+(?:\([\w-]+\))?#) *show vsf link detail$/i
    : /^([\w.-]+(?:\([\w-]+\))?#) *show vsf link$/i;
  const splitEcho = /^([\w.-]+(?:\([\w-]+\))?#) *show vsf split-detection status$/i;
  const linkIndex = lines.findIndex((line) => linkEcho.test(line));
  const splitIndex = lines.findIndex((line) => splitEcho.test(line));
  const last = lines.at(-1)?.match(cliPrompt);
  if (!detailPrompt || !last || linkIndex <= 1 || splitIndex <= linkIndex + 1) return incomplete;
  const linkLines = lines.slice(linkIndex + 1, splitIndex);
  const linkClosing = linkLines.at(-1)?.match(cliPrompt);
  if (linkClosing) linkLines.pop();
  const prompts = [detailPrompt, linkEcho.exec(lines[linkIndex])?.[1], splitEcho.exec(lines[splitIndex])?.[1], last[1],
    ...(linkClosing ? [linkClosing[1]] : [])];
  if (!prompts.every((prompt) => consoleHost(prompt) === expectedHost)) {
    return { error: "Kết quả đến từ console khác. Chạy lại ba lệnh trên stack đã dùng để đọc trạng thái VSF." };
  }
  const observed = readVsfObservation(lines.slice(0, linkIndex).join("\n"), target, true);
  if ("error" in observed) return observed;
  if (memberSerials.some((serial, index) => serial.toUpperCase() !== observed.memberSerials?.[index].toUpperCase())) {
    return { error: "Serial của hai member khác kết quả VSF đã đọc. Kiểm tra đúng cặp switch rồi đọc lại." };
  }
  if (mad) {
    if (observed.splitDetection !== "vlan") return { error: "Cấu hình split detection qua VLAN MAD rồi chạy lại nhóm lệnh." };
    if (observed.madVlan && observed.madVlan !== mad.vlan) return { error: "Split Detection VLAN chưa khớp VLAN MAD đã chọn." };
    const error = checkVsfChainLinks(linkLines, profile.lower, model) ?? checkVsfMadStatus(lines.slice(splitIndex + 1, -1), mad);
    return error ? { error } : { ...observed, madVlan: mad.vlan, madPorts: mad.ports };
  }
  if (observed.splitDetection !== "mgmt") return { error: "Cấu hình split detection qua MGMT rồi chạy lại nhóm lệnh." };
  const error = checkVsfLinks(linkLines, profile.lower) ?? checkVsfSplitStatus(lines.slice(splitIndex).join("\n"), expectedHost);
  return error ? { error } : observed;
}

export function readVsfProtection(text: string, target: VsfTarget, previous: VsfObservation): VsfObservation | { error: string } {
  return readProtection(text, target, previous);
}

export function readVsfChainProtection(text: string, target: VsfTarget, previous: VsfObservation, mad: VsfMadSelection): VsfObservation | { error: string } {
  return readProtection(text, target, previous, mad);
}
