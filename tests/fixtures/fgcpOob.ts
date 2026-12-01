export function fgcpOobCapture(serial: string, model = "100F", secondHeartbeat?: string): string {
  const host = `FortiGate-${model}`;
  const echo = (command: string) => `${host} # ${command}`;
  return [
    echo("get system status"), `Version: ${host} v7.6.8,build3744,261022 (GA.M)`, `Serial-Number: ${serial}`,
    `Hostname: ${host}`, "Operation Mode: NAT", "Current virtual domain: root", "Virtual domain configuration: disable",
    "Virtual domains status: 1 in NAT mode, 0 in TP mode", "Current HA mode: standalone",
    echo("show system virtual-switch"), "config system virtual-switch", "end",
    echo("show system switch-interface"), "config system switch-interface", "end",
    echo("show system interface"), "config system interface",
    'edit "mgmt"', 'set vdom "root"', "set type physical", "set ip 192.168.1.99 255.255.255.0", "next",
    ...(secondHeartbeat ? [`edit "${secondHeartbeat}"`, 'set vdom "root"', "set type physical", "next"] : []), "end",
    echo("show system dhcp server"), "config system dhcp server", "end",
    ...(secondHeartbeat ? [echo(`diagnose sys cmdb refcnt show system.interface.name ${secondHeartbeat}`), "The total reference number is 0"] : []),
    echo("diagnose sys cmdb refcnt show system.interface.name mgmt"), "The total reference number is 0", echo("").trimEnd(),
  ].join("\n");
}
