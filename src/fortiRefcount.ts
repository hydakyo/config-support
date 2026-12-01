import { integerInRange } from "./validator.ts";

const targetCommands = {
  "interface/lan": "system.interface.name lan",
  "interface/internal": "system.interface.name internal",
  "interface/fortilink": "system.interface.name fortilink",
  "address/lan": "firewall.address:name lan",
  "address/internal": "firewall.address:name internal",
} as const;

export type FortiRefTarget = `interface/${string}` | Extract<keyof typeof targetCommands, `address/${string}`>;
export interface FortiReference {
  kind: "policy" | "dhcp" | "address" | "ntp" | "membership" | "other";
  id: string;
  table: string;
}

type Reports = Partial<Record<FortiRefTarget, FortiReference[]>>;
type RefResult = { sourceHost: string; reports: Reports } | { error: string };
type Capture = { target: FortiRefTarget; context: string; rows: FortiReference[]; count?: string; schemaHint?: true };

export const fortiRefcountMaxLength = 48_000;

const commandPrefix = "diagnose sys cmdb refcnt show";
const promptPattern = /^([a-z0-9_.-]{1,253})\s*(?:\(([^()]+)\)\s*)?#\s*(.*)$/i;
const commandPattern = /^diagnose sys cmdb refcnt show (system[.:]interface|firewall[.:]address)[.:]name (?:'([^']+)'|"([^"]+)"|([^ '"\t]+))$/;
const interfaceNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}(?![\s\S])/;
const defaultTargets = Object.keys(targetCommands) as (keyof typeof targetCommands)[];
const rootContexts = ["", "root", "global"];
const incomplete = "Dán đầy đủ nhóm lệnh refcnt, từ dòng lệnh có hostname đến prompt kết thúc trên cùng FortiGate. Bỏ lọc và phân trang.";
const invalidScope = "Chạy các lệnh refcnt từ console FortiGate độc lập hoặc trong VDOM root. Kiểm tra lại ngữ cảnh CLI.";

export function isFortiCleanupObjectReference(target: string): boolean {
  return Object.hasOwn(targetCommands, target);
}

export function attemptedFortiRefcountTargets(text: string, targets: readonly FortiRefTarget[], sourceHost?: string): FortiRefTarget[] {
  if (text.length > fortiRefcountMaxLength + 1) return [];
  const allowed = new Set(targets);
  const attempted = new Set<FortiRefTarget>();
  for (const line of text.split(/\r\n?|\n/)) {
    const prompt = promptPattern.exec(line.trim().replace(/[ \t]+/g, " "));
    if (!prompt || (sourceHost && prompt[1].toLowerCase() !== sourceHost.toLowerCase())) continue;
    if (!rootContexts.includes(prompt[2]?.trim() ?? "")) continue;
    const target = commandTarget(prompt[3], allowed);
    if (target) attempted.add(target);
  }
  return [...attempted];
}

function targetCommand(target: FortiRefTarget): string | undefined {
  if (Object.hasOwn(targetCommands, target)) return targetCommands[target as keyof typeof targetCommands];
  if (!target.startsWith("interface/")) return;
  const name = target.slice("interface/".length);
  if (interfaceNamePattern.test(name)) return `system.interface.name ${name}`;
}

export function fortiRefcountCommands(targets: readonly FortiRefTarget[]): string[] {
  const commands: string[] = [];
  for (const target of new Set(targets)) {
    const command = targetCommand(target);
    if (command) commands.push(`${commandPrefix} ${command}`);
  }
  return commands;
}

function commandTarget(command: string, allowedTargets: ReadonlySet<FortiRefTarget>): FortiRefTarget | undefined {
  const match = commandPattern.exec(command);
  if (!match) return;
  const kind = match[1].startsWith("system") ? "interface" : "address";
  const target = `${kind}/${match[2] ?? match[3] ?? match[4]}` as FortiRefTarget;
  if (allowedTargets.has(target) && targetCommand(target)) return target;
}

const scopePattern = / \(From (VDOM: )?'([^']{1,128})'\)$/i;
const positivePattern = /^entry used (?:by|in) (?:child table|table|complex) \S+/i;
const flatRowPattern = /^entry used (by|in) table ([a-z0-9.-]+):([a-z0-9-]+) '([^']+)'(?: entry ([a-z0-9:-]+) '([^']+)')?$/i;
const childPolicyPattern = /^entry used by child table (srcintf|dstintf|srcaddr|dstaddr):name '([^']+)' of table firewall\.policy:policyid '([^']+)'$/i;
const ntpPattern = /^entry used by child table interface:interface-name '([^']+)' of complex system\.ntp:interface\.interface-name$/i;
const memberFieldPattern = /^member(?::(?:name|interface-name))?$/;
const childMemberPattern = /^entry used by child table member:(?:name|interface-name) '([^']+)' of table (system\.(?:switch-interface|interface)):name '([^']+)'$/;

function readMembership(row: string, flat: RegExpExecArray | null, name: string): FortiReference | undefined {
  if (flat) {
    const [, , table, key, owner, field, member] = flat;
    if (key !== "name" || member !== name || owner === name || !interfaceNamePattern.test(owner)) return;
    if ((table === "system.virtual-switch" && field === "port:name") ||
      ((table === "system.switch-interface" || table === "system.interface") && memberFieldPattern.test(field))) {
      return { kind: "membership", id: owner, table };
    }
    return;
  }
  const child = childMemberPattern.exec(row);
  if (child) {
    const [, member, table, owner] = child;
    if (member === name && owner !== name && interfaceNamePattern.test(owner)) {
      return { kind: "membership", id: owner, table };
    }
  }
}

function readReference(line: string, target: FortiRefTarget, context: string): FortiReference | undefined {
  if (!positivePattern.test(line) || /(?:\.\.\.|…)$/.test(line)) return;
  const matchScope = scopePattern.exec(line);
  const row = matchScope ? line.slice(0, matchScope.index) : line;
  const [kind, name] = target.split("/");
  const root = matchScope ? Boolean(matchScope[1] && matchScope[2] === "root") : context !== "global";
  const global = matchScope ? !matchScope[1] && matchScope[2] === "global" : context === "global";
  const policyFields = kind === "interface" ? ["srcintf", "dstintf"] : ["srcaddr", "dstaddr"];
  const flat = flatRowPattern.exec(row);
  if ((root || global) && kind === "interface" && !Object.hasOwn(targetCommands, target)) {
    const membership = readMembership(row, flat, name);
    if (membership) return membership;
  }
  if ((root || global) && target === "interface/fortilink" && ntpPattern.exec(row)?.[1] === name) {
    return { kind: "ntp", id: name, table: "system.ntp" };
  }
  if (root) {
    const childPolicy = childPolicyPattern.exec(row);
    if (childPolicy && policyFields.includes(childPolicy[1].toLowerCase()) && childPolicy[2] === name &&
      integerInRange(childPolicy[3], 1, 4294967294)) {
      return { kind: "policy", id: childPolicy[3], table: "firewall.policy" };
    }
    if (flat) {
      const [, form, table, key, id, field, value] = flat;
      const legacy = form.toLowerCase() === "by" && field === undefined;
      const explicit = value === name;
      if (table === "firewall.policy" && key === "policyid" && integerInRange(id, 1, 4294967294) &&
        ((explicit && policyFields.some((policyField) => `${policyField}:name` === field)) || (legacy && kind === "interface"))) {
        return { kind: "policy", id, table };
      }
      if (kind === "interface") {
        if (table === "system.dhcp.server" && key === "id" && integerInRange(id, 1, 4294967295) &&
          (legacy || (explicit && (field === "interface" || field === "interface:name")))) {
          return { kind: "dhcp", id, table };
        }
        if (table === "firewall.address" && key === "name" && (id === "lan" || id === "internal") &&
          explicit && (field === "associated-interface" || field === "interface")) {
          return { kind: "address", id, table };
        }
      }
    }
  }
  // Unrecognized or out-of-scope references are blockers. Keep the table path, never the object key or raw row.
  const enclosing = /(?:of (?:table|complex)) ((?:[a-z0-9-]+\.)+[a-z0-9-]+)(?=[:\s]|$)/i.exec(row);
  const direct = /^entry used (?:by|in) (?:table|complex) ((?:[a-z0-9-]+\.)+[a-z0-9-]+)(?=[:\s]|$)/i.exec(row);
  const path = enclosing?.[1] ?? direct?.[1];
  return { kind: "other", id: "", table: path && path.length <= 100 ? path.toLowerCase() : "CMDB" };
}

export function readFortiRefcount(text: string, primaryHost?: string, allowedTargets: readonly FortiRefTarget[] = defaultTargets,
  requireExplicitZero = Boolean(primaryHost)): RefResult {
  if (text.length > fortiRefcountMaxLength) return { error: "Kết quả vượt 48.000 ký tự. Chỉ dán nhóm lệnh refcnt đang kiểm tra." };
  if (/--\s*more\s*--|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]/i.test(text)) return { error: incomplete };
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim().replace(/[ \t]+/g, " ")).filter(Boolean);
  const acceptedTargets = new Set(allowedTargets);
  const reports: Reports = {};
  let sourceHost: string | undefined;
  let capture: Capture | undefined;

  for (const line of lines) {
    const prompt = promptPattern.exec(line);
    if (prompt) {
      const [, host, scope, command] = prompt;
      const rawScope = scope?.trim() ?? "";
      if (primaryHost && host.toLowerCase() !== primaryHost.toLowerCase()) {
        return { error: "Dán kết quả refcnt từ Primary " + primaryHost + "." };
      }
      const context = primaryHost && /^primary$/i.test(rawScope) ? "" : rawScope;
      if (!rootContexts.includes(context)) return { error: invalidScope };
      if (sourceHost && host.toLowerCase() !== sourceHost.toLowerCase()) return { error: incomplete };
      sourceHost ??= host;
      if (capture) {
        if (context !== capture.context) return { error: incomplete };
        if (!capture.rows.length && capture.count !== "0" && (requireExplicitZero || !Object.hasOwn(targetCommands, capture.target))) {
          return { error: "Kết quả refcnt phải hiện tổng bằng 0 khi không có dòng tham chiếu. Dán lại nguyên kết quả từ console." };
        }
        if (capture.count !== undefined && Number(capture.count) !== capture.rows.length) {
          return { error: "Số tham chiếu trong bảng refcnt chưa khớp tổng thiết bị báo. Dán lại toàn bộ kết quả của lệnh." };
        }
        if (capture.schemaHint && capture.count === undefined && !capture.rows.length) {
          return { error: "Kết quả chỉ liệt kê các bảng có thể tham chiếu. Chạy refcnt cho đúng tên đối tượng." };
        }
        reports[capture.target] = capture.rows;
        capture = undefined;
      }
      if (!command) continue;
      const target = commandTarget(command, acceptedTargets);
      if (!target || Object.hasOwn(reports, target)) return { error: incomplete };
      if (target.startsWith("address/") && context === "global") return { error: invalidScope };
      capture = { target, context, rows: [] };
      continue;
    }
    if (!capture || capture.count !== undefined) return { error: incomplete };
    const count = /^The total reference number is (0|[1-9]\d*)$/i.exec(line);
    if (count) {
      capture.count = count[1];
      continue;
    }
    if (/^may used by table [a-z0-9][a-z0-9._:-]*$/i.test(line)) {
      capture.schemaHint = true;
      continue;
    }
    const ref = readReference(line, capture.target, capture.context);
    if (!ref) return { error: incomplete };
    capture.rows.push(ref);
  }
  if (capture || !sourceHost || !Object.keys(reports).length) return { error: incomplete };
  return { sourceHost, reports };
}
