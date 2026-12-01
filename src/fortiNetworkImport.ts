import type { DeviceCatalogEntry, InterfaceFields, ProjectInput } from "./model.ts";
import { readPastedTable } from "./pasteTable.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";
import { validateInterfaces } from "./validator.ts";

export type FortiNetworkDesign = Pick<ProjectInput, "physical" | "aggregates" | "vlans">;

export type FortiNetworkDraftRow = InterfaceFields & (
  | { type: "port"; ports: string }
  | { type: "aggregate"; name: string; ports: string; mode: string }
  | { type: "vlan"; name: string; parent: string; vlanId: string }
);

interface SourcedDraftRow {
  line: number;
  row: FortiNetworkDraftRow;
}

const columns = ["Type", "Name", "Ports", "Mode", "Parent", "VLAN", "Alias", "IPv4/CIDR"] as const;
type Column = (typeof columns)[number];

export const fortiNetworkBatchHeader = columns.join("\t");

const fields: Record<"port" | "aggregate" | "vlan", readonly Column[]> = {
  port: ["Type", "Ports", "Alias", "IPv4/CIDR"],
  aggregate: ["Type", "Name", "Ports", "Mode", "Alias", "IPv4/CIDR"],
  vlan: ["Type", "Name", "Parent", "VLAN", "Alias", "IPv4/CIDR"],
};

export interface BatchIssue {
  line?: number;
  message: string;
}

type FortiNetworkBatchResult = { network: FortiNetworkDesign } | { issues: BatchIssue[] };

const rowLabels: Record<keyof FortiNetworkDesign, string> = {
  physical: "Cổng vật lý",
  aggregates: "Aggregate LACP",
  vlans: "VLAN",
};

const physicalModelRequired = "Chọn model FortiGate vật lý để thêm nhiều interface.";

export function fortiNetworkPortNames(device: DeviceCatalogEntry) {
  return {
    physical: portNameMap(device.ports, false),
    lacp: portNameMap(device.ports.map((port) => port.lacp ? port : { ...port, physical: false }), false),
    vlan: portNameMap(device.ports),
  };
}

export function readFortiNetworkBatch(text: string, project: ProjectInput, device: DeviceCatalogEntry): FortiNetworkBatchResult {
  if (!device.fortios || device.hypervisor || device.cloudProvider) {
    return { issues: [{ message: physicalModelRequired }] };
  }
  const parsed = parseFortiNetworkBatch(text);
  return parsed.issues ? { issues: parsed.issues } : prepareFortiNetworkRows(parsed.rows, project, device);
}

export function parseFortiNetworkBatch(text: string): { rows: SourcedDraftRow[]; issues?: never } |
  { issues: BatchIssue[]; rows?: SourcedDraftRow[] } {
  const table = readPastedTable(text);
  if ("error" in table) return { issues: [{ message: table.error }] };
  const [header, ...rows] = table.rows;
  if (!header) return { issues: [{ message: "Dán bảng có hàng tiêu đề và các dòng cấu hình." }] };

  const columnByName = new Map(columns.map((column) => [column.toLowerCase(), column]));
  const headerColumns = header.cells.map((cell) => columnByName.get(cell.toLowerCase()));
  const headerSet = new Set(headerColumns);
  if (headerSet.has(undefined) || headerSet.size !== headerColumns.length || !headerSet.has("Type")) {
    return { issues: [{ line: header.line, message: "Dùng các tiêu đề cột trong mẫu, gồm Type. Mỗi tiêu đề xuất hiện một lần." }] };
  }
  if (!rows.length) return { issues: [{ message: "Thêm ít nhất một dòng cấu hình dưới hàng tiêu đề." }] };

  const drafts: SourcedDraftRow[] = [];
  const issues: BatchIssue[] = [];
  for (const { line, cells } of rows) {
    if (cells.slice(headerColumns.length).some(Boolean)) {
      issues.push({ line, message: "Dữ liệu vượt quá số cột trong hàng tiêu đề." });
      continue;
    }
    const value = (column: Column) => cells[headerColumns.indexOf(column)] ?? "";
    const type = value("Type").toLowerCase();
    if (type !== "port" && type !== "aggregate" && type !== "vlan") {
      issues.push({ line, message: "Nhập port, aggregate hoặc vlan trong cột Type." });
      continue;
    }
    const unexpected = columns.find((column) => value(column) && !fields[type].includes(column));
    if (unexpected) {
      issues.push({ line, message: `Kiểm tra cột ${unexpected} cho dòng ${type}.` });
      continue;
    }

    const addressing = { alias: value("Alias"), cidr: value("IPv4/CIDR") };
    if (type === "vlan") {
      drafts.push({ line, row: { type, name: value("Name"), parent: value("Parent"), vlanId: value("VLAN"), ...addressing } });
    } else if (type === "aggregate") {
      drafts.push({ line, row: { type, name: value("Name"), ports: value("Ports"), mode: value("Mode"), ...addressing } });
    } else {
      drafts.push({ line, row: { type, ports: value("Ports"), ...addressing } });
    }
  }
  return issues.length ? { issues, rows: drafts } : { rows: drafts };
}

export function prepareFortiNetworkRows(rows: readonly SourcedDraftRow[], project: ProjectInput, device: DeviceCatalogEntry): FortiNetworkBatchResult {
  if (!device.fortios || device.hypervisor || device.cloudProvider) {
    return { issues: [{ message: physicalModelRequired }] };
  }
  if (!rows.length) return { issues: [{ message: "Thêm ít nhất một dòng cấu hình." }] };

  const network = {
    physical: [...project.physical],
    aggregates: [...project.aggregates],
    vlans: [...project.vlans],
  };
  const ports = fortiNetworkPortNames(device);
  const monitorPorts = project.deployment?.kind === "fortigate-ha"
    ? [project.deployment.wanPort, project.deployment.lanPort] : [];
  const issues: BatchIssue[] = [];
  const lineByRow = new Map<string, number>();
  for (const { line, row } of rows) {
    const addressing = { alias: row.alias.trim(), cidr: row.cidr.trim() };
    if (row.type === "vlan") {
      lineByRow.set(`vlans.${network.vlans.length}`, line);
      network.vlans.push({ name: row.name.trim(), parent: row.parent.trim(), vlanId: row.vlanId.trim(), ...addressing });
      continue;
    }

    const portText = row.ports.trim();
    if (!portText) {
      issues.push({ line, message: "Nhập tên cổng hoặc dải cổng." });
      continue;
    }
    const selection = resolvePortSelection(portText, row.type === "port" ? ports.physical : ports.lacp, device.os);
    if (typeof selection === "string") {
      issues.push({ line, message: selection });
      continue;
    }
    if (row.type === "aggregate") {
      const monitor = selection.names.find((port) => monitorPorts.includes(port));
      if (monitor) {
        issues.push({ line, message: `Cổng ${monitor} đang dùng giám sát HA. Chọn cổng khác cho LACP hoặc chỉnh cổng giám sát.` });
        continue;
      }
      lineByRow.set(`aggregates.${network.aggregates.length}`, line);
      network.aggregates.push({ name: row.name.trim(), mode: row.mode.trim().toLowerCase(), members: selection.names, ...addressing });
      continue;
    }
    if (addressing.cidr && selection.names.length > 1) {
      issues.push({ line, message: "Đặt mỗi cổng có IPv4/CIDR trên một dòng riêng." });
      continue;
    }
    for (const port of selection.names) {
      lineByRow.set(`physical.${network.physical.length}`, line);
      network.physical.push({ port, ...addressing });
    }
  }
  if (issues.length) return { issues };

  const aggregateNames = new Map(network.aggregates.map(({ name }) => [name.toLowerCase(), name]));
  for (let index = project.vlans.length; index < network.vlans.length; index++) {
    const vlan = network.vlans[index];
    const key = vlan.parent.toLowerCase();
    const parent = aggregateNames.get(key) ?? ports.vlan.get(key);
    if (!parent) {
      issues.push({ line: lineByRow.get(`vlans.${index}`), message: "Chọn Parent là cổng hỗ trợ VLAN hoặc tên aggregate đã khai báo." });
      continue;
    }
    network.vlans[index] = { ...vlan, parent };
  }
  if (issues.length) return { issues };
  for (const { severity, path, message } of validateInterfaces({ ...project, ...network }, device).issues) {
    if (severity !== "error") continue;
    const [section, index] = path.split(".");
    const line = lineByRow.get(`${section}.${index}`);
    const label = rowLabels[section as keyof FortiNetworkDesign];
    const location = label && index !== undefined ? `${label} ${Number(index) + 1} trong bản nháp. ` : "";
    issues.push(line === undefined ? { message: `${location}${message}` } : { line, message });
  }
  return issues.length ? { issues } : { network };
}
