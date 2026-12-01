import { cx6300fModels, cx6300mModels } from "./aruba6300Catalog.ts";
import type { DeviceCatalogEntry, Port } from "./model.ts";
import { portNameMap, resolvePortSelection } from "./portRange.ts";
import { integerInRange } from "./validator.ts";

export const vsfVersion = "10.16.1060";
const cx6200 = { family: "6200F", imagePrefix: "ML", speed: "10G", cable: "J9281D hoặc J9283D · SFP+ DAC 10G",
  optics: "GUID-DDC75F60-4DFE-45DA-9C9A-ACBCFF075F88" } as const;
const cx6200m = { ...cx6200, family: "6200M" } as const;
const cx6100 = { ...cx6200, family: "6100", imagePrefix: "PL" } as const;
const cx6300 = { family: "6300F", imagePrefix: "FL", speed: "50G", cable: "R0M46A hoặc R0M47A · SFP56 DAC 50G",
  optics: "GUID-E049C532-4F45-4051-A3A3-9654FF00B184" } as const;
const profiles = {
  JL675A: { ...cx6100, lower: 49 },
  JL676A: { ...cx6100, lower: 49 },
  JL677A: { ...cx6100, lower: 25 },
  JL678A: { ...cx6100, lower: 25 },
  JL679A: { family: "6100", imagePrefix: "PL", speed: "1G", cable: "RJ45 1G · Cat5e trở lên", optics: undefined, lower: 13 },
  R9Y04A: { ...cx6100, lower: 49 },
  JL724A: { ...cx6200, lower: 25 },
  JL725A: { ...cx6200, lower: 25 },
  JL725B: { ...cx6200, lower: 25 },
  JL726A: { ...cx6200, lower: 49 },
  JL727A: { ...cx6200, lower: 49 },
  JL727B: { ...cx6200, lower: 49 },
  JL728A: { ...cx6200, lower: 49 },
  JL728B: { ...cx6200, lower: 49 },
  R8Q68A: { ...cx6200m, lower: 25 },
  R8Q70A: { ...cx6200m, lower: 49 },
} as const;

export const vsfTargetMessage = `Chọn hai switch cùng SKU CX 6100, 6200F/M hoặc 6300F/M trong danh mục VSF, cùng chạy AOS-CX ${vsfVersion}.`;

export interface VsfMadSelection {
  madVlan?: string;
  madPort1?: string;
  madPort2?: string;
}

export function vsfCablePairs(lower: number) {
  return [[`1/1/${lower + 1}`, `2/1/${lower}`], [`1/1/${lower}`, `2/1/${lower + 1}`]] as const;
}

export function vsfSkuProfile(model: string, version: string) {
  if (version !== vsfVersion) return;
  const cx6300f = cx6300fModels.find((entry) => entry.model === model);
  if (cx6300f) return { ...cx6300, lower: cx6300f.downlinks + 1 };
  const cx6300m = cx6300mModels.find((entry) => entry.model === model);
  if (cx6300m) return { ...cx6300, family: "6300M" as const, lower: cx6300m.downlinks + 1 };
  if (Object.hasOwn(profiles, model)) return profiles[model as keyof typeof profiles];
}

export function vsfProfile(device?: DeviceCatalogEntry) {
  if (device?.vendor !== "aruba" || device.os !== "AOS-CX" || device.build !== "") return;
  return vsfSkuProfile(device.model, device.version);
}

export function supportsVsf(device?: DeviceCatalogEntry): boolean {
  return Boolean(vsfProfile(device));
}

export function vsfMadCandidates(device: DeviceCatalogEntry, member: 1 | 2): Port[] {
  const profile = vsfProfile(device);
  if (profile?.family !== "6100") return [];
  return device.ports.filter(({ name, media, physical, vlan, cliNameVerified }) =>
    /^1\/1\/[1-9]\d*$/.test(name) && Number(name.split("/")[2]) < profile.lower &&
    media === "1 GbE RJ45" && physical && vlan && cliNameVerified !== false
  ).map((port) => ({ ...port, name: `${member}${port.name.slice(1)}` }));
}

export function vsfMadVlan(device: DeviceCatalogEntry, selection?: VsfMadSelection) {
  const vlan = selection?.madVlan;
  if (vsfProfile(device)?.family === "6100" && vlan && integerInRange(vlan, 2, 4094)) return vlan;
}

export function vsfMadDesign(device: DeviceCatalogEntry, selection: VsfMadSelection) {
  const vlan = vsfMadVlan(device, selection);
  const { madPort1, madPort2 } = selection;
  if (vlan && madPort1 && madPort2 &&
    vsfMadCandidates(device, 1).some(({ name }) => name === madPort1) &&
    vsfMadCandidates(device, 2).some(({ name }) => name === madPort2)) {
    return { vlan, ports: [madPort1, madPort2] as const };
  }
}

export function vsfDevice<T extends DeviceCatalogEntry>(device: T, selection?: VsfMadSelection): T | undefined {
  const profile = vsfProfile(device);
  if (!profile) return;
  const { lower } = profile;
  const frontPanel = device.ports.filter(({ name, physical, vlan, lacp }) =>
    /^1\/1\/[1-9]\d*$/.test(name) && physical && vlan && lacp);
  if (frontPanel.length !== lower + 3 || frontPanel.some(({ name, cliNameVerified }, index) =>
    name !== `1/1/${index + 1}` || cliNameVerified === false)) return;
  const ports = ([1, 2] as const).flatMap((member) => {
    const madPort = member === 1 ? selection?.madPort1 : selection?.madPort2;
    const validMadPort = vsfMadCandidates(device, member).find(({ name }) => name === madPort)?.name;
    return frontPanel.map((port, index): Port => {
      const number = index + 1;
      const name = `${member}/1/${number}`;
      const vsf = number === lower || number === lower + 1;
      const mad = name === validMadPort;
      const reserved = vsf || mad;
      const link = profile.family === "6100" || (member === 1 ? number === lower + 1 : number === lower) ? 1 : 2;
      return {
        ...port, name, label: `${member}:${number}`, frontPanelNumber: undefined,
        role: mad ? `MAD VLAN · member ${member}` : vsf ? `VSF link ${link} · member ${member}` : `${port.role} · member ${member}`,
        physical: !reserved, vlan: !reserved, lacp: !reserved,
        verification: "Tên cổng đối chiếu theo member sau khi ghép VSF.",
        note: reserved ? "Cổng dành riêng cho stack. Không dùng cho access, trunk hoặc LACP dữ liệu." : undefined,
      };
    });
  });
  return { ...device, product: `VSF · 2 × Aruba CX ${profile.family} (${device.model})`, ports };
}

export function vsfPortsResolver(inventory: DeviceCatalogEntry) {
  const names = portNameMap(inventory.ports);
  const reserved = new Map(inventory.ports.filter(({ vlan }) => !vlan).map(({ name, role }) =>
    [name, role.startsWith("MAD VLAN") ? "MAD VLAN" : "VSF"]));
  return (input: string): ReturnType<typeof resolvePortSelection> => {
    if (input.length > 4096) return "Danh sách cổng vượt quá 4.096 ký tự.";
    const parts = input.split("+").map((part) => part.trim());
    if (parts.some((part) => /^\d/.test(part) && !/^[12](?::[1-9]\d*|\/1\/[1-9]\d*)(?: *- *([1-9]\d*|[12]\/1\/[1-9]\d*))?$/.test(part))) {
      return "Chỉ rõ member 1 hoặc 2. Ví dụ 2:1-12, 2/1/1-12 hoặc 1:23+2:23.";
    }
    const canonical = parts.map((part) => part.replace(/^([12]):/, "$1/1/")).join("+");
    const resolved = resolvePortSelection(canonical, names, inventory.os);
    if (typeof resolved === "string") {
      const rejected = /^Cổng ([12]\/1\/\d+) chưa hỗ trợ/.exec(resolved)?.[1];
      return rejected && reserved.has(rejected) ? `Cổng ${rejected} dành cho ${reserved.get(rejected)}.` : resolved;
    }
    if (resolved.ranges.some((range) => range.some((port) => port[0] !== range[0][0]))) {
      return "Mỗi dải phải nằm trên một member. Dùng dấu + để ghép các dải của hai member.";
    }
    return resolved;
  };
}
