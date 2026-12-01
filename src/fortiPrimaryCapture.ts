import { forti200gBranchPoint } from "./forti200gBranch.ts";
import type { FortiEvidence } from "./model.ts";

export interface FortiPrimaryTarget {
  name: string;
  serial: string;
  model: string;
  version: string;
  build: string;
}

export function evidenceMatchesPrimary(evidence: Pick<FortiEvidence, "sourceHost" | "sourceSerial" | "sourceChanged"> | undefined,
  primary: FortiPrimaryTarget | undefined): boolean {
  return Boolean(primary && evidence && !evidence.sourceChanged && evidence.sourceSerial === primary.serial &&
    evidence.sourceHost?.toLowerCase() === primary.name.toLowerCase());
}

export const fortiPrimaryIdentityCommand = "get system status";

export function readPrimaryCapture(text: string, primary: FortiPrimaryTarget): string | undefined {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]|--\s*more\s*--/i.test(text)) return;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.trim());
  const prompt = /^([A-Za-z0-9_.-]+)\s*(?:\((?:Primary|root)\)\s*){0,2}#\s*(.*)$/i;
  const opening = prompt.exec(lines[start]?.trim() ?? "");
  if (!opening || opening[1].toLowerCase() !== primary.name.toLowerCase() ||
      opening[2].toLowerCase() !== fortiPrimaryIdentityCommand) return;
  const end = lines.findIndex((line, index) => index > start && prompt.test(line.trim()));
  if (end < 0) return;
  const status = lines.slice(start + 1, end).map((line) => line.trim());
  const single = (key: string) => {
    const matches = status.filter((line) => line.toLowerCase().startsWith(key.toLowerCase() + ":"));
    return matches.length === 1 ? matches[0].slice(key.length + 1).trim() : undefined;
  };
  const branch = forti200gBranchPoint(primary);
  const firmware = /^FortiGate(?:-|\s)([\w-]+)\s+v(\d+\.\d+\.\d+),build(\d{4}),/i.exec(single("Version") ?? "");
  if (single("Serial-Number") !== primary.serial || single("Hostname")?.toLowerCase() !== primary.name.toLowerCase() ||
      !firmware || "FG-" + firmware[1].toUpperCase() !== primary.model || firmware[2] !== primary.version || firmware[3] !== primary.build ||
      (branch !== undefined && single("Branch point") !== branch) ||
      !/^a-p,\s*primary$/i.test(single("Current HA mode") ?? "") ||
      !/^nat$/i.test(single("Operation Mode") ?? "") ||
      !/^root$/i.test(single("Current virtual domain") ?? "") ||
      !/^disable$/i.test(single("Virtual domain configuration") ?? "")) return;
  return lines.slice(end).join("\n");
}
