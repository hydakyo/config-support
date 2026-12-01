import { validVsfSerial } from "./vsfObservation.ts";

type MemberId = 1 | 2;
type Pair<T> = readonly [T, T];
type MadMode = "none" | "vlan";

export const aossVsfCheckCommands = ["show vsf detail", "show vsf link detail"] as const;
export const aossVsfMadCommand = "show vsf vlan-mad";
export const aossVsfObservationMaxLength = 12_000;

export interface AossVsfObservationTarget {
  model: string;
  version: string;
  domainId: string;
  speed: "1G" | "10G";
  links: Pair<Pair<string>>;
  mad?: { vlan: string; ports: Pair<string> };
}

export interface AossVsfObservation {
  commander: MemberId;
  serials: [string, string];
  madConfigured: boolean;
  madUp: boolean;
}

const commands = [...aossVsfCheckCommands, aossVsfMadCommand] as const;
const fullOutput = "Dán liền nhóm lệnh show VSF từ cùng một console, gồm các dòng lệnh có dấu nhắc và toàn bộ kết quả.";
const prompt = /^([\w.-]+)(?:\([\w.-]+\))?#\s*(.*)$/;
const memberHeader = /^member id\s*:\s*(.*)$/i;
const linkHeader = /^vsf member\s*:\s*(\d+)\s+link\s*:\s*(\d+)$/i;
const portRow = /^\d+\/[a-z0-9]+\s/i;

function readCommandOutputs(text: string): string[][] | undefined {
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|--\s*more\s*--/i.test(normalized)) return;
  const outputs: string[][] = [];
  let host: string | undefined;
  for (const source of normalized.split("\n")) {
    const line = source.trim().replace(/[ \t\u00a0]+/g, " ");
    if (!line) continue;
    const echo = line.match(prompt);
    if (echo) {
      const name = echo[1].toLowerCase();
      if (host && host !== name) return;
      host = name;
      if (!echo[2]) continue;
      if (echo[2].toLowerCase() !== commands[outputs.length]) return;
      outputs.push([]);
    } else {
      const output = outputs.at(-1);
      if (!output) return;
      output.push(line);
    }
  }
  if (outputs.length < 2 || outputs.some((lines) => !lines.length)) return;
  return outputs;
}

function readFields(lines: string[], keys: readonly string[]) {
  const fields = new Map<string, string>();
  for (const line of lines) {
    const entry = line.match(/^([a-z][a-z0-9 ]*?)\s*:\s*(.*)$/i);
    if (!entry) continue;
    const key = entry[1].toLowerCase();
    if (!keys.includes(key)) continue;
    if (fields.has(key)) return;
    fields.set(key, entry[2]);
  }
  return fields;
}

function memberMac(value?: string) {
  if (!value || !/^(?:[a-f0-9]{6}-[a-f0-9]{6}|(?:[a-f0-9]{2}:){5}[a-f0-9]{2}|[a-f0-9]{12})$/i.test(value)) return;
  const mac = value.toLowerCase().replace(/[:-]/g, "");
  if (mac === "000000000000" || Number.parseInt(mac.slice(0, 2), 16) % 2) return;
  return mac;
}

function readStack(lines: string[], target: AossVsfObservationTarget):
  (Pick<AossVsfObservation, "commander" | "serials"> & { madMode: MadMode }) | { error: string } {
  const header: string[] = [];
  const members = new Map<MemberId, string[]>();
  let block = header;
  for (const line of lines) {
    const member = line.match(memberHeader);
    if (!member) {
      block.push(line);
      continue;
    }
    const id = Number(member[1]);
    if ((id !== 1 && id !== 2) || members.has(id)) return { error: "Kết quả VSF phải có đúng member 1 và member 2." };
    block = [];
    members.set(id, block);
  }
  const fields = readFields(header, ["vsf domain id", "vsf topology", "vsf status", "vsf port speed", "software version", "vsf mad"]);
  if (fields?.get("vsf domain id") !== target.domainId || fields.get("software version")?.toUpperCase() !== target.version.toUpperCase()) {
    return { error: "Domain ID hoặc Software Version đã đọc chưa khớp thiết kế VSF." };
  }
  if (fields.get("vsf topology")?.toLowerCase() !== "chain" || fields.get("vsf status")?.toLowerCase() !== "active") {
    return { error: "Kiểm tra VSF Topology Chain và VSF Status Active." };
  }
  if (fields.get("vsf port speed")?.toUpperCase() !== target.speed) return { error: "Tốc độ VSF đã đọc khác thiết kế." };
  const madMode = fields.get("vsf mad")?.toLowerCase();
  if (madMode !== "none" && madMode !== "vlan") return { error: "VSF MAD cần báo None hoặc VLAN. Đối chiếu phương thức chống chia cụm trước khi tiếp tục." };

  const stack = ([1, 2] as const).map((id) => {
    const data = readFields(members.get(id) ?? [], ["type", "status", "serial number", "mac address"]);
    return {
      model: data?.get("type")?.toUpperCase(), role: data?.get("status")?.toLowerCase(),
      serial: data?.get("serial number") ?? "", mac: memberMac(data?.get("mac address")),
    };
  });
  const [a, b] = stack;
  if (stack.some(({ model }) => model !== target.model.toUpperCase())) {
    return { error: "Đối chiếu Type của cả hai member với đúng SKU đã chọn." };
  }
  if (stack.some(({ serial, mac }) => !validVsfSerial(serial) || !mac) ||
      a.serial.toLowerCase() === b.serial.toLowerCase() || a.mac === b.mac) {
    return { error: "Hai member phải có serial và MAC hợp lệ, khác nhau." };
  }
  const commander = a.role === "commander" && b.role === "standby" ? 1
    : b.role === "commander" && a.role === "standby" ? 2 : undefined;
  if (!commander) return { error: "Hai member cần báo vai trò Commander và Standby." };
  return { commander, serials: [a.serial, b.serial], madMode };
}

function linksMatch(lines: string[], links: AossVsfObservationTarget["links"]) {
  const expected = new Map<string, string>();
  for (const member of [1, 2]) {
    for (const [index, port] of links[member - 1].entries()) {
      expected.set(member + "/" + port, (3 - member) + "/" + links[2 - member][index]);
    }
  }
  if (expected.size !== 4) return false;
  const seen = new Set<string>();
  let member = "";
  let verifiedPorts = 0;
  for (const line of lines) {
    const heading = line.match(linkHeader);
    if (heading) {
      member = heading[1];
      if ((member !== "1" && member !== "2") || heading[2] !== "1" || seen.has(member)) return false;
      seen.add(member);
      continue;
    }
    if (/^(?:-+(?: -+)*|port state|vsf-port port-state)$/i.test(line)) continue;
    const row = line.match(/^(\d+\/\d+) up\s*:\s*connected to (?:port )?(\d+\/\d+)$/i);
    if (!row || !row[1].startsWith(member + "/") || expected.get(row[1]) !== row[2]) return false;
    expected.delete(row[1]);
    verifiedPorts++;
  }
  return verifiedPorts === 4;
}

function verifyMad(lines: string[] | undefined, target: AossVsfObservationTarget["mad"], commander: MemberId, madMode: MadMode):
  Pick<AossVsfObservation, "madConfigured" | "madUp"> | { error: string } {
  const unconfigured = lines?.length === 1 && /^mad vlan is not configured\.?$/i.test(lines[0]);
  if (madMode === "none") {
    if (lines && !unconfigured) return { error: "Kết quả VLAN MAD mâu thuẫn với VSF MAD None. Đọc lại cùng một console." };
    return { madConfigured: false, madUp: false };
  }
  if (!lines || unconfigured) return { error: "VSF MAD đang dùng VLAN. Dán thêm kết quả show vsf vlan-mad từ cùng console." };
  if (!target) return { error: "Điền VLAN MAD và hai cổng theo cấu hình đã đọc rồi kiểm tra lại." };
  const fields = readFields(lines, ["vlan id", "vlan mad connectivity status"]);
  if (fields?.get("vlan id") !== target.vlan) return { error: "VLAN ID của MAD đã đọc chưa đúng thiết kế." };
  const ports = lines.filter((line) => portRow.test(line)).map((line) => line.split(" "));
  if (ports.length !== 2 || target.ports.some((port) => ports.filter(([name]) => name === port).length !== 1)) {
    return { error: "Hai cổng MAD đã đọc chưa đúng thiết kế." };
  }
  const connectivity = fields.get("vlan mad connectivity status")?.toLowerCase();
  if (connectivity !== "full" && connectivity !== "partial" && connectivity !== "none") {
    return { error: "Không đọc được VLAN MAD Connectivity Status. Dán đầy đủ bảng VLAN MAD." };
  }
  if (connectivity === "full" && ports.some(([name, state, role]) => state?.toLowerCase() !== "up" ||
    role?.toLowerCase() !== (name.startsWith(commander + "/") ? "commander" : "standby"))) {
    return { error: "VLAN MAD báo Full nhưng trạng thái cổng hoặc vai trò chưa khớp. Đọc lại cùng một console." };
  }
  return { madConfigured: true, madUp: connectivity === "full" };
}

export function readAossVsfObservation(text: string, target: AossVsfObservationTarget): AossVsfObservation | { error: string } {
  if (text.length > aossVsfObservationMaxLength) return { error: "Kết quả VSF vượt giới hạn nhập." };
  const outputs = readCommandOutputs(text);
  if (!outputs) return { error: fullOutput };
  const stack = readStack(outputs[0], target);
  if ("error" in stack) return stack;
  if (!linksMatch(outputs[1], target.links)) return { error: "Đối chiếu cả bốn đầu cổng VSF. Hai đường vật lý trong Link 1 phải Up và nối đúng theo bảng." };
  const mad = verifyMad(outputs[2], target.mad, stack.commander, stack.madMode);
  return "error" in mad ? mad : { commander: stack.commander, serials: stack.serials, ...mad };
}
