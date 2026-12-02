import type { DeviceCatalogEntry, InterfaceFields, Issue, ProjectInput } from "./model.ts";

// Full-string matches use a strict end assertion. JavaScript's $ can also match
// before a final line break, which must never reach a CLI value.
const hostnamePattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,22}[A-Za-z0-9])?(?![\s\S])/;
const namePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,14}(?![\s\S])/;
const aliasPattern = /^[A-Za-z0-9 ._-]{1,25}(?![\s\S])/;

export function validHostname(value: string): boolean {
  return hostnamePattern.test(value);
}

export function integerInRange(value: string, min: number, max: number): boolean {
  return /^(?:0|[1-9][0-9]*)(?![\s\S])/.test(value) && Number(value) >= min && Number(value) <= max;
}

export interface ParsedAddress {
  address: string;
  mask: string;
  first: number;
  last: number;
}

export function isUnicastIpv4(value: string): boolean {
  const octets = value.split(".");
  const first = Number(octets[0]);
  return octets.length === 4 && octets.every((octet) => integerInRange(octet, 0, 255)) &&
    first > 0 && first !== 127 && first < 224;
}

export function isFqdn(value: string, maxLength: number): boolean {
  if (value.length > maxLength) return false;
  const labels = value.split(".");
  return labels.length > 1 && /[A-Za-z]/.test(labels.at(-1)!) && labels.every(
    (label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?![\s\S])/.test(label),
  );
}

export function parseCidr(value: string): ParsedAddress | undefined {
  const match = /^([0-9]{1,3}(?:\.[0-9]{1,3}){3})\/([0-9]{1,2})(?![\s\S])/.exec(value);
  if (!match || !integerInRange(match[2], 1, 32)) return;
  if (!isUnicastIpv4(match[1])) return;
  const octets = match[1].split(".");

  const prefix = Number(match[2]);
  const addressNumber = octets.reduce((sum, octet) => sum * 256 + Number(octet), 0);
  const size = 2 ** (32 - prefix);
  const first = Math.floor(addressNumber / size) * size;
  const last = first + size - 1;
  if (prefix < 31 && (addressNumber === first || addressNumber === last)) return;

  const mask = 2 ** 32 - size;
  return {
    address: match[1],
    mask: [24, 16, 8, 0].map((shift) => (mask >>> shift) & 255).join("."),
    first, last,
  };
}

export function isOnLinkNextHop(local: ParsedAddress, nextHop: string) {
  const remote = parseCidr(nextHop + '/32');
  if (!remote || remote.address === local.address || remote.first < local.first || remote.first > local.last) return false;
  return local.last - local.first <= 1 || (remote.first !== local.first && remote.first !== local.last);
}

export interface InterfaceAddressing {
  name: string;
  alias: string;
  address?: ParsedAddress;
}

export type ValidInterface =
  | (InterfaceAddressing & { kind: "physical" })
  | (InterfaceAddressing & { kind: "aggregate"; members: string[]; mode: "active" | "passive" })
  | (InterfaceAddressing & { kind: "vlan"; parent: string; vlanId: number });

export function validateInterfaces(input: ProjectInput, device: DeviceCatalogEntry) {
  const cloud = device.cloudProvider;
  const oci = cloud === "OCI";
  const aggregates = cloud ? [] : input.aggregates;
  const vlans = cloud ? [] : input.vlans;
  const issues: Issue[] = [];
  const interfaces: ValidInterface[] = [];
  const skippedPorts: string[] = [];
  const ports = new Map(device.ports.map((port) => [port.name, port]));
  const reserved = new Set([...ports.keys(), ...device.reservedNames].map((name) => name.toLowerCase()));
  const names = new Map<string, string>();
  const members = new Map<string, string>();
  const aggregateNames = new Set(aggregates.map((aggregate) => aggregate.name));
  const usedPorts = new Set<string>();
  const vlanTags = new Set<string>();
  const report = (path: string, message: string, severity: Issue["severity"] = "error") => {
    issues.push({ path, message, severity, section: "interfaces" });
  };
  if (cloud) {
    if (input.aggregates.length) report("aggregates", `LACP trên ${cloud} cần quy trình riêng ngoài cấu hình port2.`);
    if (input.vlans.length) report("vlans", `Profile ${cloud} dùng mạng do cloud cấp. Cấu hình VLAN trong VM cần quy trình riêng.`);
    if (input.factory) report("factory", `Profile ${cloud} giữ cấu hình bootstrap do cloud triển khai.`);
    if (input.fortilink) report("fortilink", `FortiLink không thuộc profile ${cloud}.`);
  }

  function claimName(name: string, path: string, physical = false) {
    const key = name.toLowerCase();
    if (!physical && (!namePattern.test(name) || reserved.has(key) || (device.hypervisor && /^port\d+$/.test(key)))) {
      report(path, "Dùng tên 1–15 ký tự ASCII gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang. Tránh tên dành riêng.");
    }
    const existing = names.get(key);
    if (existing) {
      report(path, "Tên interface bị trùng.");
      if (!issues.some((issue) => issue.path === existing && issue.message === "Tên interface bị trùng.")) {
        report(existing, "Tên interface bị trùng.");
      }
    } else {
      names.set(key, path);
    }
  }

  function addressing(name: string, fields: InterfaceFields, path: string): InterfaceAddressing {
    if (fields.alias !== "" && (!aliasPattern.test(fields.alias) || fields.alias.trim() === "")) {
      report(`${path}.alias`, "Alias tối đa 25 ký tự ASCII. Chỉ dùng chữ, số, khoảng trắng, dấu chấm, gạch dưới và gạch ngang.");
    }
    const address = fields.cidr === "" ? undefined : parseCidr(fields.cidr);
    if (fields.cidr !== "" && !address) {
      report(`${path}.cidr`, "Nhập địa chỉ host IPv4/CIDR hợp lệ với prefix 1–32, hoặc để trống.");
    }
    return { name, alias: fields.alias, address };
  }

  for (const [index, aggregate] of aggregates.entries()) {
    const path = `aggregates.${index}`;
    claimName(aggregate.name, `${path}.name`);
    if (!["", "active", "passive"].includes(aggregate.mode)) {
      report(`${path}.mode`, "Chọn active hoặc passive cho LACP.");
    }
    if (aggregate.members.length < 2 || aggregate.members.length > 8) {
      report(`${path}.members`, "Chọn từ 2 đến 8 cổng vật lý cho LACP.");
    }
    for (const name of aggregate.members) {
      const port = ports.get(name);
      if (!port?.lacp) {
        report(`${path}.members`, "Có cổng không tồn tại hoặc không đủ điều kiện làm LACP member.");
        continue;
      }
      usedPorts.add(name);
      const memberPath = `${path}.members`;
      const owner = members.get(name);
      if (owner) {
        report(memberPath, `Cổng ${name} bị chọn lặp hoặc đã thuộc aggregate khác.`);
        if (owner !== memberPath) report(owner, `Cổng ${name} đã được dùng lại ở aggregate khác.`);
      } else {
        members.set(name, memberPath);
      }
    }
    const offloadGroups = device.fortios?.lacpOffloadGroups;
    if (offloadGroups && offloadGroups.every((group) => aggregate.members.some((name) => group.includes(name)))) {
      report(`${path}.members`, "LACP qua hai NP6Lite chỉ chuyển tiếp trên một nhóm cổng tại một thời điểm. Dùng cổng cùng NP6Lite nếu cần cộng băng thông.", "warning");
    }
    interfaces.push({
      kind: "aggregate", ...addressing(aggregate.name, aggregate, path),
      mode: aggregate.mode === "passive" ? "passive" : "active",
      members: [...aggregate.members].sort(),
    });
  }

  for (const [index, physical] of input.physical.entries()) {
    const path = `physical.${index}`;
    if (cloud && (!physical || typeof physical.port !== "string" || typeof physical.alias !== "string" || typeof physical.cidr !== "string")) {
      report(path, `Dữ liệu cổng ảo ${cloud} không hợp lệ.`);
      continue;
    }
    claimName(physical.port, `${path}.port`, true);
    if (!ports.get(physical.port)?.physical) {
      report(`${path}.port`, cloud ? `Profile ${cloud} chỉ cho phép cấu hình port2.` :
        "Chọn cổng vật lý có hỗ trợ cấu hình riêng trong catalog.");
      if (cloud) continue;
    }
    if (cloud && !oci && physical.cidr !== "") {
      report(`${path}.cidr`, `Để trống IPv4/CIDR. Giữ địa chỉ và mode hiện có theo thiết kế ${cloud}.`);
      continue;
    }
    if (physical.alias === "" && physical.cidr === "") {
      if (ports.get(physical.port)?.physical) skippedPorts.push(physical.port);
      continue;
    }
    if (members.has(physical.port)) {
      report(`${path}.port`, "LACP member không được cấu hình alias hoặc địa chỉ IP riêng trong wizard.");
    }
    usedPorts.add(physical.port);
    const entry = addressing(physical.port, physical, path);
    if (oci && entry.address) {
      const { address, first, last } = entry.address;
      const addressNumber = address.split(".").reduce((sum, octet) => sum * 256 + Number(octet), 0);
      const prefix = Number(physical.cidr.split("/")[1]);
      if (prefix < 16 || prefix > 30 || addressNumber <= first + 1 || addressNumber >= last || address.startsWith("169.254.")) {
        report(`${path}.cidr`, "Nhập private IPv4 của vNIC OCI theo prefix subnet /16–/30. Bỏ qua địa chỉ mạng, gateway, broadcast và dải 169.254.0.0/16.");
      }
    }
    interfaces.push({ kind: "physical", ...entry });
  }

  for (const [index, vlan] of vlans.entries()) {
    const path = `vlans.${index}`;
    claimName(vlan.name, `${path}.name`);
    const port = ports.get(vlan.parent);
    if (!port?.vlan && (port || !aggregateNames.has(vlan.parent))) {
      report(`${path}.parent`, "Chọn parent là cổng vật lý hỗ trợ VLAN hoặc aggregate đã khai báo.");
    }
    if (members.has(vlan.parent)) {
      report(`${path}.parent`, "Dùng tên aggregate làm parent thay cho cổng LACP member.");
    }
    if (port?.vlan) usedPorts.add(port.name);
    if (!integerInRange(vlan.vlanId, 1, 4094)) {
      report(`${path}.vlanId`, "VLAN ID phải là số nguyên từ 1 đến 4094.");
    } else {
      const key = `${vlan.parent.toLowerCase()}:${vlan.vlanId}`;
      if (vlanTags.has(key)) report(`${path}.vlanId`, "VLAN ID đã dùng trên cùng parent.");
      vlanTags.add(key);
    }
    interfaces.push({
      kind: "vlan", ...addressing(vlan.name, vlan, path),
      parent: vlan.parent, vlanId: Number(vlan.vlanId),
    });
  }

  for (const name of [...usedPorts].sort()) {
    const note = ports.get(name)?.note;
    if (note && !device.fortios?.lanCandidates.includes(name) && !device.fortios?.fortilinkCandidates.includes(name)) {
      report("interfaces", `${name}: ${note}`, "warning");
    }
  }

  if (!issues.some((issue) => issue.severity === "error")) {
    const maxOverlapWarnings = 25;
    let overlapWarnings = 0;
    scanSubnets: for (const [index, { name, address }] of interfaces.entries()) {
      if (!address) continue;
      for (let previous = 0; previous < index; previous++) {
        const other = interfaces[previous];
        if (other.address && address.first <= other.address.last && other.address.first <= address.last) {
          if (overlapWarnings === maxOverlapWarnings) {
            report("interfaces", `Còn subnet chồng lấn ngoài ${maxOverlapWarnings} cặp đã liệt kê. Đối chiếu toàn bộ kế hoạch IP trước khi áp dụng.`, "warning");
            break scanSubnets;
          }
          report("interfaces", `Subnet của ${other.name} và ${name} chồng lấn. FortiOS có thể từ chối theo mặc định. Kiểm tra lại kế hoạch IP trước khi áp dụng.`, "warning");
          overlapWarnings++;
        }
      }
    }
  }

  return {
    issues,
    skippedPorts: [...new Set(skippedPorts)].sort(),
    interfaces: issues.some((issue) => issue.severity === "error") ? [] : interfaces,
  };
}
