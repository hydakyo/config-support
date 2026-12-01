import { mlagDataPorts, planAristaMlagNetwork, supportsAristaMlag } from "./aristaMlag.ts";
import type { AristaMlagInput, NexusVpcInput, VsxInput } from "./deployment.ts";
import type { DeviceCatalogEntry, Issue } from "./model.ts";
import { appendPrefix } from "./pasteTable.ts";
import { compactPortRange, portNameMap, resolvePortSelection } from "./portRange.ts";
import { parseSwitchBatchRows, switchBatchMembership, switchBatchVlans, type SwitchBatchRow } from "./switchBatch.ts";
import { newSwitchError, switchInputFormat, switchPortLine, switchVlanLine } from "./switchInput.ts";
import { integerInRange } from "./validator.ts";
import { supportsVpc, vpcDataPorts } from "./vpcCatalog.ts";
import { renderVpcDownstream } from "./vpcDownstream.ts";
import { supportsVsx, vsxDataPorts } from "./vsxCatalog.ts";
import { renderVsxDownstream } from "./vsxDownstream.ts";

export const pairedSwitchBatchHeader = ["Type", "ID", "Name", "Ports A", "Ports B", "Mode", "VLAN", "Tagged", "LACP", "Native tagged"] as const;
export type PairedSwitchSettings = NexusVpcInput | VsxInput | AristaMlagInput;
type Field = "vlans" | "primaryPorts" | "secondaryPorts" | "lags";
export type PairedSwitchBatchPatch = Partial<Pick<NexusVpcInput, Field>>;

type Column = typeof pairedSwitchBatchHeader[number];
type RowType = "vlan" | "port" | "lacp";
const rowColumns: Record<RowType, readonly Column[]> = {
  vlan: ["Type", "ID", "Name"],
  port: ["Type", "Ports A", "Ports B", "Mode", "VLAN", "Tagged", "Native tagged"],
  lacp: ["Type", "ID", "Ports A", "Ports B", "Mode", "VLAN", "Tagged", "LACP", "Native tagged"],
};
const peers = [
  { column: "Ports A", field: "primaryPorts", label: "Peer A" },
  { column: "Ports B", field: "secondaryPorts", label: "Peer B" },
] as const;

interface PairedSwitchBatch {
  patch: PairedSwitchBatchPatch;
  addedVlans: number;
  reusedVlans: number;
  addedPrimaryPorts: number;
  addedSecondaryPorts: number;
  addedLags: number;
}

export function pairedSwitchDataPorts(device: DeviceCatalogEntry, settings: PairedSwitchSettings, peer: 0 | 1) {
  switch (settings.kind) {
    case "nexus-vpc": return supportsVpc(device) ? vpcDataPorts(device, settings, peer) : [];
    case "aruba-vsx": return supportsVsx(device) ? vsxDataPorts(device, settings, peer) : [];
    case "arista-mlag": return supportsAristaMlag(device) ? mlagDataPorts(device, settings, peer) : [];
  }
}

export function inspectPairedSwitchDesign(device: DeviceCatalogEntry, settings: PairedSwitchSettings) {
  switch (settings.kind) {
    case "nexus-vpc": return renderVpcDownstream(device, settings);
    case "aruba-vsx": return renderVsxDownstream(device, settings);
    case "arista-mlag": {
      const { issues, vlans, lagIds, a, b } = planAristaMlagNetwork(device, settings);
      return { issues, vlans, lagIds, usedPrimaryPorts: a.used, usedSecondaryPorts: b.used };
    }
  }
}

export function parsePairedSwitchBatch(text: string) {
  return parseSwitchBatchRows(text, pairedSwitchBatchHeader, rowColumns);
}

export function preparePairedSwitchBatch(text: string, device: DeviceCatalogEntry,
  settings: PairedSwitchSettings): PairedSwitchBatch | { error: string } {
  const parsed = parsePairedSwitchBatch(text);
  return "error" in parsed ? parsed : preparePairedSwitchRows(parsed.rows, device, settings);
}

export function preparePairedSwitchRows(rows: readonly SwitchBatchRow<Column>[], device: DeviceCatalogEntry,
  settings: PairedSwitchSettings): PairedSwitchBatch | { error: string } {
  const format = switchInputFormat(device.os);
  if (!format || !pairedSwitchDataPorts(device, settings, 0).length || !pairedSwitchDataPorts(device, settings, 1).length) {
    return { error: "Chọn model và firmware có profile cho cặp switch." };
  }
  const existing = inspectPairedSwitchDesign(device, settings);
  const vlanPlan = switchBatchVlans(rows, existing.vlans);
  if ("error" in vlanPlan) return vlanPlan;
  const { vlanById, addedVlans, reusedVlans } = vlanPlan;
  const addedLags = new Set<string>();
  const addedPorts = { primaryPorts: new Set<string>(), secondaryPorts: new Set<string>() };
  const occupied = { primaryPorts: existing.usedPrimaryPorts, secondaryPorts: existing.usedSecondaryPorts };
  const names = portNameMap(device.ports);
  const nativeRows: Partial<Record<Field, { text: string; sourceLine: number }[]>> = {};
  const delimiter = format.syntax === "csv" ? "," : " ";
  const fail = (line: number, message: string) => ({ error: `Dòng ${line} trong bảng · ${message}` });

  function append(field: Field, text: string, sourceLine: number) {
    (nativeRows[field] ??= []).push({ text, sourceLine });
  }

  for (const { vlan, line } of addedVlans) append("vlans", switchVlanLine(format, vlan), line);

  for (const { type, values, line } of rows) {
    if (type === "vlan") continue;
    const lag = type === "lacp";
    const mode = values.Mode.toLowerCase();
    const shutdown = mode === "shutdown" && !lag;
    if (shutdown && (values.VLAN || values.Tagged || values["Native tagged"])) {
      return fail(line, "Để trống các cột VLAN khi dùng shutdown.");
    }
    const membership = shutdown ? undefined : switchBatchMembership(values, format, vlanById);
    if (typeof membership === "string") return fail(line, membership);
    if (lag ? !values["Ports A"] || !values["Ports B"] : !values["Ports A"] && !values["Ports B"]) {
      return fail(line, lag ? "Nhập cổng thành viên cho cả hai peer." : "Nhập cổng cho ít nhất một peer.");
    }

    const selections: string[] = [];
    for (const { column, field, label } of peers) {
      if (!values[column]) continue;
      const selected = resolvePortSelection(values[column].replaceAll(",", "+"), names, device.os);
      if (typeof selected === "string") return fail(line, `${label} · ${selected}`);
      const used = selected.names.find((port) => occupied[field].has(port) || addedPorts[field].has(port));
      if (used) return fail(line, `${label} · Cổng ${used} đã gán trong thiết kế hoặc trong bảng.`);
      const selection = selected.ranges.map((range) => compactPortRange(range, names) ?? range.join("+")).join("+");
      if (lag) selections.push(selection);
      else if (membership) {
        const addition = switchPortLine(format, selection, membership.mode, membership.primary, membership.tagged, membership.tagNative);
        if (!addition) return fail(line, "Kiểm tra chế độ VLAN của cổng.");
        append(field, addition, line);
      } else append(field, [selection, "shutdown"].join(delimiter), line);
      selected.names.forEach((port) => addedPorts[field].add(port));
    }

    if (lag && membership) {
      const { ID: id } = values;
      const negotiation = values.LACP.toLowerCase();
      const negotiationPattern = settings.kind === "nexus-vpc" ? /^(active|passive)(\/non-nexus)?$/ : /^(active|passive)$/;
      if (!integerInRange(id, 1, 4096) || !negotiationPattern.test(negotiation)) {
        const nonNexus = settings.kind === "nexus-vpc" ? " Với thiết bị phía dưới ngoài dòng Nexus, có thể thêm /non-nexus." : "";
        return fail(line, `Nhập ID nhóm và active hoặc passive cho LACP.${nonNexus}`);
      }
      if (existing.lagIds.has(id) || addedLags.has(id)) return fail(line, `Nhóm LACP ${id} đã có trong thiết kế hoặc trong bảng.`);
      const members = [id, negotiation, ...selections].join(delimiter);
      const addition = switchPortLine(format, members, membership.mode, membership.primary, membership.tagged, membership.tagNative);
      if (!addition) return fail(line, "Kiểm tra chế độ VLAN của nhóm LACP.");
      append("lags", addition, line);
      addedLags.add(id);
    }
  }

  const patch: PairedSwitchBatchPatch = {};
  const firstNativeLine: Partial<Record<Field, number>> = {};
  for (const field of Object.keys(nativeRows) as Field[]) {
    const prefix = appendPrefix(settings[field]);
    firstNativeLine[field] = prefix.split("\n").length;
    patch[field] = prefix + nativeRows[field]!.map((row) => row.text).join("\n");
  }

  const candidate = inspectPairedSwitchDesign(device, { ...settings, ...patch });
  function sourceLine(issue: Issue) {
    const field = issue.path.slice("deployment.".length) as Field;
    const first = firstNativeLine[field];
    return first !== undefined && issue.line !== undefined ? nativeRows[field]?.[issue.line - first]?.sourceLine : undefined;
  }

  // A native parser may process LACP before physical ports, so an imported row can also conflict with an earlier edit.
  const error = candidate.issues.find((issue) => issue.severity === "error" && sourceLine(issue) !== undefined)
    ?? newSwitchError(existing.issues, candidate.issues);
  if (error) {
    const source = sourceLine(error);
    return source === undefined ? { error: `Thiết kế hiện tại · ${error.message}` } : fail(source, error.message.replace(/^Dòng \d+\s*[:·]\s*/u, ""));
  }

  const checkedVlans = new Map(candidate.vlans.map(({ id, name }) => [id, name]));
  if (!addedVlans.every(({ vlan }) => checkedVlans.get(vlan.id) === vlan.name) ||
    ![...addedLags].every((id) => candidate.lagIds.has(id)) ||
    ![...addedPorts.primaryPorts].every((port) => candidate.usedPrimaryPorts.has(port)) ||
    ![...addedPorts.secondaryPorts].every((port) => candidate.usedSecondaryPorts.has(port))) {
    return { error: "Kiểm tra lại VLAN, cổng và LACP trong bảng trước khi thêm." };
  }
  return { patch, addedVlans: addedVlans.length, reusedVlans, addedPrimaryPorts: addedPorts.primaryPorts.size,
    addedSecondaryPorts: addedPorts.secondaryPorts.size, addedLags: addedLags.size };
}
