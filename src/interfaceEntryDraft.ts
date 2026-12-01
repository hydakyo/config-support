import type { FortiEntryRow } from "./liveInterfaceDesign.ts";
import type { GaiaClusterRow } from "./liveGaiaClusterDesign.ts";
import type { PanosEntryRow } from "./livePanosDesign.ts";
import type { RoutedEntryRow } from "./liveRoutedDesign.ts";
import type { SanAliasEntry, SanZoneDraft } from "./liveSanDesign.ts";
import type { SrxClusterRow } from "./liveSrxClusterDesign.ts";
import type { SwitchDesignRow } from "./liveSwitchDesign.ts";

const maxRows = 8192;

export type DraftInterfaceEntries = {
  "fortigate-rows"?: FortiEntryRow[];
  "switch-rows"?: SwitchDesignRow[];
  "san-aliases"?: SanAliasEntry[];
  "san-zone"?: SanZoneDraft[];
  "panos-rows"?: PanosEntryRow[];
  "routed-rows"?: RoutedEntryRow[];
  "gaia-cluster-rows"?: GaiaClusterRow[];
  "srx-cluster-rows"?: SrxClusterRow[];
  "switch-table"?: string;
  "fortigate-table"?: string;
  "san-alias-table"?: string;
};

export function record(value: unknown, label: string): Record<string, unknown> {
  if (value !== null && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return value as Record<string, unknown>;
  }
  throw new Error(`Kiểm tra cấu trúc dữ liệu của ${label} trong bản nháp.`);
}

export function own(data: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(data, key) ? data[key] : undefined;
}

export function checkedText(value: unknown, label: string, multiline = false): string {
  if (typeof value !== "string") throw new Error(`Kiểm tra giá trị dạng văn bản của ${label}.`);
  if (value.length > (multiline ? 512 * 1024 : 4096) || (multiline && value.split(/\r\n?|\n/, maxRows + 1).length > maxRows)) {
    throw new Error(`Dữ liệu ${label} quá dài. Rút gọn rồi lưu lại bản nháp.`);
  }
  return value;
}

export function rows<T>(value: unknown, label: string, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > maxRows) throw new Error(`Kiểm tra danh sách ${label} trong bản nháp.`);
  return Array.from(value, read);
}

function inputText(value: unknown, label: string): string {
  const text = checkedText(value, label);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(text)) throw new Error(`Kiểm tra ký tự trong ${label}.`);
  return text;
}

function input(row: Record<string, unknown>, key: string) {
  return inputText(own(row, key), key);
}

function option<const T extends string>(row: Record<string, unknown>, key: string, choices: readonly T[]): T {
  const value = own(row, key);
  const match = choices.find((choice) => choice === value);
  if (match === undefined) throw new Error(`Kiểm tra lựa chọn ${key} trong bản nháp.`);
  return match;
}

function list(row: Record<string, unknown>, key: string): string[] {
  return rows(own(row, key), key, (item) => inputText(item, key));
}

function editorRows<T>(value: unknown, label: string, idField: "key" | "id",
  read: (row: Record<string, unknown>, id: number) => T): T[] {
  let previous = -1;
  return rows(value, label, (item) => {
    const row = record(item, label);
    const id = own(row, idField);
    // New rows take the last saved ID plus one. Keep the append order and reject duplicate IDs.
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= previous || id >= Number.MAX_SAFE_INTEGER - maxRows) {
      throw new Error(`Kiểm tra thứ tự và chỉ số dòng của ${label} trong bản nháp.`);
    }
    previous = id;
    return read(row, id);
  });
}

function readFortiRows(value: unknown): FortiEntryRow[] {
  return editorRows(value, "dòng FortiGate", "key", (entry, key) => {
    const row = record(own(entry, "row"), "dòng FortiGate");
    const type = option(row, "type", ["port", "aggregate", "vlan"]);
    const address = { alias: input(row, "alias"), cidr: input(row, "cidr") };
    if (type === "port") return { key, row: { type, ...address, ports: input(row, "ports") } };
    if (type === "aggregate") return { key, row: { type, ...address, name: input(row, "name"),
      ports: input(row, "ports"), mode: option(row, "mode", ["active", "passive"]) } };
    return { key, row: { type, ...address, name: input(row, "name"),
      parent: input(row, "parent"), vlanId: input(row, "vlanId") } };
  });
}

function readSwitchRows(value: unknown): SwitchDesignRow[] {
  return editorRows(value, "dòng switch Ethernet", "key", (row, key) => {
    const rawMembership = own(row, "membership");
    const data = rawMembership === null ? null : record(rawMembership, "VLAN của cổng switch");
    const membership = data && {
      mode: option(data, "mode", ["access", "trunk"]),
      vlanId: input(data, "vlanId"),
      taggedIds: list(data, "taggedIds"),
      tagNative: own(data, "tagNative"),
    };
    if (membership && typeof membership.tagNative !== "boolean") throw new Error("Kiểm tra lựa chọn native VLAN trong bản nháp.");
    return { key, type: option(row, "type", ["vlan", "port", "lacp"]), id: input(row, "id"), name: input(row, "name"),
      portsA: input(row, "portsA"), portsB: input(row, "portsB"),
      lacp: option(row, "lacp", ["", "active", "passive", "active/non-nexus", "passive/non-nexus"]),
      ...(own(row, "lagScope") === undefined ? {} : { lagScope: option(row, "lagScope", ["a", "b", "mclag"]) }),
      membership: membership && { ...membership, tagNative: membership.tagNative === true } };
  });
}

// Conversational rows are addressed by VLAN, port range or LAG. Editor keys belong to the browser draft.
export function readAssistantSwitchRows(value: unknown): SwitchDesignRow[] {
  const indexed = rows(value, "dòng switch của trợ lý", (item) => record(item, "dòng switch của trợ lý"))
    .map((row, key) => ({ ...row, key, membership: row.type === "vlan" ? null : row.membership }));
  return readSwitchRows(indexed);
}

function readSanAliases(value: unknown): SanAliasEntry[] {
  return editorRows(value, "alias SAN", "id", (row, id) => ({ id, name: input(row, "name"),
    role: option(row, "role", ["", "initiator", "target"]), a: input(row, "a"), b: input(row, "b") }));
}

function readSanZones(value: unknown): SanZoneDraft[] {
  return editorRows(value, "zone SAN", "id", (row, id) => {
    const batch = own(row, "batch");
    const plan = batch === undefined ? undefined : record(batch, "nhóm zone SAN");
    return { id, requestedScope: option(row, "requestedScope", ["A", "B", "both"]), initiator: input(row, "initiator"),
      targets: list(row, "targets"), ...(own(row, "name") === undefined ? {} : { name: input(row, "name") }),
      ...(plan ? { batch: { initiators: list(plan, "initiators"), layout: option(plan, "layout", ["per-pair", "per-initiator"]) } } : {}) };
  });
}

function readPanosRows(value: unknown): PanosEntryRow[] {
  return editorRows(value, "dòng Palo Alto", "key", (row, key) => {
    const kind = option(row, "kind", ["ethernet", "aggregate", "vlan"]);
    const address = { cidr: input(row, "cidr"), zone: input(row, "zone") };
    if (kind === "ethernet") return { key, kind, ...address, port: input(row, "port"),
      addressMode: option(row, "addressMode", ["none", "static", "dhcp", "dhcp-default"]) };
    if (kind === "aggregate") return { key, kind, ...address, name: input(row, "name"), mode: option(row, "mode", ["active", "passive"]),
      members: list(row, "members"), addressMode: option(row, "addressMode", ["none", "static"]) };
    return { key, kind, ...address, parent: input(row, "parent"), tag: input(row, "tag") };
  });
}

function readRoutedRows(value: unknown): RoutedEntryRow[] {
  return editorRows(value, "dòng cấu hình Layer 3", "key", (row, key) => {
    const kind = option(row, "kind", ["ethernet", "aggregate", "vlan"]);
    const address = { cidr: input(row, "cidr"), nameif: input(row, "nameif"),
      level: input(row, "level"), standby: input(row, "standby") };
    if (kind === "ethernet") return { key, kind, ...address, port: input(row, "port") };
    if (kind === "aggregate") return { key, kind, ...address, id: input(row, "id"), members: list(row, "members") };
    return { key, kind, ...address, parent: input(row, "parent"), tag: input(row, "tag") };
  });
}

function readGaiaClusterRows(value: unknown): GaiaClusterRow[] {
  return editorRows(value, "dòng ClusterXL", "key", (row, key) => {
    const kind = option(row, "kind", ["ethernet", "aggregate", "vlan"]);
    const address = { cidr: input(row, "cidr"), peer: input(row, "peer"), vip: input(row, "vip") };
    if (kind === "ethernet") return { key, kind, ...address, port: input(row, "port") };
    if (kind === "aggregate") return { key, kind, ...address, id: input(row, "id"), members: list(row, "members") };
    return { key, kind, ...address, parent: input(row, "parent"), tag: input(row, "tag") };
  });
}

function readSrxClusterRows(value: unknown): SrxClusterRow[] {
  return editorRows(value, "dòng SRX Chassis Cluster", "key", (row, key) => {
    const kind = option(row, "kind", ["reth", "vlan"]);
    const cidr = input(row, "cidr");
    if (kind === "reth") return { key, kind, cidr, id: input(row, "id"), membersA: list(row, "membersA"), membersB: list(row, "membersB") };
    return { key, kind, cidr, parent: input(row, "parent"), tag: input(row, "tag") };
  });
}

export function readInterfaceEntries(value: unknown): DraftInterfaceEntries {
  const data = record(value, "dữ liệu đang nhập ở Interfaces");
  const readers = {
    "fortigate-rows": readFortiRows,
    "switch-rows": readSwitchRows,
    "san-aliases": readSanAliases,
    "san-zone": readSanZones,
    "panos-rows": readPanosRows,
    "routed-rows": readRoutedRows,
    "gaia-cluster-rows": readGaiaClusterRows,
    "srx-cluster-rows": readSrxClusterRows,
    "switch-table": (raw) => checkedText(raw, "bảng Ethernet", true),
    "fortigate-table": (raw) => checkedText(raw, "bảng FortiGate", true),
    "san-alias-table": (raw) => checkedText(raw, "bảng alias SAN", true),
  } satisfies { [K in keyof DraftInterfaceEntries]-?: (raw: unknown) => NonNullable<DraftInterfaceEntries[K]> };

  return Object.fromEntries(Object.entries(readers).flatMap(([key, read]) => {
    const raw = own(data, key);
    if (raw === undefined) return [];
    const entries = read(raw);
    return entries.length ? [[key, entries] as const] : [];
  }));
}
