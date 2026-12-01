import type { Port } from "./model.ts";
import { readPastedTable } from "./pasteTable.ts";
import type { SwitchChoices, SwitchVlan } from "./platform.ts";
import { compactPortRange, portNameMap, resolvePortSelection } from "./portRange.ts";
import { switchLagLines, switchPortLine, switchVlanLine, type SwitchInputFormat, type SwitchMembership } from "./switchInput.ts";
import { integerInRange } from "./validator.ts";

export const switchBatchHeader = ["Type", "ID", "Name", "Ports", "Mode", "VLAN", "Tagged", "LACP", "Native tagged"] as const;
type Column = typeof switchBatchHeader[number];
type RowType = "vlan" | "port" | "lacp";
type Field = "vlans" | "ports" | "lacp" | "lags";

export type SwitchBatchSourceRows = Partial<Record<Field, number[]>>;
export type SwitchPortResolver = (value: string) => ReturnType<typeof resolvePortSelection>;

export interface SwitchBatchRow<Header extends string = Column> {
  line: number;
  type: RowType;
  values: Record<Header | "Type", string>;
}
type Row<Header extends string = Column> = SwitchBatchRow<Header>;

const rowColumns: Record<RowType, readonly Column[]> = {
  vlan: ["Type", "ID", "Name"],
  port: ["Type", "Ports", "Mode", "VLAN", "Tagged", "Native tagged"],
  lacp: ["Type", "ID", "Ports", "Mode", "VLAN", "Tagged", "LACP", "Native tagged"],
};

export function parseSwitchBatchRows<Header extends string>(text: string, headers: readonly (Header | "Type")[],
  allowed: Record<RowType, readonly (Header | "Type")[]>): { rows: Row<Header>[] } | { error: string } {
  const pasted = readPastedTable(text);
  if ("error" in pasted) return pasted;
  const [header, ...data] = pasted.rows;
  if (!header) return { error: "Nhập dữ liệu có dòng tiêu đề." };
  const columns = header.cells.map((cell) => headers.find((name) => name.toLowerCase() === cell.toLowerCase()));
  const unknown = columns.findIndex((column) => column === undefined);
  if (unknown >= 0) return { error: `Dòng ${header.line}: tiêu đề cột ${unknown + 1} không hỗ trợ.` };
  if (new Set(columns).size !== columns.length || !columns.includes("Type")) {
    return { error: `Dòng ${header.line}: cần cột Type và các tiêu đề duy nhất.` };
  }
  if (!data.length) return { error: "Thêm ít nhất một dòng VLAN, port hoặc LACP bên dưới tiêu đề." };
  const rows: Row<Header>[] = [];
  const indices = new Map(columns.map((column, index) => [column, index]));
  for (const { line, cells } of data) {
    if (cells.slice(columns.length).some(Boolean)) return { error: `Dòng ${line}: có ô nằm ngoài các cột trong tiêu đề.` };
    const values = Object.fromEntries(headers.map((column) => [column, cells[indices.get(column) ?? -1] ?? ""])) as Row<Header>["values"];
    const type = values.Type.toLowerCase();
    if (type !== "vlan" && type !== "port" && type !== "lacp") {
      return { error: `Dòng ${line}: cột Type dùng vlan, port hoặc lacp.` };
    }
    const extra = headers.find((column) => values[column] && !allowed[type].includes(column));
    if (extra) return { error: `Dòng ${line}: để trống cột ${extra} cho dòng ${type}.` };
    rows.push({ line, type, values });
  }
  return { rows };
}

export function switchBatchMembership(values: Pick<Row["values"], "Mode" | "VLAN" | "Tagged" | "Native tagged">,
  format: SwitchInputFormat, vlans: ReadonlyMap<string, SwitchVlan>): SwitchMembership | string {
  const { Mode, VLAN, Tagged, "Native tagged": native } = values;
  const mode = Mode.toLowerCase();
  if (mode !== "access" && mode !== "trunk") return "Chọn access hoặc trunk trong cột Mode.";
  const primary = vlans.get(VLAN);
  if (mode === "access") {
    if (!primary || Tagged || native) return "Access cần một VLAN đã khai báo và để trống Tagged, Native tagged.";
    return { mode, primary, tagged: [], tagNative: false };
  }

  const namedTrunk = format.syntax === "junos";
  if (namedTrunk ? VLAN || native : !primary) {
    return namedTrunk ? "Trunk Junos dùng VLAN theo cột Tagged. Để trống VLAN và Native tagged."
      : "Trunk cần native VLAN đã khai báo trong cột VLAN.";
  }
  const nativeTag = native.toLowerCase();
  if (nativeTag && nativeTag !== "untagged" && (nativeTag !== "tagged" || format.syntax !== "aos-cx")) {
    return "Cột Native tagged dùng untagged hoặc để trống. AOS-CX hỗ trợ thêm tagged.";
  }
  const tagged = new Map<string, SwitchVlan>();
  for (const id of Tagged ? Tagged.split(/[+,]/).map((part) => part.trim()) : []) {
    const vlan = vlans.get(id);
    if (!vlan) return `VLAN tagged ${id || "(trống)"} chưa được khai báo.`;
    if (id === VLAN || tagged.has(id)) return `VLAN ${id} bị lặp trong danh sách trunk.`;
    tagged.set(id, vlan);
  }
  if ((namedTrunk || format.needsTaggedVlan) && !tagged.size) return "Chọn ít nhất một VLAN trong cột Tagged cho trunk.";
  return { mode, primary, tagged: [...tagged.values()], tagNative: nativeTag === "tagged" };
}

export function switchBatchVlans(rows: readonly (Pick<Row, "type" | "line"> & { values: Pick<Row["values"], "ID" | "Name"> })[],
  existingVlans: readonly SwitchVlan[]): {
    vlanById: Map<string, SwitchVlan>;
    addedVlans: { vlan: SwitchVlan; line: number }[];
    reusedVlans: number;
  } | { error: string } {
  const vlanById = new Map(existingVlans.map((vlan) => [vlan.id, vlan]));
  const declaredVlans = new Set<string>();
  const addedVlans: { vlan: SwitchVlan; line: number }[] = [];
  let reusedVlans = 0;
  for (const { type, values, line } of rows) {
    if (type !== "vlan") continue;
    const { ID: id, Name: name } = values;
    const fail = (message: string) => ({ error: `Dòng ${line}: ${message}` });
    if (!integerInRange(id, 1, 4094) || !/^[A-Za-z0-9_. -]{1,32}$/.test(name)) {
      return fail("Dùng VLAN ID 1–4094 và tên ASCII từ 1 đến 32 ký tự theo model.");
    }
    if (declaredVlans.has(id)) return fail(`VLAN ${id} xuất hiện nhiều lần trong bảng.`);
    declaredVlans.add(id);
    const existing = vlanById.get(id);
    if (existing) {
      if (existing.name !== name) return fail(`VLAN ${id} đã có tên ${existing.name} trong thiết kế.`);
      reusedVlans += 1;
      continue;
    }
    const vlan = { id, name };
    vlanById.set(id, vlan);
    addedVlans.push({ vlan, line });
  }
  return { vlanById, addedVlans, reusedVlans };
}

function lagName(id: string, format: SwitchInputFormat, lag: SwitchChoices["lag"]) {
  const prefix = format.lag === "junos" ? "ae" : "";
  const number = prefix ? id.replace(/^ae/i, "") : id;
  if (lag.minId !== undefined && lag.maxId !== undefined) {
    return integerInRange(number, lag.minId, lag.maxId) ? `${prefix}${number}` : undefined;
  }
  return /^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(id) ? id : undefined;
}

export function supportsSwitchBatchShutdown(os?: string) {
  return os === "AOS-CX" || os === "Comware 7";
}

interface BatchOptions {
  format: SwitchInputFormat;
  choices: SwitchChoices;
  ports: readonly Port[];
  os?: string;
  resolveSelection?: SwitchPortResolver;
  lagField: "lags" | "lacp";
}

interface SwitchBatch {
  lines: Record<string, string>;
  sourceRows: SwitchBatchSourceRows;
  addedVlans: number;
  addedPorts: number;
  addedLags: number;
  reusedVlans: number;
  matches: (next: SwitchChoices) => boolean;
}

export function parseEthernetBatch(text: string) {
  return parseSwitchBatchRows(text, switchBatchHeader, rowColumns);
}

export function prepareSwitchBatch(text: string, options: BatchOptions): SwitchBatch | { error: string } {
  const parsed = parseEthernetBatch(text);
  return "error" in parsed ? parsed : prepareEthernetRows(parsed.rows, options);
}

export function prepareEthernetRows(rows: readonly Row[], { format, choices, ports, os, resolveSelection, lagField }: BatchOptions): SwitchBatch | { error: string } {
  const vlans = switchBatchVlans(rows, choices.vlans);
  if ("error" in vlans) return vlans;
  const { vlanById, addedVlans, reusedVlans } = vlans;
  const fail = (line: number, message: string) => ({ error: `Dòng ${line}: ${message}` });
  const addedPorts = new Set<string>();
  const addedLags = new Set<string>();
  const nativeRows: Partial<Record<Field, string[]>> = {};
  const sourceRows: SwitchBatchSourceRows = {};
  function append(field: Field, line: string, sourceRow: number) {
    (nativeRows[field] ??= []).push(line);
    (sourceRows[field] ??= []).push(sourceRow);
  }

  for (const { vlan, line } of addedVlans) append("vlans", switchVlanLine(format, vlan), line);

  const interfaceNames = portNameMap(ports);
  const physicalNames = portNameMap(ports, false);
  const memberPorts = new Map(ports.filter((port) => port.physical && port.lacp &&
    port.cliNameVerified !== false).map((port) => [port.name, port]));
  const { groups, maxGroups, maxMembers, memberGrouping = "media" } = choices.lag;
  const fixedMode = format.lag === "csv-auto" || format.lag === "space-dynamic";
  for (const row of rows) {
    const { type, line, values } = row;
    if (type === "vlan") continue;
    const lag = type === "lacp";
    const shutdown = !lag && supportsSwitchBatchShutdown(os) && values.Mode.toLowerCase() === "shutdown";
    const eligibleNames = lag || (shutdown && os === "AOS-CX") ? physicalNames : interfaceNames;
    const selected = resolveSelection ? resolveSelection(values.Ports)
      : resolvePortSelection(values.Ports, eligibleNames, os);
    if (typeof selected === "string") return fail(line, selected);
    const occupied = selected.names.find((name) => choices.usedPorts.has(name) || addedPorts.has(name));
    if (occupied) return fail(line, `Cổng ${occupied} đã gán trong thiết kế hoặc một dòng khác.`);
    if (shutdown && (values.VLAN || values.Tagged || values["Native tagged"])) {
      return fail(line, "Để trống các cột VLAN khi dùng shutdown.");
    }
    const membership = shutdown ? undefined : switchBatchMembership(values, format, vlanById);
    if (typeof membership === "string") return fail(line, membership);

    if (lag && membership) {
      const name = lagName(values.ID, format, choices.lag);
      if (!name) return fail(line, "Dùng ID hoặc tên LACP hợp lệ cho model.");
      const key = name.toLowerCase();
      if (groups.has(key) || addedLags.has(key)) return fail(line, `Nhóm LACP ${name} đã có trong thiết kế hoặc trong bảng.`);
      if (maxGroups !== undefined && groups.size + addedLags.size >= maxGroups) {
        return fail(line, `Model hỗ trợ tối đa ${maxGroups} nhóm LACP.`);
      }
      const mode = values.LACP.toLowerCase();
      if (fixedMode ? mode && (format.lag !== "csv-auto" || mode !== "auto") : mode !== "active" && mode !== "passive") {
        return fail(line, fixedMode ? "Để trống cột LACP để dùng chế độ của model." : "Nhập active hoặc passive trong cột LACP.");
      }
      const members = selected.names.map((port) => memberPorts.get(port));
      if (members.some((port) => !port) || new Set(members.map((port) => port?.[memberGrouping])).size !== 1 ||
        members.length < 2 || (maxMembers !== undefined && members.length > maxMembers)) {
        return fail(line, `Chọn cổng có hỗ trợ LACP, cùng loại, từ 2${maxMembers === undefined ? " cổng." : ` đến ${maxMembers} cổng.`}`);
      }
      const additions = switchLagLines(format, name, mode === "passive" ? "passive" : "active", selected.names, membership);
      if (!additions) return fail(line, "Kiểm tra chế độ LACP và VLAN của nhóm.");
      append(lagField, additions.lag, line);
      if (additions.port) append("ports", additions.port, line);
      addedLags.add(key);
    } else {
      const selection = selected.ranges.map((range) => compactPortRange(range, eligibleNames) ?? range.join("+")).join("+");
      const addition = membership ? switchPortLine(format, selection, membership.mode, membership.primary, membership.tagged, membership.tagNative)
        : `${selection} shutdown`;
      if (!addition) return fail(line, "Kiểm tra cổng và chế độ VLAN.");
      append("ports", addition, line);
    }
    selected.names.forEach((name) => addedPorts.add(name));
  }

  return {
    lines: Object.fromEntries(Object.entries(nativeRows).map(([field, rows]) => [field, rows.join("\n")])),
    sourceRows,
    addedVlans: addedVlans.length,
    addedPorts: addedPorts.size,
    addedLags: addedLags.size,
    reusedVlans,
    matches: (next) => {
      const parsedVlans = new Map(next.vlans.map(({ id, name }) => [id, name]));
      return addedVlans.every(({ vlan: { id, name } }) => parsedVlans.get(id) === name) &&
        [...addedPorts].every((name) => next.usedPorts.has(name)) && [...addedLags].every((key) => next.lag.groups.has(key));
    },
  };
}
