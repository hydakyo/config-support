import { integerInRange } from "./validator.ts";
import type { FortiEvidence, FortiRecheckTable, ObservedDhcp, ObservedFortilink, ObservedLanSwitch, ObservedMembership, ObservedNtp, ObservedPhysicalInterface } from "./model.ts";

interface DiscoveryEvidence {
  switches: ObservedLanSwitch[];
  fortilink?: string[];
  dhcp: ObservedDhcp[];
  sessionHelpers?: FortiEvidence["sessionHelpers"];
  hasHardwareLanOutput?: true;
  hasSoftwareLanOutput?: true;
  hasHardwareLanTable?: true;
  hasSoftwareLanTable?: true;
  hasBothLanTables?: true;
  hasLanTable?: true;
  fortilinkObject?: ObservedFortilink & { members: string[] };
  hasBoundedFortilinkObject?: true;
  hasManagedFortiSwitches?: boolean;
  hasDhcpTable?: true;
  ntp?: ObservedNtp;
  otherMembership?: ObservedMembership[];
  nonDefaultInterfaces?: string[];
  interfaceObjects?: string[];
  lanInterfaceTypes?: FortiEvidence["lanInterfaceTypes"];
  interfaceParents?: FortiEvidence["interfaceParents"];
  hasFullInterfaceTable?: true;
  physicalInterfaces?: ObservedPhysicalInterface[];
  partialPhysicalInterfaces?: ObservedPhysicalInterface[];
  hasBoundedInterfaceTable?: true;
  sourceHost?: string;
  sourceSerial?: string;
}

type DiscoveryResult = (DiscoveryEvidence & { error?: never }) |
  ({ error: string } & { [Key in keyof DiscoveryEvidence]?: never });

type ConfigFrame = { kind: "config"; name: string; target?: string; entries: Set<string>; sections: Set<string> };
type PhysicalFields = Pick<ObservedPhysicalInterface, "mode" | "hasIpv4" | "hasDhcpRelay" | "hasIpv6"> & {
  secondaryEnabled?: boolean;
  hasSecondaryEntry?: boolean;
  managedByIpam?: boolean;
  hasManagementIpv4?: boolean;
  hasUnnumberedIpv4?: boolean;
};
type EditFrame = { kind: "edit"; name: string; members?: string[]; interface?: string; vdom?: string; interfaceType?: string;
  fortilinkMode?: string; minLinks?: number; vlan?: string; physical?: PhysicalFields; helper?: { name?: string; protocol?: string; port?: string };
  hasCustomAccess?: true;
  sections: Set<string> };
type Frame = ConfigFrame | EditFrame;

export const fortiDiscoveryMaxLength = 200_000;
const hardwareTable = "system virtual-switch";
const softwareTable = "system switch-interface";
const interfaceTable = "system interface";
const dhcpTable = "system dhcp server";
const ntpTable = "system ntp";
const helperTable = "system session-helper";
const managedSwitchTable = "switch-controller managed-switch";
export const fortiCleanupShowCommands: readonly string[] = [interfaceTable, hardwareTable, softwareTable, dhcpTable, ntpTable]
  .map((table) => `show ${table}`);
export const fortiCleanupSessionHelperCommand = `show full-configuration ${helperTable}`;
export const fortiManagedSwitchCommand = `show ${managedSwitchTable}`;
const supportedTables = [hardwareTable, softwareTable, interfaceTable, dhcpTable, ntpTable, helperTable, managedSwitchTable];
const recordTables = [hardwareTable, softwareTable, interfaceTable, dhcpTable, helperTable, managedSwitchTable];
const displayName = /^[\p{L}\p{N}_. -]+$/u;
const unquotedName = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const cliError = /^(?:command fail(?:ed)?\b|command parse error\b|parse error\b|return code\s+-?\d|entry is not found in table\b|permission denied\b|access denied\b|unknown action\b|(?:error|invalid command):)/i;
export const fortiConsolePrompt = /^(?:([A-Za-z0-9_.-]{1,253})([ \t]*(?:\([^()\r\n]*\)[ \t]*)*)|((?:\([^()\r\n]*\)[ \t]*)+))?[ \t]*([#$])[ \t]*(.*)$/;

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

function ipv4Configured(value: string): boolean | undefined {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2})|[ \t]+(\d{1,3}(?:\.\d{1,3}){3}))$/.exec(value);
  if (!match) return;
  const [, address, prefix, mask] = match;
  if (![address, mask].filter(Boolean).every((ip) => ip.split(".").every((octet) => integerInRange(octet, 0, 255)))) return;
  if (prefix !== undefined && !integerInRange(prefix, 0, 32)) return;
  return address !== "0.0.0.0" || (prefix !== "0" && mask !== "0.0.0.0");
}

function readPhysicalField(fields: PhysicalFields, property: string, value: string): boolean {
  if (property === "mode") {
    const tokens = names(value);
    if (fields.mode !== undefined || tokens?.length !== 1) return false;
    const [mode] = tokens;
    fields.mode = mode === "static" || mode === "dhcp" || mode === "pppoe" ? mode : "other";
  } else if (property === "ip" || property === "management-ip" || property === "ipunnumbered") {
    const key = property === "ip" ? "hasIpv4" : property === "management-ip" ? "hasManagementIpv4" : "hasUnnumberedIpv4";
    const configured = ipv4Configured(property === "ipunnumbered" ? value + "/0" : value);
    if (fields[key] !== undefined || configured === undefined) return false;
    fields[key] = configured;
  } else if (property === "secondary-ip") {
    if (fields.secondaryEnabled !== undefined || (value !== "enable" && value !== "disable")) return false;
    fields.secondaryEnabled = value === "enable";
  } else if (property === "dhcp-relay-service") {
    if (fields.hasDhcpRelay !== undefined || !["enable", "disable", "ipsec"].includes(value)) return false;
    fields.hasDhcpRelay = value !== "disable";
  } else if (property === "ip-managed-by-fortiipam") {
    if (fields.managedByIpam !== undefined || !["enable", "disable", "inherit-global"].includes(value)) return false;
    fields.managedByIpam = value === "enable";
  }
  return true;
}

function physicalObservation(entry: EditFrame, complete: boolean): ObservedPhysicalInterface {
  const fields = entry.physical ?? {};
  const hasIpv4 = fields.hasIpv4 || fields.hasManagementIpv4 || fields.hasUnnumberedIpv4;
  if ((entry.vdom && entry.vdom !== "root") || fields.managedByIpam || entry.fortilinkMode === "enable" ||
    (entry.interfaceType && entry.interfaceType !== "physical")) return { name: entry.name, mode: "other" };
  if (entry.interfaceType === "physical" && complete) {
    return {
      name: entry.name,
      mode: fields.mode ?? "static",
      hasIpv4: hasIpv4 ?? false,
      hasSecondaryIpv4: fields.secondaryEnabled ?? (fields.hasSecondaryEntry === true),
      hasDhcpRelay: fields.hasDhcpRelay ?? false,
      hasIpv6: fields.hasIpv6 ?? false,
    };
  }
  return {
    name: entry.name,
    ...(fields.mode && fields.mode !== "static" ? { mode: fields.mode } : {}),
    ...(hasIpv4 ? { hasIpv4: true } : {}),
    ...((fields.secondaryEnabled ?? fields.hasSecondaryEntry) ? { hasSecondaryIpv4: true } : {}),
    ...(fields.hasDhcpRelay ? { hasDhcpRelay: true } : {}),
    ...(fields.hasIpv6 ? { hasIpv6: true } : {}),
  };
}

// A quoted description can span multiple lines. Keep only complete statements when locating a failed read.
export function fortiosStatements(text: string, allowIncompleteTail = false): string[] | undefined {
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
  if (quoted) return allowIncompleteTail ? lines : undefined;
  lines.push(text.slice(start));
  return lines;
}

function showCommand(line: string, context: string | undefined) {
  const command = /^show(?:[ \t]+full(?:-configuration)?)?(?:[ \t]+(.+))?$/i.exec(line);
  if (!command) return;
  const args = command[1] ?? "";
  const invocation = /^(system[ \t]+(?:virtual-switch|switch-interface|interface|dhcp[ \t]+server|ntp|session-helper)|switch-controller[ \t]+managed-switch)(?=[ \t|]|$)/i.exec(args);
  if (invocation) {
    const table = invocation[1].toLowerCase().replace(/[ \t]+/g, " ");
    const tail = args.slice(invocation[1].length).trim();
    const filtered = tail.includes("|");
    const selector = tail.split("|", 1)[0].trim();
    const target = selector ? names(selector) : undefined;
    if (selector && target?.length !== 1) return;
    return { table, complete: !tail, filtered, target: target?.[0], tableLocal: false };
  }
  // The NTP config context has only one top-level record, so a bare show reads all of it.
  if (!args && context?.toLowerCase() === "ntp") return { table: ntpTable, complete: true, filtered: false, tableLocal: true };
}

const portReviewTables = new Map<string, FortiRecheckTable>([
  [interfaceTable, "interfaces"], [hardwareTable, "hardwareLan"], [softwareTable, "softwareLan"], [dhcpTable, "dhcp"], [ntpTable, "ntp"],
  [managedSwitchTable, "managedSwitches"],
]);

export function attemptedFortiPortTables(text: string, host: string): FortiRecheckTable[] {
  const body = text.replace(/\r\n?/g, "\n");
  const lines = fortiosStatements(body, true) ?? [];
  const tables = new Set<FortiRecheckTable>();
  for (const line of lines) {
    const prompt = fortiConsolePrompt.exec(line.trim());
    if (prompt?.[1]?.toLowerCase() !== host.toLowerCase() || prompt[4] !== "#") continue;
    const context = prompt[2]?.trim().match(/\(([^()]+)\)$/)?.[1];
    const show = showCommand(prompt[5], context);
    const table = show && portReviewTables.get(show.table);
    if (table) tables.add(table);
  }
  return [...tables];
}

function reviewContext(context: string, show: NonNullable<ReturnType<typeof showCommand>>): boolean {
  const lower = context.toLowerCase();
  if (show.table === helperTable) return !lower;
  if (!lower || lower === "root" || /^vdom(?:\s*[:=/]\s*|\s+)root$/.test(lower)) return true;
  if (lower === "global") return show.table === hardwareTable || show.table === interfaceTable || show.table === ntpTable;
  return lower === "ntp" && show.tableLocal;
}

export function readFortiDiscovery(text: string, { allowEmptyFortiLink = false, primaryHost, standaloneHost, requestedFortiLinkPorts = [] }: {
  allowEmptyFortiLink?: boolean | "bounded"; primaryHost?: string; standaloneHost?: string; requestedFortiLinkPorts?: readonly string[];
} = {}): DiscoveryResult {
  const switches: ObservedLanSwitch[] = [];
  const dhcp: ObservedDhcp[] = [];
  const sessionHelpers: NonNullable<FortiEvidence["sessionHelpers"]> = [];
  const otherMembership: ObservedMembership[] = [];
  const interfaceObjects = new Set<string>();
  const lanInterfaceTypes: NonNullable<FortiEvidence["lanInterfaceTypes"]> = {};
  const interfaceParents: NonNullable<FortiEvidence["interfaceParents"]> = [];
  const nonDefaultInterfaces = new Set<string>();
  const physicalInterfaces: ObservedPhysicalInterface[] = [];
  const partialPhysicalInterfaces = new Map<string, ObservedPhysicalInterface>();
  const ntp: ObservedNtp = { listen: [], clientEgress: [] };
  let fortilinkObject: DiscoveryEvidence["fortilinkObject"];
  const fail = (error: string) => ({ error } as const);
  const incomplete = "Kết quả chưa đầy đủ hoặc có dòng CLI không đúng cấu trúc. Dán nguyên khối từ config đến end, bỏ phân trang --More--.";
  if (text.length > fortiDiscoveryMaxLength) return fail("Kết quả vượt 200.000 ký tự. Chỉ dán các lệnh show liên quan.");
  if (/--\s*more\s*--|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]/i.test(text)) return fail(incomplete);
  const lines = fortiosStatements(text.replace(/\r\n?/g, "\n"));
  if (!lines) return fail(incomplete);
  const expectedHost = (primaryHost ?? standaloneHost)?.toLowerCase();
  if (standaloneHost) {
    const closing = fortiConsolePrompt.exec(lines.findLast((line) => line.trim())?.trim() ?? "");
    if (closing?.[1]?.toLowerCase() !== expectedHost || closing?.[4] !== "#" || closing[5]) {
      return fail("Dán cả dấu nhắc # sau lệnh show cuối trên đúng console.");
    }
  }

  const frames: Frame[] = [];
  const found = new Set<string>();
  const complete = new Set<string>();
  let fullInterfaceTable = false;
  let interfaceEntriesComplete = true;
  let interfaceHost: string | undefined;
  let interfaceEndVerified = false;
  let pendingInterfaceClose = false;
  let ntpListenSeen = false;
  let command: { table?: string; complete: boolean; filtered: boolean; host?: string; target?: string; contexts?: string[] } | undefined;
  let sourceHost: string | undefined;
  let helperClosingHost: string | undefined;
  let managedSwitchHost: string | undefined;
  let managedSwitchClosingPrompt = false;
  let hasManagedFortiSwitches: boolean | undefined;
  const managedSwitchIncomplete = "Dán toàn bộ show switch-controller managed-switch từ dòng lệnh đến dấu nhắc # của cùng FortiGate trong VDOM root.";
  const wrongVdom = primaryHost
    ? "Dán đầy đủ từng lệnh show kèm prompt trong VDOM root từ Primary " + primaryHost + "."
    : "Dán kết quả show của FortiGate standalone trong VDOM root.";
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
    const prompt = fortiConsolePrompt.exec(line);
    if (managedSwitchClosingPrompt) {
      const contexts = [...(prompt?.[2] ?? "").matchAll(/\(([^()]*)\)/g)].map((match) => match[1].trim());
      if (prompt?.[1]?.toLowerCase() !== managedSwitchHost || prompt?.[4] !== "#" || contexts.some((name) =>
        !/^root$|^vdom(?:\s*[:=/]\s*|\s+)root$/i.test(name) && !(primaryHost && /^primary$/i.test(name)))) {
        return fail(managedSwitchIncomplete);
      }
      managedSwitchClosingPrompt = false;
    }
    if (pendingInterfaceClose) {
      interfaceEndVerified = Boolean(prompt?.[1] && prompt[1].toLowerCase() === interfaceHost && prompt[4] === "#" &&
        (!primaryHost || /^(?:\((?:primary|root)\)[ \t]*){0,2}$/i.test(prompt[2].trim())));
      pendingInterfaceClose = false;
    }
    if (!parent && (prompt || /^sh(?:o|ow)?\b/i.test(line))) {
      if (command?.table === managedSwitchTable) return fail(managedSwitchIncomplete);
      const host = prompt?.[1];
      const promptContexts = (prompt?.[2] ?? prompt?.[3] ?? "").trim();
      const contexts = [...promptContexts.matchAll(/\(([^()]*)\)/g)].map((match) => match[1].trim());
      if (expectedHost && prompt && host?.toLowerCase() !== expectedHost) return fail(wrongVdom);
      if (standaloneHost && (!prompt || prompt[4] !== "#" || command || contexts.some((context) => !/^root$/i.test(context)))) {
        return fail(incomplete);
      }
      if (primaryHost && prompt) {
        const role = contexts.findIndex((name) => /^primary$/i.test(name));
        if (role !== -1) contexts.splice(role, 1);
      }
      const context = contexts.at(-1);
      const requested = (prompt?.[5] ?? line).trim();
      if (helperClosingHost) {
        if (prompt && (!host || host.toLowerCase() !== helperClosingHost.toLowerCase() || contexts.length)) return fail(wrongVdom);
        helperClosingHost = undefined;
      }
      if (/^config[ \t]+vdom$/i.test(requested) || contexts.some((name) => name.toLowerCase() === "vdom")) return fail(wrongVdom);
      if (requested) {
        const show = showCommand(requested, context);
        if (show?.table === managedSwitchTable && prompt?.[4] !== "#") return fail(managedSwitchIncomplete);
        if (standaloneHost && !show) return fail("Dán kết quả các lệnh show được liệt kê trong wizard.");
        if (show && contexts.some((name) => !reviewContext(name, show))) return fail(wrongVdom);
        command = { ...(show ?? { complete: false, filtered: true }), host, contexts };
      }
      continue;
    }

    if (verb === "config") {
      const name = data.replace(/[ \t]+/g, " ");
      if (name === managedSwitchTable && (parent || command?.table !== managedSwitchTable || !command.host || !command.complete)) {
        return fail(managedSwitchIncomplete);
      }
      if (name === helperTable && (parent || command?.table !== helperTable || !command.host || !command.complete || command.contexts?.length)) {
        return fail("Dán toàn bộ show system session-helper, kèm dòng lệnh có hostname từ console cấp ngoài cùng của FortiGate standalone.");
      }
      if (table === helperTable && parent) return fail(incomplete);
      const ntpServers = frames.length === 1 && table === ntpTable && name === "ntpserver";
      const ipv6Options = frames.length === 3 && table === interfaceTable && parent?.name === "ipv6" &&
        ["ip6-extra-addr", "ip6-prefix-list", "ip6-delegated-prefix-list"].includes(name);
      if (!name || (parent?.kind === "config" && !(ntpServers || ipv6Options))) return fail(incomplete);
      if (parent?.sections.has(name)) return fail(incomplete);
      parent?.sections.add(name);
      if (standaloneHost && !parent && !supportedTables.includes(name)) return fail(incomplete);
      if (!parent && supportedTables.includes(name)) {
        if (expectedHost && command?.host?.toLowerCase() !== expectedHost) return fail(wrongVdom);
        if (found.has(name)) return fail("Có nhiều khối kết quả cho cùng một lệnh. Giữ một khối mới nhất cho mỗi lệnh.");
        if (command && !command.table) {
          return fail("Dùng tên đầy đủ của lệnh show cho bảng đang kiểm tra, hoặc dán nguyên khối từ config đến end.");
        }
        if (command?.table && command.table !== name) return fail(incomplete);
        if (command?.host) {
          if (sourceHost && sourceHost.toLowerCase() !== command.host.toLowerCase()) {
            return fail("Kết quả có nhiều hostname. Dán lại các bảng show của cùng một FortiGate.");
          }
          sourceHost ??= command.host;
        }
        if (name === ntpTable && command && !command.complete) {
          return fail("Dán toàn bộ kết quả show system ntp để đối chiếu interface và chế độ NTP.");
        }
        if (name === helperTable) helperClosingHost = command?.host;
        if (name === managedSwitchTable) managedSwitchHost = command?.host?.toLowerCase();
        found.add(name);
        if (!command || command.complete) complete.add(name);
        if (name === interfaceTable) {
          interfaceHost = command?.host?.toLowerCase();
          fullInterfaceTable = Boolean(command?.complete);
          interfaceEntriesComplete = !command?.filtered;
          if (command?.filtered && command.target) {
            partialPhysicalInterfaces.set(command.target, { name: command.target });
          }
        }
      }
      if (name.toLowerCase() === "vdom") return fail(wrongVdom);
      const target = parent ? undefined : command?.target;
      if (!parent) command = undefined;
      frames.push({ kind: "config", name, target, entries: new Set(), sections: new Set() });
    } else if (verb === "edit") {
      if (!data || parent?.kind !== "config" || parent.name === ntpTable) return fail(incomplete);
      const name = data.startsWith('"') && data.endsWith('"') ? data.slice(1, -1) : data;
      const isObject = frames.length === 1 && [hardwareTable, softwareTable, interfaceTable].includes(parent.name);
      const isHardwarePort = table === hardwareTable && frames.length === 3 && parent.name === "port";
      if ((isObject || isHardwarePort) && names(data)?.length !== 1) return fail(incomplete);
      if (parent.target && name !== parent.target) return fail(incomplete);
      if (parent.entries.has(name)) return fail(incomplete);
      parent.entries.add(name);
      frames.push({ kind: "edit", name, sections: new Set() });
    } else if (line === "end") {
      if (parent?.kind !== "config") return fail(incomplete);
      if (parent.target && !parent.entries.has(parent.target) && !(parent.name === interfaceTable && !interfaceEntriesComplete)) return fail(incomplete);
      if (frames.length === 1 && parent.name === interfaceTable && interfaceHost) pendingInterfaceClose = true;
      if (frames.length === 1 && parent.name === managedSwitchTable) {
        hasManagedFortiSwitches = parent.entries.size > 0;
        managedSwitchClosingPrompt = true;
      }
      frames.pop();
    } else if (line === "next") {
      if (parent?.kind !== "edit") return fail(incomplete);
      const owner = frames.at(-2);
      const entry = frames[1];
      if (table === interfaceTable && entry?.kind === "edit") {
        if (frames.length === 4 && owner?.name === "secondaryip") {
          (entry.physical ??= {}).hasSecondaryEntry = true;
        }
        if (frames.length === 5 && frames[2].name === "ipv6" && owner?.name === "ip6-extra-addr") {
          (entry.physical ??= {}).hasIpv6 = true;
        }
      }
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
        const physical = physicalObservation(parent, interfaceEntriesComplete);
        if (interfaceEntriesComplete && (parent.interfaceType || physical.mode === "other")) physicalInterfaces.push(physical);
        else partialPhysicalInterfaces.set(physical.name, physical);
        if (parent.interface && parent.name !== parent.interface && parent.interfaceType !== "physical") {
          interfaceParents.push({ name: parent.name, parent: parent.interface });
        }
        const rootFortilink = parent.name === "fortilink" && (!parent.vdom || parent.vdom === "root");
        const managed = parent.fortilinkMode === "enable";
        const listedMembers = parent.members?.length ? parent.members : undefined;
        if (rootFortilink && interfaceEntriesComplete) {
          const aggregate = parent.interfaceType === "aggregate";
          if (aggregate && !listedMembers) {
            if (!managed || !allowEmptyFortiLink) return fail(incomplete);
          }
          fortilinkObject = { members: listedMembers ?? [], active: managed && aggregate,
            ...(aggregate && parent.minLinks !== undefined ? { minLinks: parent.minLinks } : {}),
            ...(parent.hasCustomAccess ? { hasCustomAccess: true } : {}) };
        }
        if (parent.name === "lan" || parent.name === "internal") {
          const type = parent.interfaceType === "hard-switch" ? "hardware" : parent.interfaceType === "switch" ? "software"
            : parent.interfaceType ? "other" : undefined;
          if (interfaceEntriesComplete && type) lanInterfaceTypes[parent.name] = type;
          if (type === "other" || parent.interface || managed || (parent.vdom && parent.vdom !== "root")) nonDefaultInterfaces.add(parent.name);
        }
        const members = listedMembers ?? (managed && parent.interfaceType !== "aggregate" ? [parent.name] : []);
        if ((!rootFortilink || (managed && !listedMembers) || !interfaceEntriesComplete) && members.length) {
          otherMembership.push({ source: "interface", name: parent.name, members });
        }
      } else if (frames.length === 2 && table === dhcpTable) {
        if (!parent.interface || !integerInRange(parent.name, 1, 4294967295)) return fail(incomplete);
        dhcp.push({ id: parent.name, interface: parent.interface });
      } else if (frames.length === 2 && table === helperTable) {
        const { name, protocol, port } = parent.helper ?? {};
        if (!name || !integerInRange(parent.name, 1, 4294967295)) return fail(incomplete);
        sessionHelpers.push({ id: parent.name, name, protocol, port });
      } else if (table === ntpTable && frames.length === 3 && owner?.name === "ntpserver" && parent.interface) {
        ntp.clientEgress.push(parent.interface);
      }
      frames.pop();
    } else if (verb === "set" && parent) {
      const [, property, value = ""] = /^(\S+)(?:[ \t]+([\s\S]*))?$/.exec(data) ?? [];
      if (!property) return fail(incomplete);
      const fortilinkEntry = frames[1];
      const fortilinkAccess = table === interfaceTable && fortilinkEntry?.kind === "edit" && fortilinkEntry.name === "fortilink" &&
        ((frames.length === 2 && property === "allowaccess") ||
          (frames.length === 3 && parent.name === "ipv6" && property === "ip6-allowaccess"));
      if (fortilinkAccess) {
        const methods = names(value, 20, true);
        if (!methods) return fail(incomplete);
        if (methods.some((method) => method !== "ping" && method !== "fabric")) fortilinkEntry.hasCustomAccess = true;
      } else if (parent.kind === "edit" && frames.length === 2) {
        if (property === "member" && (table === softwareTable || table === interfaceTable)) {
          const members = names(value, 15, true);
          if (!members || parent.members) return fail(incomplete);
          parent.members = members;
        } else if (property === "min-links" && table === interfaceTable && parent.name === "fortilink") {
          if (parent.minLinks !== undefined || !integerInRange(value, 1, 32)) return fail(incomplete);
          parent.minLinks = Number(value);
        } else if ((table === softwareTable || table === hardwareTable || table === interfaceTable) &&
          (property === "vdom" || property === "type" || property === "fortilink" || table === hardwareTable && property === "vlan")) {
          const key = property === "type" ? "interfaceType" : property === "fortilink" ? "fortilinkMode" : property;
          const tokens = names(value);
          if (tokens?.length !== 1 || parent[key] !== undefined) return fail(incomplete);
          if ((key === "vlan" && !integerInRange(tokens[0], 0, 4294967295)) ||
            (key === "fortilinkMode" && tokens[0] !== "enable" && tokens[0] !== "disable")) return fail(incomplete);
          parent[key] = tokens[0];
        } else if ((table === dhcpTable || table === interfaceTable) && property === "interface") {
          const tokens = names(value, 15, table === interfaceTable);
          if (parent.interface !== undefined || !tokens || tokens.length > 1) return fail(incomplete);
          parent.interface = tokens[0] ?? "";
        } else if (table === helperTable) {
          const helper = parent.helper ??= {};
          if (property !== "name" && property !== "protocol" && property !== "port" || helper[property] !== undefined) return fail(incomplete);
          const tokens = property === "name" ? names(value) : undefined;
          const token = tokens?.[0] ?? value;
          if (!token || (property === "name" ? tokens?.length !== 1 || !/^[a-z0-9][a-z0-9-]{0,14}$/.test(token)
            : !integerInRange(token, 0, property === "protocol" ? 255 : 65535))) return fail(incomplete);
          helper[property] = token;
        } else if (table === interfaceTable && !readPhysicalField(parent.physical ??= {}, property.toLowerCase(), value)) {
          return fail(incomplete);
        }
      } else if (table === interfaceTable && frames.length === 3 && parent.kind === "config" && parent.name === "ipv6") {
        const entry = frames[1];
        if (entry.kind === "edit" && (
          property === "ip6-address" && !/^(?:::|0(?::0){7})\/0$/.test(value) ||
          property === "ip6-mode" && value !== "static" ||
          (property === "autoconf" || property === "dhcp6-prefix-delegation" || property === "dhcp6-relay-service" ||
            property === "ip6-send-adv") && value !== "disable"
        )) (entry.physical ??= {}).hasIpv6 = true;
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
      } else if (parent.kind === "config" && frames.length === 1 && table && recordTables.includes(table)) return fail(incomplete);
    } else if ((parent && !line.startsWith("#")) || (standaloneHost && !parent)) return fail(incomplete);
  }

  if (frames.length) return fail(incomplete);
  if (managedSwitchClosingPrompt || command?.table === managedSwitchTable) return fail(managedSwitchIncomplete);
  if (allowEmptyFortiLink === "bounded" && !interfaceEndVerified && (fortilinkObject ? !fortilinkObject.members.length
    : fullInterfaceTable && requestedFortiLinkPorts.length > 0)) {
    return fail("Để xác nhận FortiLink chưa có member, dán từ lệnh show system interface fortilink có hostname đến dấu nhắc # tiếp theo trên cùng console.");
  }
  if (!found.size) return fail("Không tìm thấy khối config của các lệnh show được hỗ trợ.");
  if (fullInterfaceTable && !interfaceObjects.size) return fail(incomplete);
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
    ...(fortilinkObject ? { fortilinkObject, ...(interfaceEndVerified ? { hasBoundedFortilinkObject: true as const } : {}) } : {}),
    ...(hasManagedFortiSwitches === undefined ? {} : { hasManagedFortiSwitches }),
    ...(complete.has(dhcpTable) ? { hasDhcpTable: true as const } : {}),
    ...(complete.has(helperTable) ? { sessionHelpers } : {}),
    ...(complete.has(ntpTable) ? { ntp } : {}),
    ...(otherMembership.length ? { otherMembership } : {}),
    ...(nonDefaultInterfaces.size ? { nonDefaultInterfaces: [...nonDefaultInterfaces] } : {}),
    ...(interfaceObjects.size ? { interfaceObjects: [...interfaceObjects] } : {}),
    ...(Object.keys(lanInterfaceTypes).length ? { lanInterfaceTypes } : {}),
    ...(interfaceParents.length ? { interfaceParents } : {}),
    ...(fullInterfaceTable && interfaceEndVerified ? { hasBoundedInterfaceTable: true as const } : {}),
    ...(fullInterfaceTable && interfaceObjects.size ? { hasFullInterfaceTable: true as const } : {}),
    ...(physicalInterfaces.length ? { physicalInterfaces } : {}),
    ...(partialPhysicalInterfaces.size ? { partialPhysicalInterfaces: [...partialPhysicalInterfaces.values()] } : {}),
    ...(sourceHost ? { sourceHost } : {}) };
}
