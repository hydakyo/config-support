import type { DeviceCatalogEntry } from "./model.ts";

export const catalyst1000SimVersion = "15.2(7)E14";

export function catalyst1000SimProfile(device?: DeviceCatalogEntry) {
  if (device?.vendor !== "cisco" || device.os !== "IOS" || device.build !== "" || device.version !== catalyst1000SimVersion) return;
  const layout = /^C1000-(24|48)(?:T|P|FP)-4([GX])-L(?![\s\S])/.exec(device.model);
  if (!layout) return;
  const tenGig = layout[2] === "X";
  const prefix = tenGig ? "Te" : "Gi";
  const first = tenGig ? 1 : Number(layout[1]) + 1;
  const uplinks = Array.from({ length: 4 }, (_, index) => `${prefix}1/0/${first + index}`);
  if (!uplinks.every((name) => device.ports.some((port) => port.name === name && port.physical && port.role === "Uplink"))) return;
  return {
    uplinks,
    cliType: tenGig ? "TenGigabitEthernet" : "GigabitEthernet",
    speed: tenGig ? "10G" : "1G",
    media: tenGig ? "SFP+" : "SFP",
    optic: tenGig ? "SFP-10G-SR-S" : "GLC-SX-MMD",
    opticUrl: tenGig ? "https://tmgmatrix.cisco.com/?npf=841&tpid=74" : "https://tmgmatrix.cisco.com/?npf=841&tpid=201",
  };
}

export function catalyst1000SimDevice(device: DeviceCatalogEntry): DeviceCatalogEntry | undefined {
  const profile = catalyst1000SimProfile(device);
  if (!profile) return;
  const ports = [1, 2].flatMap((member) => device.ports.filter((port) => port.physical &&
    port.vlan && port.name !== profile.uplinks[0]).map((port) => ({
    ...port,
    name: port.name.replace("1/", `${member}/`), label: `${member} · ${port.label}`, frontPanelNumber: undefined,
    role: `Member ${member} · ${port.role}`,
    verification: "Đối chiếu số member và tên cổng sau khi ghép Single IP Management.",
  })));
  return { ...device, product: `Single IP Management · 2 × ${device.model}`, ports };
}
