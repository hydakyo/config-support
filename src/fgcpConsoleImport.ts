import { fgcpObservationMaxLength, fgcpReadCommands, readFgcpObservation, type FgcpObservation } from "./fgcpObservation.ts";
import type { SuccessfulFortiDiscovery } from "./fortiEvidence.ts";
import { readPrimaryCapture, type FortiPrimaryTarget } from "./fortiPrimaryCapture.ts";
import { fortiCleanupSessionHelperCommand, fortiCleanupShowCommands, fortiConsolePrompt, fortiDiscoveryMaxLength,
  fortiosStatements, readFortiDiscovery } from "./fortiShowParser.ts";

export const fgcpConsoleMaxLength = fgcpObservationMaxLength + fortiDiscoveryMaxLength;

export function fgcpConsoleCommands(hardwareRevision?: string, includeSessionHelpers = false): readonly string[] {
  return [...fgcpReadCommands(hardwareRevision), ...fortiCleanupShowCommands,
    ...(includeSessionHelpers ? [fortiCleanupSessionHelperCommand] : [])];
}

type Result = { observation: FgcpObservation; evidence?: SuccessfulFortiDiscovery; error?: never } |
  { error: string; observation?: never; evidence?: never };

const cleanupTables = [...fortiCleanupShowCommands, fortiCleanupSessionHelperCommand]
  .map((command) => command.replace(/^show (?:full-configuration )?/, ""));
const fullCapture = "Dán nhóm lệnh kèm hostname từ cùng console Primary trong VDOM root đến dấu nhắc # sau lệnh show cuối.";

function normalCommand(command: string) {
  return command.trim().toLowerCase().replace(/[ \t\u00a0]+/g, " ");
}

function shownTable(command: string) {
  const args = /^show (?:full(?:-configuration)? )?(.+)$/.exec(normalCommand(command))?.[1];
  return args && cleanupTables.find((table) => args === table || args.startsWith(table + " ") || args.startsWith(table + "|"));
}

function hasCompleteShowTranscripts(text: string, primaryHost: string) {
  const statements = fortiosStatements(text)?.map((line) => line.trim()).filter(Boolean);
  if (!statements?.length) return false;
  const expectedHost = primaryHost.toLowerCase();
  let table: string | undefined;
  let configDepth = 0;
  for (const [index, line] of statements.entries()) {
    if (configDepth) {
      if (fortiConsolePrompt.test(line)) return false;
      if (line === "end") configDepth--;
      else if (/^config[ \t]+/.test(line)) configDepth++;
      continue;
    }
    if (table) {
      if (line.replace(/[ \t]+/g, " ") !== `config ${table}`) return false;
      table = undefined;
      configDepth = 1;
      continue;
    }
    const prompt = fortiConsolePrompt.exec(line);
    if (prompt?.[1]?.toLowerCase() !== expectedHost || prompt[4] !== "#") return false;
    const contexts = Array.from(prompt[2].matchAll(/\(([^()]*)\)/g), ([, context]) => context.toLowerCase());
    if (contexts.some((context) => context !== "primary" && context !== "root") ||
      new Set(contexts).size !== contexts.length) return false;
    if (!prompt[5]) return index === statements.length - 1;
    table = shownTable(prompt[5]) || undefined;
    if (!table) return false;
  }
  return false;
}

export function readFgcpConsoleImport(text: string, target: Parameters<typeof readFgcpObservation>[1]): Result {
  if (text.length > fgcpConsoleMaxLength) return { error: "Kết quả console vượt giới hạn. Dán riêng trạng thái FGCP và các bảng show." };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const showAt = lines.findIndex((line) => {
    const prompt = fortiConsolePrompt.exec(line.trim());
    return Boolean(prompt?.[1] && prompt[4] === "#" && shownTable(prompt[5]));
  });
  if (showAt === -1) return readFgcpObservation(text, target);
  if (/[\x7f-\x9f]|\p{Cf}/u.test(text)) return { error: fullCapture };

  const statusLines = lines.slice(0, showAt);
  const status = statusLines.join("\n");
  const current = readFgcpObservation(status, target);
  if (current.error !== undefined) return current;
  const { observation } = current;
  const { primary, hostnameA, hostnameB, serialA, serialB, model, version, build, hardwareRevision } = observation;
  const source: FortiPrimaryTarget = {
    name: primary === "a" ? hostnameA : hostnameB, serial: primary === "a" ? serialA : serialB, model, version, build,
  };
  const commands = fgcpReadCommands(hardwareRevision);
  const echoed = statusLines.map((line) => fortiConsolePrompt.exec(line.trim())).filter((prompt) => prompt?.[5]);
  if (echoed.length !== commands.length || echoed.some((prompt, index) => (
    prompt?.[1]?.toLowerCase() !== source.name.toLowerCase() || prompt[4] !== "#" || normalCommand(prompt[5]) !== commands[index]
  )) || readPrimaryCapture(status, source) === undefined) return { error: fullCapture };

  const tables = lines.slice(showAt).join("\n");
  if (tables.length > fortiDiscoveryMaxLength) return { error: "Bảng show vượt 200.000 ký tự. Chia theo bảng và dán trong phần đối chiếu cổng." };
  if (!hasCompleteShowTranscripts(tables, source.name)) return { error: fullCapture };
  const evidence = readFortiDiscovery(tables, { primaryHost: source.name, allowEmptyFortiLink: "bounded" });
  if (evidence.error !== undefined) return { error: evidence.error };
  return { observation, evidence: { ...evidence, sourceHost: source.name, sourceSerial: source.serial } };
}
