import type { DeviceCatalogEntry, Issue, ProjectInput } from "../model.ts";
import { appendPrefix, readPastedTable, type PastedRow } from "../pasteTable.ts";
import type { PlatformAdapter, PlatformField, PlatformOutput } from "../platform.ts";
import { formatPortRange, portNameMap, resolvePortSelection } from "../portRange.ts";
import { conflictingMdsLicenseChassis, mdsLicenseChassisConflictMessage, sanPortLicenseStates } from "../sanPortLicense.ts";
import { compareSanZoning, sanZoningTargetKey, type SanZoningReview } from "../sanZoningObservation.ts";
import { integerInRange, isUnicastIpv4, parseCidr, validHostname, type ParsedAddress } from "../validator.ts";
import { renderSanFos, sanFosDevices, sanFosOs } from "./sanFos.ts";
import { isMds9132t, isMds9132tExpansionPort, isMdsMultiservice, mds9132t, renderSanMds, sanMdsDevices, sanMdsOs, type SanMdsZoningMode } from "./sanMds.ts";

export interface SanFabricDesign {
  hostname: string;
  address?: ParsedAddress;
  gateway?: string;
  ntp?: string;
  ports: string[];
  vsan?: number;
  mdsZoningMode?: SanMdsZoningMode;
  endpoints: { name: string; wwpn: string }[];
  zones: { name: string; initiator: string; targets: string[] }[];
  zoneset: string;
}

export interface SanCommandSet {
  baseline: string;
  ports?: string;
  mode?: string;
  zoning?: string;
  activate?: string;
  commit?: string;
  enable?: string;
  save?: string;
}

const sides = ["A", "B"] as const;
type SanSide = (typeof sides)[number];
export type SanZoneScope = SanSide | "both";
export type SanZoneLayout = "per-pair" | "per-initiator";
export const sanReviewFields = sides.flatMap((side) => [`sanIsolated${side}`, `sanActive${side}`]);
const yesOption = (label: string) => [{ value: "yes", label }];

export function isSanDevice(device?: DeviceCatalogEntry) {
  return device?.os === sanFosOs || device?.os === sanMdsOs;
}

export function sanFabricSides(platform?: ProjectInput["platform"]) {
  return platform?.sanMode === "dual" ? sides : [sides[0]] as const;
}

export function sanMirrorsPortsB(platform?: ProjectInput["platform"]) {
  return platform?.sanMode === "dual" && platform.sanMirrorPortsB === "yes";
}

export function sanPortText(platform: ProjectInput["platform"], side: SanSide) {
  const source = side === "B" && sanMirrorsPortsB(platform) ? "A" : side;
  return platform?.[`sanPorts${source}`] ?? "";
}

export function sanFabricPorts(device: DeviceCatalogEntry, platform: ProjectInput["platform"], side: SanSide) {
  return isMds9132t(device) && platform?.[`sanMdsModule${side}`] !== mds9132t.module
    ? device.ports.slice(0, mds9132t.basePorts) : device.ports;
}

export function sanMdsZoningModeValue(platform: ProjectInput["platform"], side: SanSide) {
  return platform?.[`sanMdsZoningMode${side}`]?.trim() || "basic";
}

export function updateSanPlatform(previous: Record<string, string> | undefined, patch: Record<string, string>) {
  const next = { ...previous, ...patch };
  const changes = Object.keys(patch).filter((key) => patch[key] !== previous?.[key]);
  for (const side of sides) {
    const isolated = `sanIsolated${side}`;
    const active = `sanActive${side}`;
    const ports = `sanPorts${side}`;
    const designChanged = sanPortText(previous, side) !== sanPortText(next, side) || changes.some((key) => key === "sanMode" ||
      (key.startsWith("san") && key.endsWith(side) && key !== isolated && key !== active && key !== ports));
    if (designChanged) delete next[isolated];
    if (designChanged || changes.includes(isolated)) delete next[active];
  }
  return next;
}

export function sanZoningObservationsForDesign(observations: ProjectInput["sanZoningObservations"],
  previous: ProjectInput["platform"], next: ProjectInput["platform"]) {
  if (!observations) return observations;
  const valid = { ...observations };
  const changed = (key: string) => previous?.[key] !== next?.[key];
  for (const side of sides) {
    const mode = `sanMdsZoningMode${side}`;
    const isolation = `sanIsolated${side}`;
    if (changed(`sanVsan${side}`) || changed(mode) || (side === "B" && (changed("sanMode") || changed("sanHostnameB"))) ||
        (sanMdsZoningModeValue(previous, side) === "enhanced" && next?.[isolation] !== "yes")) delete valid[side];
  }
  return valid;
}

export function sanPreflight(device: DeviceCatalogEntry) {
  return device.os === sanMdsOs
    ? ["show version", "show inventory", "show npv status", "show vsan usage", "show interface brief",
      "show system default zone", "show zone status", "show port-license"]
    : ["version", "switchshow", "fabricshow", "fosconfig --show", "cfgshow", "cfgtransshow --opentrans", "defzone --show", "license --show -port"];
}

const sanModeField: PlatformField = {
  key: "sanMode", label: "Kiểu triển khai",
  options: [{ value: "single", label: "Một switch · Fabric A" }, { value: "dual", label: "Hai switch · Fabric A/B độc lập" }],
};
export const sanModeOptions = sanModeField.options!;

function fieldsForDevice(device: DeviceCatalogEntry): PlatformField[] {
  const mds = device.os === sanMdsOs;
  const first = device.ports[0].name;
  const last = device.ports.at(-1)!.name;
  return [sanModeField, ...sides.flatMap((side): PlatformField[] => [
    ...(side === "B" ? [{ key: "sanHostnameB", label: "Hostname fabric B", hint: "Dùng tên riêng cho console của switch B." }] : []),
    { key: `sanMgmt${side}`, label: "IP quản trị / CIDR", hint: "Ví dụ 192.0.2.10/24. Dùng cổng quản trị riêng và kết nối console khi đổi IP." },
    { key: `sanGateway${side}`, label: "Gateway quản trị (tùy chọn)" },
    { key: `sanNtp${side}`, label: "NTP IPv4 (tùy chọn)" },
    ...(mds ? [{ key: `sanVsan${side}`, label: "VSAN ID", hint: "Dùng một VSAN mới từ 2 đến 4093 trên switch này.", section: "interfaces" as const }] : []),
    ...(mds ? [{ key: `sanMdsZoningMode${side}`, label: `Chế độ zoning fabric ${side}`, section: "interfaces" as const,
      options: [{ value: "basic", label: "Basic Zoning" }, { value: "enhanced", label: "Enhanced Zoning" }],
      hint: "Enhanced tạo phiên thay đổi theo VSAN. Đối chiếu cấu hình chờ rồi commit từng fabric trên đúng console." }] : []),
    ...(isMds9132t(device) ? [{ key: `sanMdsModule${side}`, label: `Module FC fabric ${side}`, section: "interfaces" as const,
      options: [{ value: mds9132t.module, label: `${mds9132t.module} · thêm fc1/17–32` }],
      hint: "Chọn module nếu có trong thiết kế. Đối chiếu module trên chassis và trạng thái acquired của các cổng đã chọn trong show port-license trước khi nạp." }] : []),
    ...(side === "B" ? [{ key: "sanMirrorPortsB", label: "Dùng dải cổng của fabric A", section: "interfaces" as const,
      options: yesOption("Dùng dải cổng của fabric A") }] : []),
    { key: `sanPorts${side}`, label: "Cổng FC cho host và storage", section: "interfaces",
      hint: isMds9132t(device) ? "Cổng cố định fc1/1–16. Chọn module để dùng thêm fc1/17–32. Ví dụ fc1/1-4+fc1/16."
        : `Dải CLI ${first} đến ${last}. Ví dụ ${formatPortRange(first, device.ports[7].name)}. Dùng + để ghép dải.` },
    { key: `sanEndpoints${side}`, label: "Alias và WWPN", section: "interfaces", multiline: true,
      hint: "Mỗi dòng một cổng. Ví dụ ESX01_HBA1,initiator,10:00:00:00:00:00:00:01 hoặc ARRAY_P1,target,50:00:00:00:00:00:00:01." },
    { key: `sanZones${side}`, label: "Zone", section: "interfaces", multiline: true,
      hint: "Một initiator mỗi zone. Ví dụ Z_ESX01,ESX01_HBA1,ARRAY_P1+ARRAY_P2." },
    { key: `sanZoneset${side}`, label: mds ? "Tên zoneset (tùy chọn)" : "Tên zoning config (tùy chọn)", section: "interfaces",
      hint: mds ? "Wizard mặc định dùng ZSET_ theo hostname." : "Wizard mặc định dùng CFG_ theo hostname." },
    { key: `sanIsolated${side}`, label: `Xác nhận fabric ${side} mới và đang cô lập`, section: "interfaces",
      options: yesOption("Đã đối chiếu trên console"),
      hint: mds ? "Đúng model và firmware, rút cáp FC và ISL, tắt NPV. Chọn VSAN mới với Interop mặc định. Với Basic, kiểm tra mặc định tạo VSAN ở mode basic."
        : "Đúng model và firmware, FC chưa cắm, Native mode, logical switch mặc định, zoning trống và chưa có transaction." },
    { key: `sanActive${side}`, label: `Xác nhận zoning active fabric ${side}`, section: "interfaces",
      options: yesOption("Đã đối chiếu zoning và giấy phép cổng"),
      hint: mds ? "Đối chiếu zoneset active, WWPN và default-zone deny. Các cổng đã chọn phải tắt, thuộc đúng VSAN, ở mode F, trunk off và có license."
        : "Đối chiếu cấu hình active, WWPN và No Access. Các cổng đã chọn phải tắt bền vững, đã cấu hình E_Port Off và có license." },
  ])];
}

type Report = (key: string, message: string, line?: number, pending?: true) => void;
type Endpoint = SanFabricDesign["endpoints"][number] & { role: "initiator" | "target"; line: number };

function wwpn(value: string) {
  const compact = /^[0-9a-f]{16}$/i.test(value) ? value : /^(?:[0-9a-f]{2}:){7}[0-9a-f]{2}$/i.test(value) ? value.replaceAll(":", "") : "";
  if (!compact || /^(?:0{16}|f{16})$/i.test(compact)) return;
  return compact.toLowerCase().match(/../g)!.join(":");
}

function validZoneName(value: string) {
  return /^[a-z][a-z0-9_-]{0,63}$/i.test(value) && !/^d_+efault_+/i.test(value);
}

function readRows(text: string) {
  return text.split(/\r\n?|\n/).flatMap((row, index) => row.trim() ? [{
    cells: row.trim().split(",").map((cell) => cell.trim()), line: index + 1,
  }] : []);
}

function readZoning(endpointText: string, zoneText: string, zoneset: string, report: Report) {
  const endpoints = new Map<string, Endpoint>();
  const seenWwpns = new Set<string>();
  const zones: SanFabricDesign["zones"] = [];
  const names = new Set([zoneset.toLowerCase()]);
  for (const { cells, line } of readRows(endpointText)) {
    const [name, role, rawWwpn] = cells;
    const address = wwpn(rawWwpn ?? "");
    const key = name.toLowerCase();
    if (cells.length !== 3 || !validZoneName(name) || (role !== "initiator" && role !== "target") || !address) {
      report("Endpoints", "Nhập alias,initiator|target,WWPN. WWPN cần đủ 16 chữ số hex.", line);
    } else if (names.has(key) || seenWwpns.has(address)) {
      report("Endpoints", "Alias hoặc WWPN bị trùng trong fabric này, hoặc alias trùng tên cấu hình zoning.", line);
    } else {
      endpoints.set(key, { name, role, wwpn: address, line });
      names.add(key);
      seenWwpns.add(address);
    }
  }
  for (const { cells, line } of readRows(zoneText)) {
    const [name, initiatorName, targetList] = cells;
    const key = name.toLowerCase();
    const initiator = endpoints.get(initiatorName?.toLowerCase());
    const targets = targetList?.split("+").map((target) => endpoints.get(target.trim().toLowerCase())) ?? [];
    if (cells.length !== 3 || !validZoneName(name) || names.has(key)) {
      report("Zones", "Nhập tên zone riêng theo cú pháp ZONE,INITIATOR_ALIAS,TARGET_ALIAS[+TARGET_ALIAS].", line);
    } else if (initiator?.role !== "initiator" || !targets.length || targets.some((target) => target?.role !== "target")) {
      report("Zones", "Chọn đúng một alias initiator và các alias target đã khai báo trong fabric này.", line);
    } else if (new Set(targets).size !== targets.length) {
      report("Zones", "Mỗi alias target chỉ xuất hiện một lần trong zone.", line);
    } else {
      zones.push({ name, initiator: initiator.name, targets: targets.map((target) => target!.name) });
      names.add(key);
    }
  }
  return { endpoints: [...endpoints.values()], zones };
}

function crossFabricWwpns(a: readonly Endpoint[], b: readonly Endpoint[]) {
  const byWwpn = new Map(a.map((endpoint) => [endpoint.wwpn, endpoint]));
  return b.flatMap((endpoint) => {
    const other = byWwpn.get(endpoint.wwpn);
    return other ? [[other, endpoint] as const] : [];
  });
}

function sanZonesetName(hostname: string, mds: boolean, configured: string) {
  return configured || (mds ? "ZSET_" : "CFG_") + hostname.replaceAll("-", "_");
}

function declaredNames(text: string) {
  return new Set(readRows(text).map(({ cells }) => cells[0].toLowerCase()));
}

function readPlannerFabric(project: ProjectInput, side: SanSide) {
  const values = project.platform ?? {};
  const hostname = side === "A" ? project.device.hostname : values.sanHostnameB?.trim() ?? "";
  const mds = sanMdsDevices.some(({ model, vendor }) => model === project.device.model && vendor === project.device.vendor);
  const zoneset = sanZonesetName(hostname, mds, values[`sanZoneset${side}`]?.trim() ?? "");
  const endpointText = values[`sanEndpoints${side}`] ?? "";
  const zoneText = values[`sanZones${side}`] ?? "";
  const { endpoints } = readZoning(endpointText, zoneText, zoneset, () => {});
  return { side, zoneset, endpointText, zoneText, endpoints,
    endpointNames: declaredNames(endpointText), zoneNames: declaredNames(zoneText) };
}

function isWwpnHeader(cells: string[]) {
  const [name, role, a, b] = cells.map((cell) => cell.toLowerCase());
  return (cells.length === 3 || cells.length === 4) && name === "alias" &&
    ["vai trò", "vai tro", "role"].includes(role) && ["wwpn a", "wwpn"].includes(a) &&
    (b === undefined || b === "wwpn b");
}

type SanWwpnPlan = { error: string } | {
  patch: Record<string, string>; added: Record<SanSide, number>;
};

export function planSanWwpnImport(project: ProjectInput, text: string): SanWwpnPlan {
  const table = parseSanWwpnTable(text);
  return "error" in table ? table : planSanWwpnRows(project, table.rows);
}

export function parseSanWwpnTable(text: string): { rows: PastedRow[] } | { error: string } {
  const table = readPastedTable(text);
  if ("error" in table) return table;
  const rows = table.rows[0] && isWwpnHeader(table.rows[0].cells) ? table.rows.slice(1) : table.rows;
  return rows.length ? { rows } : { error: "Dán ít nhất một dòng alias và WWPN." };
}

export function planSanWwpnRows(project: ProjectInput, rows: readonly PastedRow[]): SanWwpnPlan {
  if (!rows.length) return { error: "Dán ít nhất một dòng alias và WWPN." };
  const fabrics = sanFabricSides(project.platform).map((side) => {
    const plan = readPlannerFabric(project, side);
    return { ...plan, aliases: new Map(plan.endpoints.map((endpoint) => [endpoint.name.toLowerCase(), endpoint])),
      rows: [] as { text: string; source: number }[] };
  });
  const dual = fabrics.length === 2;

  for (const { cells, line } of rows) {
    const [name = "", roleText = "", a = "", b = ""] = cells.map((cell) => cell.trim());
    const role = roleText.toLowerCase();
    if (cells.length < 3 || cells.length > 4 || !validZoneName(name) || (role !== "initiator" && role !== "target")) {
      return { error: `Dòng ${line} · Nhập Alias, vai trò initiator hoặc target và WWPN theo từng fabric.` };
    }
    if (!dual && b) return { error: `Dòng ${line} · Chọn triển khai Fabric A/B để nhập WWPN B.` };
    if (!a && !b) return { error: `Dòng ${line} · Nhập WWPN cho ít nhất một fabric.` };
    for (const fabric of fabrics) {
      const raw = fabric.side === "A" ? a : b;
      if (!raw) continue;
      const address = wwpn(raw);
      const label = `Dòng ${line} · Fabric ${fabric.side}`;
      if (!address) return { error: `${label} · WWPN cần đủ 16 chữ số hex.` };
      const key = name.toLowerCase();
      const existing = fabric.aliases.get(key);
      if (existing?.role === role && existing.wwpn === address) continue;
      if (existing) return { error: `${label} · Alias ${name} đã có vai trò hoặc WWPN khác.` };
      if (fabric.endpointNames.has(key)) return { error: `${label} · Kiểm tra dòng đã khai báo cho alias ${name}.` };
      if (fabric.zoneNames.has(key)) return { error: `${label} · Alias ${name} trùng tên zone đã khai báo.` };
      fabric.aliases.set(key, { name, role, wwpn: address, line });
      fabric.rows.push({ text: `${name},${role},${address}`, source: line });
    }
  }

  const patch: Record<string, string> = {};
  const added = { A: 0, B: 0 };
  const captures = new Map<SanSide, { endpoints: Endpoint[]; originalLine: (endpoint: Endpoint) => number | undefined }>();
  for (const fabric of fabrics) {
    const prefix = appendPrefix(fabric.endpointText);
    const firstNew = prefix.split(/\r\n?|\n/).length;
    const sourceLine = (line?: number) => line === undefined ? undefined : fabric.rows[line - firstNew]?.source;
    const endpointText = fabric.rows.length ? prefix + fabric.rows.map((row) => row.text).join("\n") : fabric.endpointText;
    let issue: string | undefined;
    const { endpoints } = readZoning(endpointText, fabric.zoneText, fabric.zoneset, (field, message, line) => {
      const source = sourceLine(line);
      if (field === "Endpoints" && source !== undefined) issue ??= `Dòng ${source} · Fabric ${fabric.side} · ${message}`;
    });
    if (issue) return { error: issue };
    captures.set(fabric.side, { endpoints, originalLine: (endpoint) => sourceLine(endpoint.line) });
    if (fabric.rows.length) patch[`sanEndpoints${fabric.side}`] = endpointText;
    added[fabric.side] = fabric.rows.length;
  }
  const a = captures.get("A");
  const b = captures.get("B");
  if (a && b) {
    for (const [endpointA, endpointB] of crossFabricWwpns(a.endpoints, b.endpoints)) {
      const line = b.originalLine(endpointB) ?? a.originalLine(endpointA);
      if (line !== undefined) return { error: `Dòng ${line} · WWPN ${endpointA.wwpn} trùng giữa hai fabric. Đối chiếu cổng nguồn ở A và B.` };
    }
  }
  return { patch, added };
}

function zonePlannerState(project: ProjectInput, scope: SanZoneScope) {
  const plans = sanFabricSides(project.platform).map((side) => readPlannerFabric(project, side));
  const [a, b] = plans;
  const blocked = new Set(b ? crossFabricWwpns(a.endpoints, b.endpoints).map(([endpoint]) => endpoint.wwpn) : []);
  const fabrics = plans.filter(({ side }) => scope === "both" || scope === side);
  const eligible = fabrics.length === (scope === "both" ? 2 : 1) ? fabrics.map((fabric) =>
    new Map(fabric.endpoints.filter(({ wwpn }) => !blocked.has(wwpn)).map((endpoint) => [endpoint.name.toLowerCase(), endpoint]))) : [];
  const choices = [...(eligible[0]?.values() ?? [])].filter(({ name, role }) =>
    eligible.every((map) => map.get(name.toLowerCase())?.role === role));
  const names = new Set(fabrics.flatMap(({ endpointNames, zoneNames, zoneset }) =>
    [...endpointNames, ...zoneNames, zoneset.toLowerCase()]));
  return { fabrics, eligible, choices, names };
}

export function sanZonePlannerOptions(project: ProjectInput, scope: SanZoneScope, initiator: string) {
  const { choices, names } = zonePlannerState(project, scope);
  const selected = choices.find(({ name, role }) => role === "initiator" && name.toLowerCase() === initiator.toLowerCase());
  return {
    initiators: choices.filter(({ role }) => role === "initiator").map(({ name }) => name),
    targets: choices.filter(({ role }) => role === "target").map(({ name }) => name),
    suggestion: selected ? nextSanZoneName(`Z_${selected.name}`, names) : "",
  };
}

function nextSanZoneName(base: string, used: ReadonlySet<string>, suffixes?: Map<string, number>) {
  const short = base.slice(0, 64);
  const key = short.toLowerCase();
  if (!used.has(key)) return short;
  let index = suffixes?.get(key) ?? 2;
  for (;;) {
    const suffix = `_${index}`;
    const name = short.slice(0, 64 - suffix.length) + suffix;
    index += 1;
    if (used.has(name.toLowerCase())) continue;
    suffixes?.set(key, index);
    return name;
  }
}

export function planSanZone(project: ProjectInput, scope: SanZoneScope, name: string, initiator: string,
  targets: readonly string[]): { error: string } | { patch: Record<string, string> } {
  const { fabrics, eligible, names } = zonePlannerState(project, scope);
  const zone = name.trim();
  const targetKeys = targets.map((target) => target.toLowerCase());
  if (!eligible.length) return { error: "Chọn phạm vi zone theo fabric đang dùng." };
  if (!validZoneName(zone) || names.has(zone.toLowerCase())) {
    return { error: "Chọn tên zone riêng, từ 1 đến 64 ký tự. Dùng chữ cái đầu tiên, chữ số, gạch dưới hoặc gạch ngang." };
  }
  if (!targetKeys.length || new Set(targetKeys).size !== targetKeys.length) {
    return { error: "Chọn ít nhất một target. Mỗi target chỉ dùng một lần trong zone." };
  }
  const patch: Record<string, string> = {};
  for (let index = 0; index < fabrics.length; index += 1) {
    const { side, zoneText } = fabrics[index];
    const byAlias = eligible[index];
    const source = byAlias.get(initiator.toLowerCase());
    const selected = targetKeys.map((key) => byAlias.get(key));
    if (source?.role !== "initiator" || selected.some((endpoint) => endpoint?.role !== "target")) {
      return { error: `Fabric ${side} · Chọn alias initiator và target còn hợp lệ trong phạm vi đã chọn.` };
    }
    patch[`sanZones${side}`] = appendPrefix(zoneText) + `${zone},${source.name},${selected.map((endpoint) => endpoint!.name).join("+")}`;
  }
  return { patch };
}

export function planSanZoneBatch(project: ProjectInput, scope: SanZoneScope, layout: SanZoneLayout,
  initiators: readonly string[], targets: readonly string[]): { error: string } | { patch: Record<string, string>; count: number } {
  if (layout !== "per-pair" && layout !== "per-initiator") return { error: "Chọn cách chia zone theo cặp hoặc theo initiator." };
  if (!initiators.length || !targets.length) return { error: "Chọn ít nhất một initiator và một target cho nhóm zone." };
  const sourceKeys = [...new Set(initiators.map((alias) => alias.toLowerCase()))].sort();
  const targetKeys = [...new Set(targets.map((alias) => alias.toLowerCase()))].sort();
  if (sourceKeys.length !== initiators.length || targetKeys.length !== targets.length) return { error: "Mỗi alias chỉ chọn một lần trong nhóm zone." };
  // Bound the expanded data using the editor's existing row and text budgets.
  const maxPairs = 8192;
  if (sourceKeys.length * targetKeys.length > maxPairs) return { error: "Wizard xử lý tối đa 8.192 cặp initiator–target trong một nhóm. Hãy chia nhóm." };
  const { fabrics, eligible, choices, names } = zonePlannerState(project, scope);
  if (!eligible.length) return { error: "Chọn phạm vi zone theo fabric đang dùng." };
  const endpoints = new Map(choices.map((item) => [item.name.toLowerCase(), item]));
  if (sourceKeys.some((key) => endpoints.get(key)?.role !== "initiator") || targetKeys.some((key) => endpoints.get(key)?.role !== "target")) {
    return { error: "Các alias đã chọn cần đúng vai trò và còn hợp lệ ở mọi fabric trong phạm vi nhóm." };
  }
  const count = layout === "per-pair" ? sourceKeys.length * targetKeys.length : sourceKeys.length;
  if (fabrics.some(({ zoneNames }) => zoneNames.size + count > 8192)) return { error: "Wizard xử lý tối đa 8.192 dòng zone trên một fabric." };
  const suffixes = new Map<string, number>();
  const allocations = sourceKeys.flatMap((initiator) => {
    const source = endpoints.get(initiator)!.name;
    const groups = layout === "per-pair" ? targetKeys.map((target) => [target]) : [targetKeys];
    return groups.map((group) => {
      const base = layout === "per-pair" ? `Z_${source}_${endpoints.get(group[0])!.name}` : `Z_${source}`;
      const name = nextSanZoneName(base, names, suffixes);
      names.add(name.toLowerCase());
      return { name, initiator, targets: group };
    });
  });
  const patch: Record<string, string> = {};
  for (const [index, { side, zoneText }] of fabrics.entries()) {
    const byAlias = eligible[index];
    const lines = allocations.map(({ name, initiator, targets }) =>
      `${name},${byAlias.get(initiator)!.name},${targets.map((target) => byAlias.get(target)!.name).join("+")}`);
    const text = appendPrefix(zoneText) + lines.join("\n");
    if (text.length > 512 * 1024) return { error: `Fabric ${side} · Thiết kế zone vượt quá 512 KiB.` };
    patch[`sanZones${side}`] = text;
  }
  return { patch, count };
}

function ipv4Number(ip: string) {
  return ip.split(".").reduce((total, octet) => total * 256 + Number(octet), 0);
}

function readFabric(input: ProjectInput, side: (typeof sides)[number], mds: boolean, eligible: ReadonlyMap<string, string>) {
  const raw = (key: string) => input.platform?.[`san${key}${side}`] ?? "";
  const value = (key: string) => raw(key).trim();
  const issues: Issue[] = [];
  const report: Report = (key, message, line, pending) => issues.push({
    path: key === "Hostname" && side === "A" ? "device.hostname" : `platform.san${key}${side}`,
    message: `Fabric ${side} · ${message}`, severity: "error",
    section: key === "Hostname" && side === "A" ? "device"
      : ["Hostname", "Mgmt", "Gateway", "Ntp"].includes(key) ? "baseline" : "interfaces",
    ...(line === undefined ? {} : { line }),
    ...(pending ? { pending } : {}),
  });
  const hostname = side === "A" ? input.device.hostname : value("Hostname");
  if (!validHostname(hostname)) report("Hostname", "Nhập hostname 1–24 ký tự ASCII.");
  else if (!mds && /^\d+$/.test(hostname)) report("Hostname", "Tên switch Fabric OS cần ít nhất một chữ cái.");
  const management = value("Mgmt");
  const address = parseCidr(management);
  if (management && !address) report("Mgmt", "Nhập địa chỉ host IPv4/CIDR hợp lệ.");
  const gateway = value("Gateway");
  if (gateway) {
    const number = ipv4Number(gateway);
    const pointToPoint = address && address.last - address.first === 1;
    if (!address || !isUnicastIpv4(gateway) || gateway === address.address ||
        (pointToPoint ? number < address.first || number > address.last : number <= address.first || number >= address.last)) {
      report("Gateway", "Gateway phải là IP host khác trong cùng subnet với IP quản trị.");
    }
  }
  const ntp = value("Ntp");
  if (ntp && !isUnicastIpv4(ntp)) report("Ntp", "Nhập IPv4 unicast của máy chủ NTP.");

  const portText = sanPortText(input.platform, side).trim();
  const vsanText = mds ? value("Vsan") : "";
  const endpointText = raw("Endpoints");
  const zoneText = raw("Zones");
  const zonesetText = value("Zoneset");
  const wantsZoning = Boolean(endpointText.trim() || zoneText.trim() || zonesetText);
  const wantsPorts = Boolean(portText || vsanText || wantsZoning);
  const vsan = mds && integerInRange(vsanText, 2, 4093) ? Number(vsanText) : undefined;
  if (mds && wantsPorts && vsan === undefined) report("Vsan", "Nhập VSAN ID mới từ 2 đến 4093.");
  const mdsZoningMode = mds ? sanMdsZoningModeValue(input.platform, side) : undefined;
  if (mdsZoningMode && mdsZoningMode !== "basic" && mdsZoningMode !== "enhanced") {
    report("MdsZoningMode", "Chọn Basic Zoning hoặc Enhanced Zoning cho VSAN.");
  }

  let ports: string[] = [];
  if (portText) {
    const selection = resolvePortSelection(portText, eligible);
    if (typeof selection === "string") report("Ports", selection);
    else ports = selection.names;
  } else if (wantsPorts) {
    report("Ports", "Chọn cổng FC nối host hoặc storage.");
  }

  const zoneset = sanZonesetName(hostname, mds, zonesetText);
  if (zonesetText && !validZoneName(zonesetText)) {
    report("Zoneset", "Tên tối đa 64 ký tự, bắt đầu bằng chữ, dùng chữ, số, gạch ngang hoặc gạch dưới.");
  }
  const { endpoints, zones } = readZoning(endpointText, zoneText, zoneset, report);
  if (wantsZoning && !endpointText.trim()) report("Endpoints", "Khai báo alias của initiator và target.");
  if (wantsZoning && !zoneText.trim()) report("Zones", "Khai báo ít nhất một zone.");

  const design: SanFabricDesign = { hostname, address, gateway, ntp, ports, vsan, endpoints, zones, zoneset,
    mdsZoningMode: mdsZoningMode === "basic" || mdsZoningMode === "enhanced" ? mdsZoningMode : undefined };
  return { side, value, issues, report, design, endpoints };
}

export function sanZoningReadback(device: DeviceCatalogEntry, vsan: string, mode?: SanMdsZoningMode) {
  if (device.os !== sanMdsOs) return ["cfgshow", "switchshow", "cfgactvshow", "defzone --show", "portcfgshow", "portcfgpersistentdisable", "license --show -port"];
  if (!integerInRange(vsan.trim(), 2, 4093)) return [];
  const id = vsan.trim();
  return [`show zone status vsan ${id}`, `show zoneset vsan ${id}`, `show zoneset active vsan ${id}`,
    ...(mode === "enhanced" ? [`show zoneset pending active vsan ${id}`, `show zone pending-diff vsan ${id}`] : []),
    `show vsan ${id} membership`, "show interface brief", "show port-license"];
}

const stages = {
  baseline: ["01-baseline", "Baseline quản trị"],
  ports: ["02-fc-ports", "Chuẩn bị cổng FC"],
  mode: ["02b-enhanced-mode", "Bật Enhanced Zoning"],
  zoning: ["03-zoning", "Khai báo zoning"],
  activate: ["04-activate", "Kích hoạt zoning"],
  commit: ["04b-zone-commit", "Commit Enhanced Zoning"],
  enable: ["05-enable-ports", "Mở cổng FC"],
  save: ["06-save", "Lưu cấu hình MDS"],
} as const satisfies Record<keyof SanCommandSet, readonly [string, string]>;

export function sanFabricFilePrefix(side: SanSide) {
  return `san-${side.toLowerCase()}-`;
}

export function sanFileName(side: SanSide, stage: keyof SanCommandSet) {
  return `${sanFabricFilePrefix(side)}${stages[stage][0]}.cli`;
}

function generateSan(input: ProjectInput, device: DeviceCatalogEntry): PlatformOutput {
  const mds = device.os === sanMdsOs;
  const multiservice = isMdsMultiservice(device);
  const plans = sanFabricSides(input.platform).map((side) =>
    readFabric(input, side, mds, portNameMap(sanFabricPorts(device, input.platform, side), false)));
  const [a, b] = plans;
  const chassisConflict = multiservice && b && conflictingMdsLicenseChassis(input.sanPortLicenseObservations,
    device, a.design.hostname, b.design.hostname);
  if (b) {
    if (a.design.hostname.toLowerCase() === b.design.hostname.toLowerCase()) {
      a.report("Hostname", "Chọn hostname khác hostname của fabric B.");
      b.report("Hostname", "Hai switch cần hostname riêng.");
    }
    if (a.design.address && a.design.address.address === b.design.address?.address) {
      a.report("Mgmt", "Chọn IP quản trị khác IP của fabric B.");
      b.report("Mgmt", "Chọn IP quản trị khác IP của fabric A.");
    }
    for (const [endpointA, endpointB] of crossFabricWwpns(a.endpoints, b.endpoints)) {
      a.report("Endpoints", "WWPN cũng có ở fabric B. Đối chiếu đúng cổng HBA hoặc storage của fabric A.", endpointA.line);
      b.report("Endpoints", "WWPN cũng có ở fabric A. Đối chiếu đúng cổng HBA hoặc storage của fabric B.", endpointB.line);
    }
  }
  const output: PlatformOutput = { issues: [], blocks: [], files: [], previewBlocks: [], preflight: sanPreflight(device), checks: [] };
  const zoningReview: SanZoningReview = {};
  const mode = input.platform?.sanMode;
  if (mode && mode !== "single" && mode !== "dual") {
    output.issues.push({ section: "device", path: "platform.sanMode", message: "Chọn một fabric hoặc hai fabric độc lập.", severity: "error" });
    return output;
  }

  output.checks.push("Triển khai một switch Fibre Channel cho mỗi fabric mới qua console. Giữ cáp FC rời khi cấu hình. Fabric A và B tách biệt, mỗi fabric nối tới cổng HBA và cổng storage riêng.");
  output.checks.push(mds
    ? "Đối chiếu model, NX-OS, NPV tắt, VSAN mới chưa sử dụng (show vsan usage) và Interop mặc định. Với Basic Zoning, kiểm tra mode mặc định bằng show system default zone."
    : "Đối chiếu model, Fabric OS, Native mode, logical switch mặc định, một switch trong fabricshow, cfgshow trống và cfgtransshow --opentrans không có transaction.");

  for (const plan of plans) {
    const { side, design, issues, value, report } = plan;
    const hostBlocked = issues.some(({ path }) => path === "device.hostname" || path === `platform.sanHostname${side}`);
    const baselineBlocked = issues.some(({ section }) => section === "baseline");
    const portsBlocked = issues.some(({ path }) => path === `platform.sanPorts${side}` || path === `platform.sanVsan${side}`);
    const zoningBlocked = issues.some(({ section }) => section === "interfaces");
    if (!hostBlocked) {
      const commands = (mds ? renderSanMds : renderSanFos)({
        ...design, ports: portsBlocked ? [] : design.ports, zones: zoningBlocked ? [] : design.zones,
      });
      const target = `Fabric ${side} · ${design.hostname}`;
      const enhanced = design.mdsZoningMode === "enhanced";
      const isolated = value("Isolated") === "yes";
      const active = isolated && value("Active") === "yes";
      const observation = input.sanPortLicenseObservations?.[side];
      const licenses = sanPortLicenseStates(observation, device, design.hostname);
      const unlicensed = design.ports.filter((name) => {
        const state = licenses?.get(name);
        return state === "unassigned" || state === "ineligible";
      });
      const expansionPorts = isMds9132t(device) ? design.ports.filter(isMds9132tExpansionPort) : [];
      const unverifiedExpansionPorts = expansionPorts.filter((name) => !observation?.verifiedMds9132t || licenses?.get(name) !== "assigned");
      const unverifiedMultiservicePorts = multiservice ? design.ports.filter((name) =>
        !observation?.verifiedMdsMultiservice || licenses?.get(name) !== "assigned") : [];
      const licenseBlocked = chassisConflict || unlicensed.length > 0 || unverifiedMultiservicePorts.length > 0;
      const portsReviewed = isolated && !unverifiedExpansionPorts.length;
      if (chassisConflict) {
        report("PortLicense", mdsLicenseChassisConflictMessage);
      } else if (unverifiedExpansionPorts.length) {
        report("PortLicense", `Đối chiếu module ${mds9132t.module}, PID chassis và firmware. Cần trạng thái acquired cho ${unverifiedExpansionPorts.join(", ")} trước khi tải CLI FC và zoning.`, undefined, true);
      } else if (licenseBlocked) {
        report("PortLicense", unlicensed.length
          ? `Kết quả đã đọc báo cổng ${unlicensed.join(", ")} chưa được cấp license hoặc không đủ điều kiện. Xử lý rồi đọc lại trước khi mở cổng FC.`
          : `Đọc show version, show inventory và show port-license của đúng fabric. Cần trạng thái acquired cho ${unverifiedMultiservicePorts.join(", ")} trước khi mở cổng FC.`, undefined, true);
      }
      const zoneTarget = `${design.zoneset}${mds ? ` · VSAN ${design.vsan}` : ""}`;
      const stage = (key: keyof SanCommandSet, instruction: string, ready = true) => {
        const cli = commands[key];
        if (!cli) return;
        const name = sanFileName(side, key);
        const title = `${target} · ${stages[key][1]}`;
        const detail = `${target}. ${instruction}`;
        if (ready) output.files!.push({ name, text: cli, title, detail });
        else output.previewBlocks!.push({ file: name, title, cli, detail });
      };
      if (!baselineBlocked) {
        stage("baseline", `Dán qua console trên switch mới đã đối chiếu model và firmware.${mds ? "" : " Đăng nhập lại nếu dấu nhắc vẫn hiện hostname cũ."}`);
      }
      const expansionCheck = expansionPorts.length
        ? ` Đối chiếu module ${mds9132t.module} trên chassis và license acquired của các cổng mở rộng qua show port-license.` : "";
      stage("ports", "Dán sau khi đối chiếu switch đang cô lập. Giữ cáp FC rời. Khối này đặt các cổng đã chọn ở trạng thái tắt." + expansionCheck, portsReviewed);
      const defzonePrompt = "Nếu được hỏi xác nhận No Access, đối chiếu đúng console, trả lời y rồi đợi dấu nhắc trở lại.";
      const modeCheck = `Sau khi tạo VSAN ${design.vsan}, xác nhận switch đang cô lập và cáp FC, ISL còn rời. Trả lời prompt trên đúng console, gõ end rồi đọc show zone status vsan ${design.vsan}. Chỉ tiếp tục khi mode enhanced, Interop default và session none.`;
      const pendingCheck = `Cùng console và phiên đã khai báo, đối chiếu ${zoneTarget} bằng show zoneset pending active vsan ${design.vsan} và show zone pending-diff vsan ${design.vsan}. Dùng show zone status vsan ${design.vsan} để đối chiếu chính sách hiện hành. Commit khi đúng zoneset, WWPN, default deny và chỉ có thay đổi dự kiến. Xử lý prompt nếu có, gõ end rồi đọc zoning active.`;
      stage("mode", modeCheck, portsReviewed);
      const zoningPrerequisite = enhanced ? " Kiểm tra mode enhanced và session none trước khi mở phiên."
        : mds ? " Kiểm tra mode basic." : ` ${defzonePrompt}`;
      stage("zoning", `Sau khi cổng đã tắt, khai báo ${zoneTarget}. Đối chiếu alias và WWPN trên đúng fabric.${zoningPrerequisite}`, portsReviewed);
      if (commands.ports && !isolated) {
        report("Isolated", "Đối chiếu switch mới và đang cô lập trước khi xuất cấu hình FC và kích hoạt zoning.", undefined, true);
      }
      if (commands.ports && !commands.zoning && !zoningBlocked) {
        report("Zones", "Khai báo alias và zone trước khi kích hoạt zoning và mở cổng FC.", undefined, true);
      }
      if (commands.activate) {
        const precondition = "Dùng đúng console của switch mới, giữ cáp FC rời và các cổng đã chọn ở trạng thái tắt. Nạp khối khai báo zoning trước. Dừng nếu zoning active khác thiết kế. ";
        const check = mds
          ? `Đối chiếu database ${zoneTarget} và mode ${enhanced ? "enhanced" : "basic"}. Dừng nếu có prompt ghi đè zoneset. ${enhanced
            ? "Gõ end và đối chiếu cấu hình đang chờ trước khối commit."
            : "Khi hoàn tất, gõ end rồi đọc trạng thái active."}`
          : `Đối chiếu cfgshow cho ${zoneTarget} và No Access đang chờ hoặc đã áp dụng trong defzone --show. Xác nhận prompt trên console khi khớp.`;
        stage("activate", precondition + check, portsReviewed);
      }
      stage("commit", pendingCheck, portsReviewed);
      if (portsReviewed && commands.activate) {
        const observed = input.sanZoningObservations?.[side];
        const targetKey = sanZoningTargetKey(device, design.hostname, String(design.vsan ?? ""), design.mdsZoningMode);
        const findings = observed?.targetKey === targetKey ? compareSanZoning(design, observed.zoning) : undefined;
        if (findings) zoningReview[side] = { findings };
        if (findings?.length) report("ZoningReadback", "Kết quả zoning active lệch thiết kế. Xem các mục chênh lệch và đọc lại sau khi xử lý.");
        else if (enhanced && !findings) report("ZoningReadback", "Dán kết quả zoning active sau commit để xác nhận mode Enhanced, session đã đóng, hard-zoning, default deny và đúng WWPN trước khi mở cổng FC.", undefined, true);
        else if (!licenseBlocked) {
          if (!active) report("Active", "Đối chiếu zoning active, default deny, cấu hình và license cổng trước khi mở cổng FC.", undefined, true);
          else stage("enable", `Chạy sau khi xác minh ${zoneTarget} đang active đúng WWPN. Chỉ nối host và storage vào các cổng đã chọn.`);
        }
      }
      if (!baselineBlocked) stage("save", "Sau khi đối chiếu các khối đã áp dụng, chạy tại dấu nhắc EXEC để lưu.");
      if (expansionPorts.length) {
        output.checks.push(`${target}. Xác nhận đã lắp module ${mds9132t.module}. Đối chiếu PID và firmware bằng show version và show inventory, rồi kiểm tra ${expansionPorts.join(", ")} có trạng thái acquired trong show port-license.`);
      }
      if (commands.ports) {
        output.checks.push(`${target}. Qua console, dán baseline và khối cổng FC. Giữ cáp FC rời và kiểm tra các cổng được chọn đã tắt.`);
        if (multiservice) output.checks.push(`${target}. Dán show version, show inventory và show port-license từ cùng console vào Đối chiếu giấy phép cổng. Wizard kiểm tra đúng switch và trạng thái acquired của từng cổng đã chọn trước khi mở FC.`);
      }
      if (commands.zoning) {
        if (enhanced) output.checks.push(`${target}. ${modeCheck}`);
        output.checks.push(`${target}. Dán khối khai báo zoning, đối chiếu cặp initiator/target.${mds ? "" : ` ${defzonePrompt}`}`);
        if (enhanced) {
          output.checks.push(`${target}. Kích hoạt ${zoneTarget} trong khối riêng rồi đối chiếu trước khi commit. ${pendingCheck}`);
          output.checks.push(`${target}. Nếu cần hủy đúng phiên pending vừa tạo, đối chiếu console, VSAN và nội dung thay đổi, rồi dùng no zone commit vsan ${design.vsan} trong chế độ cấu hình.`);
        }
        const readback = sanZoningReadback(device, String(design.vsan ?? "")).map((cmd) => `\`${cmd}\``).join(", ");
        output.checks.push(`${target}. ${enhanced ? "Sau commit, dùng" : `Kích hoạt ${zoneTarget} trong khối riêng. Dùng`} ${readback} để đối chiếu trạng thái active, default deny, WWPN và cấu hình các cổng FC đang tắt có license.`);
        output.checks.push(mds
          ? `${target}. Mở và chỉ nối host, storage vào cổng đã chọn. Kiểm tra show interface brief và show flogi database vsan ${design.vsan}. Lưu cấu hình tại EXEC.`
          : `${target}. Mở và chỉ nối host, storage vào cổng đã chọn. Kiểm tra E_Port đã tắt trong portcfgshow, F-Port Online trong switchshow và WWPN trong nsshow.`);
      }
    }
    output.issues.push(...issues);
  }
  if (b) output.checks.push("Sau khi hai fabric ổn định, đối chiếu tất cả path trên host. Thử từng đường theo kế hoạch kiểm thử đã thống nhất với đội storage.");
  if (Object.keys(zoningReview).length) output.sanZoningReview = zoningReview;
  return output;
}

export const san: PlatformAdapter = {
  devices: [...sanFosDevices, ...sanMdsDevices],
  fields: [],
  fieldsForDevice,
  generate: generateSan,
};
