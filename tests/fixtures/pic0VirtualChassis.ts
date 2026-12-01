const serials = ["LAB000000001", "LAB000000002"];

export function pic0VcCapture(model: string, ports: readonly number[], mbps: number, primary: 0 | 1 = 0, hostname = "lab-vc") {
  const prompt = `root@${hostname}>`;
  const neighbor = (member: number, lane: number) => `${1 - member} vcp-255/0/${lane}`;
  const status = [
    `{master:${primary}}`, `${prompt} show virtual-chassis status | no-more`,
    "Preprovisioned Virtual Chassis", "Virtual Chassis ID: 79ed.0f26.e39b", "Virtual Chassis Mode: Enabled",
    "Mstr Mixed Route Neighbor List", "Member ID Status Serial No Model prio Role Mode Mode ID Interface",
    ...[0, 1].flatMap((member) => [
      `${member} (FPC ${member}) Prsnt ${serials[member]} ${model.toLowerCase()} 129 ${member === primary ? "Master*" : "Backup"} N VC ${neighbor(member, ports[0])}`,
      neighbor(member, ports[1]),
    ]),
  ];
  const links = [
    `{master:${primary}}`, `${prompt} show virtual-chassis vc-port all-members | no-more`,
    ...[primary, 1 - primary].flatMap((member) => [
      member === primary ? "localre:" : `fpc${member}:`, "-",
      "Interface Type Trunk Status Speed Neighbor", "or ID (mbps) ID Interface", "PIC / Port",
      ...ports.map((port) => `0/${port} Configured 6 Up ${mbps} ${neighbor(member, port)}`),
    ]),
    `{master:${primary}}`, prompt,
  ];
  return [...status, ...links].join("\n") + "\n";
}
