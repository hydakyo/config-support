import { validVsfSerial } from "./vsfObservation.ts";

type MemberId = 1 | 2;
type Pair<T> = readonly [T, T];

export const aossStackCommands = ["show stacking detail", "show stacking stack-ports"] as const;
export const aossStackObservationMaxLength = 12_000;

export interface AossStackTarget {
  model: string;
  version: string;
  macs: Pair<string>;
  priorities: Pair<number>;
}

export interface AossStackObservation {
  key: string;
  commander: MemberId;
  serials: [string, string];
}

export function aossStackMac(raw: string): string | undefined {
  const value = raw.trim().toLowerCase();
  if (!/^(?:[0-9a-f]{12}|[0-9a-f]{6}-[0-9a-f]{6}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/.test(value)) return;
  const hex = value.replace(/[:-]/g, "");
  if (hex === "000000000000" || Number.parseInt(hex.slice(0, 2), 16) % 2 !== 0) return;
  return hex.slice(0, 6) + "-" + hex.slice(6);
}

export function aossStackKey(target: AossStackTarget): string {
  return JSON.stringify([target.model.toUpperCase(), target.version.toUpperCase(), target.macs.map(aossStackMac), target.priorities]);
}

const fullOutput = "Dán hai lệnh kiểm tra theo thứ tự từ cùng một console. Giữ nguyên dấu nhắc của từng lệnh và dấu nhắc cuối.";
const prompt = /^([\w.-]+)(?:\([\w./-]+\))?[#>]\s*(.*)$/;

function readCommandOutputs(text: string): string[][] | undefined {
  const normalized = text.replace(/\r\n/g, "\n");
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|--\s*more\s*--/i.test(normalized)) return;
  const outputs: string[][] = [];
  let host: string | undefined;
  let closed = false;
  for (const source of normalized.split("\n")) {
    const line = source.trim().replace(/[ \t\u00a0]+/g, " ");
    if (!line) continue;
    const echo = line.match(prompt);
    const output = outputs.at(-1);
    if (echo) {
      const name = echo[1].toLowerCase();
      if ((host && host !== name) || (output && !output.length)) return;
      host = name;
      const command = echo[2].toLowerCase();
      if (!command) {
        if (closed || !output) return;
        closed = true;
        continue;
      }
      if (command !== aossStackCommands[outputs.length]) return;
      outputs.push([]);
      closed = false;
    } else {
      if (!output || closed) return;
      output.push(line);
    }
  }
  if (outputs.length === aossStackCommands.length && closed) return outputs;
}

const headerKeys = ["stack id", "stack topology", "stack status", "split policy", "software version"];
const memberKeys = ["type", "status", "mac address", "priority", "serial number"];

function readFields(lines: string[], keys: readonly string[]) {
  const fields = new Map<string, string>();
  for (const line of lines) {
    const match = /^([a-z][a-z0-9 ]*?)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (!keys.includes(key)) continue;
    if (fields.has(key)) return;
    fields.set(key, match[2]);
  }
  return fields;
}

function detailPortsMatch(lines: string[], peer: MemberId): boolean {
  const expected = new Set(["1", "2"]);
  let heading = false;
  for (const line of lines) {
    if (/^stack ports\s*-$/i.test(line)) {
      if (heading) return false;
      heading = true;
      continue;
    }
    if (!line.startsWith("#")) continue;
    const row = /^#([12])\s*:\s*active\s*,\s*peer member ([12])$/i.exec(line);
    if (!heading || !row || Number(row[2]) !== peer || !expected.delete(row[1])) return false;
  }
  return heading && expected.size === 0;
}

function stackDetail(lines: string[], target: AossStackTarget): AossStackObservation | { error: string } {
  const header: string[] = [];
  const members = new Map<MemberId, string[]>();
  let block = header;
  for (const line of lines) {
    const member = /^member id\s*:\s*(.*)$/i.exec(line);
    if (!member) {
      block.push(line);
      continue;
    }
    const id = member[1] === "1" ? 1 : member[1] === "2" ? 2 : undefined;
    if (!id || members.has(id)) return { error: "Kết quả stacking phải có đúng member 1 và member 2." };
    block = [];
    members.set(id, block);
  }
  const a = members.get(1);
  const b = members.get(2);
  if (!a || !b) return { error: "Kết quả stacking phải có đúng member 1 và member 2." };

  const fields = readFields(header, headerKeys);
  if (!fields || !/^[a-f0-9]{8}-[a-f0-9]{8}$/i.test(fields.get("stack id") ?? "") ||
    fields.get("stack topology")?.toLowerCase() !== "ring" || fields.get("stack status")?.toLowerCase() !== "active") {
    return { error: "Xác nhận Stack ID hợp lệ, Stack Topology Ring và Stack Status Active." };
  }
  if (fields.get("software version")?.toUpperCase() !== target.version.toUpperCase()) {
    return { error: "Software Version của stack chưa khớp firmware đã chọn." };
  }
  if (fields.get("split policy")?.toLowerCase() !== "one-fragment-up") {
    return { error: "Split Policy cần báo One-Fragment-Up trước khi tải cấu hình dùng chung." };
  }

  const [first, second] = [readFields(a, memberKeys), readFields(b, memberKeys)];
  if ([first, second].some((member) => member?.get("type")?.toUpperCase() !== target.model.toUpperCase())) {
    return { error: "Đối chiếu Type của cả hai member với đúng SKU đã chọn." };
  }
  const [mac1, mac2] = [first, second].map((member) => aossStackMac(member?.get("mac address") ?? ""));
  if (!mac1 || !mac2 || mac1 === mac2 || mac1 !== aossStackMac(target.macs[0]) || mac2 !== aossStackMac(target.macs[1])) {
    return { error: "MAC đọc từ member 1 và member 2 phải khớp thứ tự của hai switch đã nhập." };
  }
  if ([first, second].some((member, index) => member?.get("priority") !== String(target.priorities[index]))) {
    return { error: "Priority của hai member chưa khớp thiết kế." };
  }
  const [serial1, serial2] = [first, second].map((member) => member?.get("serial number") ?? "");
  if (!validVsfSerial(serial1) || !validVsfSerial(serial2) || serial1.toLowerCase() === serial2.toLowerCase()) {
    return { error: "Hai member phải có serial hợp lệ và khác nhau." };
  }
  const [role1, role2] = [first, second].map((member) => member?.get("status")?.toLowerCase());
  const commander = role1 === "commander" && role2 === "standby" ? 1
    : role2 === "commander" && role1 === "standby" ? 2 : undefined;
  if (!commander) return { error: "Hai member cần báo vai trò Commander và Standby." };
  if (!detailPortsMatch(a, 2) || !detailPortsMatch(b, 1)) {
    return { error: "Giữ bảng Stack Ports của từng member. Cả hai cổng trong mỗi bảng phải Active và nối đúng peer." };
  }
  return { key: aossStackKey(target), commander, serials: [serial1, serial2] };
}

function stackPortsMatch(lines: string[]): boolean {
  const [heading, ...rest] = lines;
  if (!/^member stacking port state peer member peer port$/i.test(heading ?? "")) return false;
  const rows = /^-+(?: -+)+$/.test(rest[0] ?? "") ? rest.slice(1) : rest;
  const expected = new Set(["1 1 up 2 2", "1 2 up 2 1", "2 1 up 1 2", "2 2 up 1 1"]);
  return rows.length === expected.size && rows.every((row) => expected.delete(row.toLowerCase()));
}

export function readAossStackObservation(text: string, target: AossStackTarget): AossStackObservation | { error: string } {
  if (text.length > aossStackObservationMaxLength) return { error: "Kết quả stacking vượt giới hạn nhập." };
  const outputs = readCommandOutputs(text);
  if (!outputs) return { error: fullOutput };
  const stack = stackDetail(outputs[0], target);
  if ("error" in stack) return stack;
  if (!stackPortsMatch(outputs[1])) {
    return { error: "Đối chiếu cả bốn đầu cổng stack. Hai cáp phải Up và nối chéo cổng 1 ↔ 2, 2 ↔ 1." };
  }
  return stack;
}
