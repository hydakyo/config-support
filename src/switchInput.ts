import type { Issue } from "./model.ts";
import type { SwitchVlan } from "./platform.ts";

type PortSyntax = "csv" | "space" | "aos-cx" | "aos-switch" | "junos";
type LagSyntax = "csv-mode" | "csv-auto" | "space-mode" | "space-dynamic" | "junos";

export interface SwitchInputFormat {
  syntax: PortSyntax;
  lag: LagSyntax;
  needsTaggedVlan?: boolean;
  fixedLagLabel?: string;
}

const numericCsv: SwitchInputFormat = { syntax: "csv", lag: "csv-mode" };
const formats: Record<string, SwitchInputFormat> = {
  IOS: numericCsv,
  "IOS XE": numericCsv,
  "Catalyst 1200/1300": { syntax: "csv", lag: "csv-auto" },
  VRP: { syntax: "csv", lag: "csv-auto", fixedLagLabel: "LACP (lacp-static)" },
  "NX-OS": numericCsv,
  FortiSwitchOS: { syntax: "csv", lag: "csv-mode", needsTaggedVlan: true },
  "AOS-CX": { syntax: "aos-cx", lag: "space-mode" },
  "AOS-Switch": { syntax: "aos-switch", lag: "space-dynamic", needsTaggedVlan: true },
  "Comware 7": { syntax: "space", lag: "space-dynamic" },
  "Junos OS": { syntax: "junos", lag: "junos" },
  EOS: { syntax: "space", lag: "space-mode" },
};

export function switchInputFormat(os?: string): SwitchInputFormat | undefined {
  return os ? formats[os] : undefined;
}

export function switchVlanLine(format: SwitchInputFormat, { id, name }: SwitchVlan): string {
  if (format.syntax === "junos") return `${name} ${id}`;
  return `${id}${format.syntax === "csv" ? "," : " "}${name}`;
}

export function switchPortExamples(format: SwitchInputFormat, selection: string, numbered?: string): string {
  const primary = { id: "20", name: "USERS" };
  const voice = { id: "30", name: "VOICE" };
  const tagged = format.syntax === "junos" ? [primary, voice] : [voice];
  const access = switchPortLine(format, selection, "access", primary, [], false);
  const trunk = switchPortLine(format, selection, "trunk", primary, tagged, false);
  const short = numbered && numbered !== selection ? ` Có thể nhập theo nhãn số, ví dụ ${switchPortLine(format, numbered, "access", primary, [], false)}.` : "";
  return `Ví dụ theo model ${access} hoặc ${trunk}.${short} Dùng + giữa các cổng hoặc dải rời.`;
}

export interface SwitchMembership {
  mode: "access" | "trunk";
  primary?: SwitchVlan;
  tagged: readonly SwitchVlan[];
  tagNative: boolean;
}

function switchMembershipFields(format: SwitchInputFormat, { mode, primary, tagged, tagNative }: SwitchMembership): string[] | undefined {
  const { syntax, needsTaggedVlan } = format;
  if (mode === "access") {
    if (!primary) return;
    return [mode, syntax === "junos" ? primary.name : primary.id];
  }
  if (syntax === "junos") return tagged.length ? [mode, tagged.map(({ name }) => name).join(",")] : undefined;
  if (!primary || (needsTaggedVlan && !tagged.length)) return;
  const allowed = [primary, ...tagged].sort((a, b) => Number(a.id) - Number(b.id)).map(({ id }) => id);
  if (syntax === "csv") return [mode, allowed.join("+"), primary.id];
  if (syntax === "aos-cx") return [mode, primary.id, tagNative ? "tagged" : "untagged", allowed.join(",")];
  if (syntax === "aos-switch") return [mode, primary.id, tagged.map(({ id }) => id).join(",")];
  return [mode, primary.id, allowed.join(",")];
}

export function switchPortLine(format: SwitchInputFormat, selection: string, mode: "access" | "trunk",
  primary: SwitchVlan | undefined, tagged: readonly SwitchVlan[], tagNative: boolean): string | undefined {
  const fields = switchMembershipFields(format, { mode, primary, tagged, tagNative });
  return fields && [selection, ...fields].join(format.syntax === "csv" ? "," : " ");
}

export interface SwitchLagLines {
  lag: string;
  port?: string;
}

export function switchLagLines(format: SwitchInputFormat, name: string, mode: "active" | "passive",
  members: readonly string[], membership: SwitchMembership): SwitchLagLines | undefined {
  const fields = switchMembershipFields(format, membership);
  if (!fields || members.length < 2) return;
  switch (format.lag) {
    case "csv-mode": return { lag: [name, mode, members.join("+"), ...fields].join(",") };
    case "csv-auto": return { lag: [name, members.join("+"), ...fields].join(",") };
    case "space-mode": return { lag: [name, mode, members.join(","), ...fields].join(" ") };
    case "space-dynamic": return { lag: [name, members.join(","), ...fields].join(" ") };
    case "junos": return { lag: [name, mode, ...members].join(" "), port: [name, ...fields].join(" ") };
  }
}

export function newSwitchError(before: Issue[], after: Issue[]): Issue | undefined {
  const keyOf = ({ path, message }: Issue) => `${path}\n${message}`;
  const existing = new Map<string, number>();
  for (const issue of before) {
    if (issue.severity !== "error") continue;
    const key = keyOf(issue);
    existing.set(key, (existing.get(key) ?? 0) + 1);
  }
  return after.find((issue) => {
    if (issue.severity !== "error") return false;
    const key = keyOf(issue);
    const count = existing.get(key) ?? 0;
    if (count === 0) return true;
    existing.set(key, count - 1);
    return false;
  });
}
