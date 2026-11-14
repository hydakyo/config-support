import { integerInRange } from "./validator.ts";
import type { ObservedDhcp, ObservedLanSwitch, ObservedMembership, ObservedNtp } from "./model.ts";

interface DiscoveryEvidence {
  switches: ObservedLanSwitch[];
  fortilink?: string[];
  dhcp: ObservedDhcp[];
  hasHardwareLanOutput?: true;
  hasSoftwareLanOutput?: true;
  hasHardwareLanTable?: true;
  hasSoftwareLanTable?: true;
  hasBothLanTables?: true;
  hasLanTable?: true;
  fortilinkObject?: { members: string[]; active: boolean };
  hasDhcpTable?: true;
  ntp?: ObservedNtp;
  otherMembership?: ObservedMembership[];
  nonDefaultInterfaces?: string[];
  interfaceObjects?: string[];
  hasFullInterfaceTable?: true;
}

type DiscoveryResult = (DiscoveryEvidence & { error?: never }) |
  ({ error: string } & { [Key in keyof DiscoveryEvidence]?: never });

type ConfigFrame = { kind: "config"; name: string; entries: Set<string>; sections: Set<string> };
type EditFrame = { kind: "edit"; name: string; members?: string[]; interface?: string; vdom?: string; interfaceType?: string;
  fortilinkMode?: string; vlan?: string; sections: Set<string> };
type Frame = ConfigFrame | EditFrame;

export const fortiDiscoveryMaxLength = 200_000;
const hardwareTable = "system virtual-switch";
const softwareTable = "system switch-interface";
const interfaceTable = "system interface";
const dhcpTable = "system dhcp server";
const ntpTable = "system ntp";
const supportedTables = [hardwareTable, softwareTable, interfaceTable, dhcpTable, ntpTable];
const displayName = /^[\p{L}\p{N}_. -]+$/u;
const unquotedName = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const cliError = /^(?:command fail(?:ed)?\b|command parse error\b|parse error\b|return code\s+-?\d|entry is not found in table\b|permission denied\b|access denied\b|unknown action\b|(?:error|invalid command):)/i;

function names(value: string, maxLength = 15, allowEmpty = false): string[] | undefined {
  if (allowEmpty && value === '""') return [];
  const decoded: string[] = [];
  let cursor = 0;
  for (const match of value.matchAll(/(?:"([^"\r\n]*)"|([^\s"]+))(?:[ \t]+|$)/g)) {
    if (match.index !== cursor) return;
    cursor += match[0].length;
    const quoted = match[1] !== undefined;
    const name = match[1] ?? match[2];
    if (name.length > maxLength || name !== name.trim() || !(quoted ? displayName : unquotedName).test(name)) return;
    decoded.push(name);
  }
  if (decoded.length && cursor === value.length && new Set(decoded).size === decoded.length) return decoded;
}

// A quoted description can span multiple lines. Treat it as one CLI statement.
function statements(text: string): string[] | undefined {
  const lines: string[] = [];
  let quoted = false;
  let escaped = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (escaped) escaped = false;
    else if (quoted && char === "\\") escaped = true;
    else if (char === '"') quoted = !quoted;
    else if (char === "\n" && !quoted) {
      lines.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (quoted) return;
  lines.push(text.slice(start));
  return lines;
}

function showCommand(line: string) {
  const command = /^(?:(?:[\w.-]+(?:[ \t]+\([^\r\n)]*\))?|\([^\r\n)]*\))?[ \t]*#[ \t]*)?show(?:[ \t]+full(?:-configuration)?)?(?:[ \t]+(.+))?$/i.exec(line);
  if (!command) return;
  const args = command[1]?.split(/\s+/).join(" ").toLowerCase() ?? "";
  const table = supportedTables.find((name) => args === name || args.startsWith(`${name} `) || args.startsWith(`${name}|`));
  return { table, complete: Boolean(table && args === table), filtered: args.includes("|") };
}

export function readFortiDiscovery(text: string): DiscoveryResult {
  const switches: ObservedLanSwitch[] = [];
  const dhcp: ObservedDhcp[] = [];
  const otherMembership: ObservedMembership[] = [];
  const interfaceObjects = new Set<string>();
  const nonDefaultInterfaces = new Set<string>();
  const ntp: ObservedNtp = { listen: [], clientEgress: [] };
  let fortilinkObject: { members: string[]; active: boolean } | undefined;
  const fail = (error: string) => ({ error } as const);
  const incomplete = "Kết quả chưa đầy đủ hoặc có dòng CLI không đúng cấu trúc. Dán nguyên khối từ config đến end, bỏ phân trang --More--.";
  if (text.length > fortiDiscoveryMaxLength) return fail("Kết quả vượt 200.000 ký tự. Chỉ dán các lệnh show liên quan.");
  if (/--\s*more\s*--|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]/i.test(text)) return fail(incomplete);
  const lines = statements(text.replace(/\r\n?/g, "\n"));
  if (!lines) return fail(incomplete);

  const frames: Frame[] = [];
  const found = new Set<string>();
  const complete = new Set<string>();
  let fullInterfaceTable = false;
  let interfaceEntriesComplete = true;
  let ntpListenSeen = false;
  let command: ReturnType<typeof showCommand>;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const statement = /^(\S+)(?:[ \t]+([\s\S]*))?$/.exec(line);
    if (!statement) return fail(incomplete);
    const [, verb, data = ""] = statement;
    const parent = frames.at(-1);
    const table = frames[0]?.name;
    if (cliError.test(line)) {
      return fail("Kết quả có lỗi CLI. Chạy lại lệnh show cần kiểm tra rồi dán kết quả thành công.");
    }
    const show = !parent && showCommand(line);
    if (show) {
      command = show;
      continue;
    }

    if (verb === "config") {
      const name = data.replace(/[ \t]+/g, " ");
      if (!name || (parent?.kind === "config" && !(frames.length === 1 && table === ntpTable && name === "ntpserver"))) return fail(incomplete);
      if (parent?.sections.has(name)) return fail(incomplete);
      parent?.sections.add(name);
      if (!parent && supportedTables.includes(name)) {
        if (found.has(name)) return fail("Có nhiều khối kết quả cho cùng một lệnh. Giữ một khối mới nhất cho mỗi lệnh.");
        if (command?.table && command.table !== name) return fail(incomplete);
        if (name === ntpTable && command && !command.complete) {
          return fail("Dán toàn bộ kết quả show system ntp để đối chiếu interface và chế độ NTP.");
        }
        found.add(name);
        if (!command || command.complete) complete.add(name);
        if (name === interfaceTable && command?.complete) fullInterfaceTable = true;
        if (name === interfaceTable && command && (command.filtered || !command.table)) interfaceEntriesComplete = false;
      }
      if (!parent) command = undefined;
      frames.push({ kind: "config", name, entries: new Set(), sections: new Set() });
    } else if (verb === "edit") {
      if (!data || parent?.kind !== "config" || parent.name === ntpTable) return fail(incomplete);
      const name = data.startsWith('"') && data.endsWith('"') ? data.slice(1, -1) : data;
      const isObject = frames.length === 1 && [hardwareTable, softwareTable, interfaceTable].includes(parent.name);
      const isHardwarePort = table === hardwareTable && frames.length === 3 && parent.name === "port";
      if ((isObject || isHardwarePort) && names(data)?.length !== 1) return fail(incomplete);
      if (parent.entries.has(name)) return fail(incomplete);
      parent.entries.add(name);
      frames.push({ kind: "edit", name, sections: new Set() });
    } else if (line === "end") {
      if (parent?.kind !== "config") return fail(incomplete);
      frames.pop();
    } else if (line === "next") {
      if (parent?.kind !== "edit") return fail(incomplete);
      const owner = frames.at(-2);
      const entry = frames[1];
      if (table === hardwareTable && frames.length === 4 && owner?.name === "port" && entry?.kind === "edit") {
        (entry.members ??= []).push(parent.name);
      }
      if (frames.length === 2 && (table === hardwareTable || table === softwareTable)) {
        const type = table === hardwareTable ? "hardware" : "software";
        const members = parent.members ?? [];
        const plainSwitch = type === "hardware" ? (!parent.vlan || parent.vlan === "0") : (!parent.interfaceType || parent.interfaceType === "switch");
        if ((parent.name === "lan" || parent.name === "internal") && plainSwitch && (!parent.vdom || parent.vdom === "root") && complete.has(table)) {
          if (!members.length) return fail(incomplete);
          switches.push({ type, name: parent.name, members });
        } else otherMembership.push({ source: type, name: parent.name, members });
      } else if (frames.length === 2 && table === interfaceTable) {
        if (interfaceEntriesComplete) interfaceObjects.add(parent.name);
        const rootFortilink = parent.name === "fortilink" && (!parent.vdom || parent.vdom === "root");
        const managed = parent.fortilinkMode === "enable";
        const listedMembers = parent.members?.length ? parent.members : undefined;
        if (rootFortilink && interfaceEntriesComplete) {
          if (parent.interfaceType === "aggregate" && !listedMembers) return fail(incomplete);
          fortilinkObject = { members: listedMembers ?? [], active: managed && parent.interfaceType === "aggregate" };
        }
        if ((parent.name === "lan" || parent.name === "internal") && (managed || parent.vdom && parent.vdom !== "root")) {
          nonDefaultInterfaces.add(parent.name);
        }
        const members = listedMembers ?? (managed ? [parent.name] : []);
        if ((!rootFortilink || (managed && !listedMembers) || !interfaceEntriesComplete) && members.length) {
          otherMembership.push({ source: "interface", name: parent.name, members });
        }
      } else if (frames.length === 2 && table === dhcpTable) {
        if (!parent.interface || !integerInRange(parent.name, 1, 4294967295)) return fail(incomplete);
        dhcp.push({ id: parent.name, interface: parent.interface });
      } else if (table === ntpTable && frames.length === 3 && owner?.name === "ntpserver" && parent.interface) {
        ntp.clientEgress.push(parent.interface);
      }
      frames.pop();
    } else if (verb === "set" && parent) {
      const [, property, value = ""] = /^(\S+)(?:[ \t]+([\s\S]*))?$/.exec(data) ?? [];
      if (!property) return fail(incomplete);
      if (parent.kind === "edit" && frames.length === 2) {
        if (property === "member" && (table === softwareTable || table === interfaceTable)) {
          const members = names(value, 15, true);
          if (!members || parent.members) return fail(incomplete);
          parent.members = members;
        } else if ((table === softwareTable || table === hardwareTable || table === interfaceTable) &&
          (property === "vdom" || property === "type" || property === "fortilink" || table === hardwareTable && property === "vlan")) {
          const key = property === "type" ? "interfaceType" : property === "fortilink" ? "fortilinkMode" : property;
          const tokens = names(value);
          if (tokens?.length !== 1 || parent[key] !== undefined) return fail(incomplete);
          if ((key === "vlan" && !integerInRange(tokens[0], 0, 4294967295)) ||
            (key === "fortilinkMode" && tokens[0] !== "enable" && tokens[0] !== "disable")) return fail(incomplete);
          parent[key] = tokens[0];
        } else if (table === dhcpTable && property === "interface") {
          const tokens = names(value, 15);
          if (parent.interface || tokens?.length !== 1) return fail(incomplete);
          parent.interface = tokens[0];
        }
      } else if (table === ntpTable && frames.length === 1) {
        if (property === "interface") {
          const listen = names(value, 79, true);
          if (!listen || ntpListenSeen) return fail(incomplete);
          ntp.listen = listen;
          ntpListenSeen = true;
        } else if (property === "server-mode") {
          if (ntp.serverMode || (value !== "enable" && value !== "disable")) return fail(incomplete);
          ntp.serverMode = value;
        }
      } else if (table === ntpTable && frames.length === 3 && parent.kind === "edit" && frames[1].name === "ntpserver" && property === "interface") {
        const tokens = names(value, 15, true);
        if (parent.interface !== undefined || !tokens || tokens.length > 1) return fail(incomplete);
        parent.interface = tokens[0] ?? "";
      } else if (parent.kind === "config") return fail(incomplete);
    } else if (parent && !line.startsWith("#")) return fail(incomplete);
  }

  if (frames.length) return fail(incomplete);
  if (!found.size) return fail("Không tìm thấy khối config của các lệnh show được hỗ trợ.");
  for (const entry of switches.filter(({ name }) => nonDefaultInterfaces.has(name))) {
    otherMembership.push({ source: entry.type, name: entry.name, members: entry.members });
  }
  const observedSwitches = switches.filter(({ name }) => !nonDefaultInterfaces.has(name));
  const lanEntries = [...observedSwitches, ...otherMembership.filter(({ source }) => source !== "interface")];
  const memberNames = [...observedSwitches.flatMap(({ members }) => members), ...(fortilinkObject?.members ?? []),
    ...otherMembership.flatMap(({ members }) => members)];
  if (new Set(memberNames).size !== memberNames.length || new Set(lanEntries.map(({ name }) => name)).size !== lanEntries.length) {
    return fail("Kết quả có membership trùng hoặc cùng tên LAN switch ở hai bảng. Dán lại kết quả hiện tại từ cùng một FortiGate.");
  }

  const hasHardwareLanTable = complete.has(hardwareTable);
  const hasSoftwareLanTable = complete.has(softwareTable);
  const fortilink = fortilinkObject?.active && fortilinkObject.members.length ? fortilinkObject.members : undefined;
  ntp.clientEgress = [...new Set(ntp.clientEgress)];
  return { switches: observedSwitches, fortilink, dhcp,
    ...(found.has(hardwareTable) ? { hasHardwareLanOutput: true as const } : {}),
    ...(found.has(softwareTable) ? { hasSoftwareLanOutput: true as const } : {}),
    ...(hasHardwareLanTable ? { hasHardwareLanTable: true as const } : {}),
    ...(hasSoftwareLanTable ? { hasSoftwareLanTable: true as const } : {}),
    ...(hasHardwareLanTable && hasSoftwareLanTable ? { hasBothLanTables: true as const } : {}),
    ...(hasHardwareLanTable || hasSoftwareLanTable ? { hasLanTable: true as const } : {}),
    ...(fortilinkObject ? { fortilinkObject } : {}),
    ...(complete.has(dhcpTable) ? { hasDhcpTable: true as const } : {}),
    ...(complete.has(ntpTable) ? { ntp } : {}),
    ...(otherMembership.length ? { otherMembership } : {}),
    ...(nonDefaultInterfaces.size ? { nonDefaultInterfaces: [...nonDefaultInterfaces] } : {}),
    ...(interfaceObjects.size ? { interfaceObjects: [...interfaceObjects] } : {}),
    ...(fullInterfaceTable && interfaceObjects.size ? { hasFullInterfaceTable: true as const } : {}) };
}
