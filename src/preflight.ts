import type { ValidInterface } from "./validator.ts";

export const preflightFilename = "00-preflight-readonly.txt";
export const cleanupFilename = "00-fortilink-cleanup.cli";

export function physicalPortsUsed(interfaces: ValidInterface[]): string[] {
  const targets = new Set<string>();
  for (const entry of interfaces) {
    if (entry.kind === "physical") targets.add(entry.name);
    if (entry.kind === "aggregate") {
      for (const member of entry.members) targets.add(member);
    }
    if (entry.kind === "vlan" && !interfaces.some((candidate) => candidate.kind === "aggregate" && candidate.name === entry.parent)) {
      targets.add(entry.parent);
    }
  }
  return [...targets].sort();
}

export function preflightCommands(interfaces: ValidInterface[], factory = false, fortilink = false,
  hardwareRevision = false, vm?: "private" | "public", baselineCommands: string[] = []): string {
  const commands = ["get system status"];
  if (hardwareRevision) commands.push("get hardware status");
  const targets = physicalPortsUsed(interfaces);
  if (vm === "public") {
    commands.push("get system interface physical", "show system interface port1", "show system interface port2",
      "diagnose netlink interface list port1", "diagnose netlink interface list port2", "get router info routing-table all");
  } else if (vm === "private") {
    commands.push("get system interface physical", "show system interface port1", "show system interface",
      ...["port1", ...targets].map((port) => `diagnose netlink interface list ${port}`));
    for (const entry of interfaces) {
      if (entry.kind === "vlan") commands.push(`show system interface ${entry.name}`);
    }
  } else if (targets.length || factory) {
    commands.push("show system interface", "show system virtual-switch", "show system switch-interface");
  }
  if (factory) {
    commands.push("show system dhcp server", "show firewall policy", "show firewall address", "show system session-helper");
    for (const name of ["lan", "internal"]) {
      commands.push(`diagnose sys cmdb refcnt show system.interface.name ${name}`);
    }
  }
  if (fortilink) {
    commands.push("show system interface fortilink", "show system ntp", "show system dhcp server",
      "diagnose sys cmdb refcnt show system.interface.name fortilink");
  }
  for (const port of targets) {
    commands.push(`diagnose sys cmdb refcnt show system.interface.name ${port}`);
  }
  return [...new Set([...commands, ...baselineCommands])].join("\n") + "\n";
}
