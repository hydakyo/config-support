import { fortiLinkObservationMaxLength, fortiLinkPrimaryContext, validFortiLinkSwitchId } from "./fortiLinkObservation.ts";
import { validHostname } from "./validator.ts";

export const fortiLinkMclagIclCommand = "diagnose switch-controller switch-info mclag icl";
export const fortiLinkMclagConsistencyCommand = "diagnose switch-controller switch-info mclag peer-consistency-check";
export const fortiLinkMclagLagCommand = "diagnose netlink aggregate name fortilink";

type PortPair = readonly [string, string];
type SwitchTarget = { serial: string; ports: PortPair };
type ConsoleTarget = { hostname: string; haPrimary?: true };
type IclTarget = ConsoleTarget & { a: SwitchTarget; b: SwitchTarget };
type Verified = { verified: true; error?: never } | { error: string; verified?: never };

const prompt = /^([a-z0-9_.-]+)((?: ?\([a-z0-9_.-]+\)){0,2}) ?# *(.*)$/i;
const anyPrompt = /^(?:[a-z0-9_.-]+(?: ?\([a-z0-9_.-]+\))* ?)?[#>](?:\s|$)/i;
const incompleteOutput = /[^\x09\x0a\x0d\x20-\x7e]|-- *more *--|\b(?:command fail(?:ed)?|(?:peer )?software mismatch)\b|\|/i;
const managedHeader = /^Managed Switch *: ([A-Z0-9]{16})(?: \d+(?: [a-z0-9_.-]+)?)?$/i;
const autoIclName = /^_FlInK\d+_ICL\d+_$/i;
const switchPort = /^port([1-9]\d{0,2})$/;
const lagPort = /^[a-z][a-z0-9._-]{0,14}$/;
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

function readOutput(text: string, { hostname, haPrimary }: ConsoleTarget, command: string) {
  if (!validHostname(hostname) || text.length > fortiLinkObservationMaxLength || incompleteOutput.test(text)) return;
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean);
  const opening = prompt.exec(lines.shift() ?? "");
  const closing = prompt.exec(lines.pop() ?? "");
  const context = (labels: string) => haPrimary ? fortiLinkPrimaryContext(labels) : /^ ?\(root\)$/i.test(labels) ? "root" : labels === "" ? "" : undefined;
  const openingContext = opening && context(opening[2]);
  if (!opening || !closing || opening[1].toLowerCase() !== hostname.toLowerCase() ||
      closing[1].toLowerCase() !== opening[1].toLowerCase() || openingContext === undefined || openingContext !== context(closing[2]) ||
      opening[3].toLowerCase() !== command || closing[3] || !lines.length ||
      lines.some((line) => anyPrompt.test(line) || /^(?:diagnose|diag|execute|show|get) /i.test(line))) return;
  return { lines, primaryPrompt: Boolean(openingContext.split(" ").includes("primary")) };
}

function incomplete(command: string): Verified {
  return { error: `Dán toàn bộ kết quả lệnh \`${command}\` trong VDOM root, kèm prompt đầu và cuối của đúng FortiGate. Bỏ lọc và phân trang.` };
}

function uniqueField(lines: readonly string[], label: string, separator: " " | ": ") {
  const prefix = label + separator;
  const values = lines.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  return values.length === 1 ? values[0] : undefined;
}

function validMac(value?: string) {
  return Boolean(value && macPattern.test(value) && value !== "00:00:00:00:00:00" &&
    parseInt(value.slice(0, 2), 16) % 2 === 0);
}

function membersMatch(actual: readonly string[], expected: PortPair) {
  return new Set(expected).size === 2 && actual.length === 2 && expected.every((member) => actual.includes(member));
}

function readSections(lines: readonly string[], header: RegExp, headerStart: RegExp) {
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines) {
    const match = header.exec(line);
    if (match) {
      if (sections.has(match[1])) return;
      current = [];
      sections.set(match[1], current);
    } else {
      if (!current || headerStart.test(line)) return;
      current.push(line);
    }
  }
  return sections.size === 2 ? sections : undefined;
}

function readManagedPair(text: string, target: IclTarget, command: string) {
  if (target.a.serial === target.b.serial || !validFortiLinkSwitchId(target.a.serial) ||
      !validFortiLinkSwitchId(target.b.serial) || ![...target.a.ports, ...target.b.ports].every((port) => switchPort.test(port))) return;
  const lines = readOutput(text, target, command)?.lines;
  if (!lines || !/^Vdom: root$/i.test(lines[0])) return;
  const sections = readSections(lines.slice(1), managedHeader, /^Managed Switch\b/i);
  const a = sections?.get(target.a.serial);
  const b = sections?.get(target.b.serial);
  return a && b ? { a, b } : undefined;
}

function exactIclPorts(value: string | undefined, expected: PortPair) {
  if (!value) return false;
  const range = /^(?:port)?([1-9]\d{0,2}) *- *(?:port)?([1-9]\d{0,2})$/.exec(value);
  const ports = range && Number(range[2]) - Number(range[1]) === 1 ? range.slice(1) : value.split(/ *, */);
  return membersMatch(ports.map((port) => port.startsWith("port") ? port : "port" + port), expected);
}

function positiveUptime(value: string | undefined) {
  const spans = /^(\d+) days? (\d+)h: *(\d+)m: *(\d+)s$/.exec(value ?? "");
  return Boolean(spans && spans.slice(1).some((part) => Number(part) > 0));
}

function positiveInteger(value = "") { return /^[1-9]\d*$/.test(value); }

function peerIcl(lines: readonly string[], local: SwitchTarget, remote: SwitchTarget) {
  const [head] = lines;
  if (!autoIclName.test(head) || lines.filter((line) => autoIclName.test(line)).length !== 1) return;
  const countersAt = lines.indexOf("Counters");
  if (countersAt < 1 || countersAt !== lines.lastIndexOf("Counters")) return;
  const activity = lines.slice(countersAt + 1);
  const details = lines.slice(1, countersAt);
  const field = (label: string) => uniqueField(details, label, " ");
  const stpMac = field("MCLAG-STP-mac")?.toLowerCase();
  const protection = field("split-brain")?.toLowerCase();
  const tx = activity.flatMap((line) => /^transmi(?:t|tt)ed keepalive packets ([0-9]+)$/.exec(line)?.slice(1) ?? []);
  if (field("local-serial-number") !== local.serial || field("peer-serial-number") !== remote.serial ||
      !exactIclPorts(field("icl-ports"), local.ports) || !validMac(stpMac) ||
      !positiveUptime(field("Local uptime")) || !positiveUptime(field("Peer uptime")) ||
      (protection !== "normal" && protection !== "disabled") ||
      !positiveInteger(uniqueField(activity, "received keepalive packets", " ")) || tx.length !== 1 || !positiveInteger(tx[0])) return;
  return { stpMac, protection };
}

export function readFortiLinkMclagIcl(text: string, target: IclTarget): Verified {
  const received = readManagedPair(text, target, fortiLinkMclagIclCommand);
  if (!received) return incomplete(fortiLinkMclagIclCommand);
  const a = peerIcl(received.a, target.a, target.b);
  const b = peerIcl(received.b, target.b, target.a);
  if (!a || !b || a.stpMac !== b.stpMac || a.protection !== b.protection) {
    return { error: "Đối chiếu hai serial và dải cổng ICL, cùng địa chỉ MCLAG-STP, trạng thái split-brain và bộ đếm keepalive trên cả hai switch." };
  }
  return { verified: true };
}

function consistentIcl(lines: readonly string[], local: PortPair, remote: PortPair) {
  const headings = "mclag-trunk-name peer-config lacp-state stp-state local-ports remote-ports";
  if (lines.filter((line) => line === headings).length !== 1) return false;
  const heading = lines.indexOf(headings);
  if (lines.slice(0, heading).some((line) => /\bmclag-split-brain-/.test(line) && !/\bOK$/i.test(line))) return false;
  const rows = lines.slice(heading + 1).map((line) => line.split(" "))
    .filter(([name]) => name.endsWith("*") || autoIclName.test(name));
  if (rows.length !== 1) return false;
  const [label, peer, lacp, stp, ...ports] = rows[0];
  return label.endsWith("*") && autoIclName.test(label.slice(0, -1)) && peer === "OK" && lacp === "UP" && stp === "OK" &&
    ports.length === 4 && membersMatch(ports.slice(0, 2), local) && membersMatch(ports.slice(2), remote);
}

export function readFortiLinkMclagConsistency(text: string, target: IclTarget): Verified {
  const received = readManagedPair(text, target, fortiLinkMclagConsistencyCommand);
  if (!received) return incomplete(fortiLinkMclagConsistencyCommand);
  if (!consistentIcl(received.a, target.a.ports, target.b.ports) || !consistentIcl(received.b, target.b.ports, target.a.ports)) {
    return { error: "Bảng đối chiếu cần ICL tự tạo với cả peer-config, LACP và STP hợp lệ, đúng hai cổng local và hai cổng remote ở mỗi switch." };
  }
  return { verified: true };
}

function reachesForwarding(lines: readonly string[], partner: { key: string; mac: string; id: string }) {
  const field = (label: string) => uniqueField(lines, label, ": ");
  const collecting = /^[AP][SF]AIEE$/;
  const partnerSystem = /^\d+ ([0-9a-f:]+)$/i.exec(field("partner system") ?? "");
  const [, partnerKey] = field("partner port number/key/priority")?.split(" ") ?? [];
  return field("link status") === "up" && field("LACP state") === "established" &&
    collecting.test(field("actor state") ?? "") && collecting.test(field("partner state") ?? "") &&
    field("aggregator ID") === partner.id && field("MUX state") === "COLLECTING_DISTRIBUTING 4" &&
    partnerSystem?.[1].toLowerCase() === partner.mac && partnerKey === partner.key;
}

export function readFortiLinkMclagLag(text: string, target: ConsoleTarget & { members: PortPair }): Verified {
  const output = readOutput(text, target, fortiLinkMclagLagCommand);
  const lines = output?.lines;
  const firstMember = lines?.findIndex((line) => line.startsWith("member: ")) ?? -1;
  if (!lines || firstMember < 1 || !target.members.every((member) => lagPort.test(member))) {
    return incomplete(fortiLinkMclagLagCommand);
  }

  const header = lines.slice(0, firstMember);
  if (target.haPrimary) {
    const roles = header.filter((line) => /^ha:/i.test(line));
    const secondaryLacp = header.filter((line) => /^lacp ha:/i.test(line));
    if ((!roles.length && !output?.primaryPrompt) || roles.length > 1 || roles.some((line) => !/^ha: (?:master|primary)$/i.test(line)) ||
        secondaryLacp.length > 1 || secondaryLacp.some((line) => !/^lacp ha: enable$/i.test(line))) {
      return { error: "Đọc LACP từ FortiGate Primary đã đối chiếu và xác nhận LACP trên Secondary được bật." };
    }
  }
  const field = (label: string) => uniqueField(header, label, ": ");
  const id = field("aggregator ID") ?? "";
  const key = field("partner key") ?? "";
  const mac = field("partner MAC address")?.toLowerCase() ?? "";
  const members = readSections(lines.slice(firstMember), /^member: ([a-z][a-z0-9._-]*)$/, /^member\b/i);
  const a = members?.get(target.members[0]);
  const b = members?.get(target.members[1]);
  if (field("status") !== "up" || field("ports") !== "2" || field("LACP mode") !== "active" ||
      !positiveInteger(id) || !positiveInteger(key) || !validMac(mac) || target.members[0] === target.members[1] ||
      !a || !b || ![a, b].every((lines) => reachesForwarding(lines, { id, key, mac }))) {
    return { error: "Cả hai member FortiLink cần LACP established, COLLECTING_DISTRIBUTING và cùng aggregator ID, đối tác LACP và key." };
  }
  return { verified: true };
}
