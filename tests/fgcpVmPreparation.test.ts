import assert from "node:assert/strict";
import { test } from "node:test";
import { fgcpVmPrepCommands, readFgcpVmPreparation, type FgcpVmHeartbeatPort } from "../src/fgcpVmPreparation.ts";

const device = { model: "FG-VM64-KVM", version: "7.6.8", build: "3744" };
const serial = "FGVM020000000001";
const mac = "00:0c:29:fc:18:54";
const expected = { address: "192.0.2.1", mask: "255.255.255.252" };

function fixture(port: FgcpVmHeartbeatPort = "port4", model = device.model) {
  const hostname = `FortiGate-${model.slice(3)}`;
  const prompt = `${hostname} #`;
  const [status, vnic, config, refcnt] = fgcpVmPrepCommands(port);
  return [
    `${prompt} ${status}`, `Version: ${hostname} v7.6.8,build3744,260101 (GA.M)`, `Serial-Number: ${serial}`,
    "License Status: Valid", "VM Resources: 1 CPU/2 allowed, 2010 MB RAM", `Hostname: ${hostname}`,
    "Operation Mode: NAT", "Current virtual domain: root", "Virtual domains status: 1 in NAT mode, 0 in TP mode",
    "Virtual domain configuration: disable", "Current HA mode: standalone", prompt,
    `${prompt} ${vnic}`, `if=${port} family=00 type=1 index=3 mtu=1500 link=0 master=0`,
    "ref=14 state=start present no_carrier fw_flags=0 flags=up broadcast multicast",
    `Qdisc=mq hw_addr=${mac.toUpperCase()} broadcast_addr=ff:ff:ff:ff:ff:ff`,
    `${prompt} ${config}`, "config system interface", `    edit "${port}"`,
    '        set vdom "root"', "        set vrf 0", "        set mode static", "        set type physical",
    "        set ip 0.0.0.0 0.0.0.0", "        unset allowaccess", "        set status up",
    "        set secondary-IP disable", "        set dhcp-relay-service disable", "        set ip-managed-by-fortiipam inherit-global",
    '        set description "Spare vNIC\nLAB-OTHER # unrelated text in description"',
    "        config ipv6", "            set ip6-mode static", "            set ip6-address ::/0", "            unset ip6-allowaccess",
    "            set ip6-send-adv disable", "            set autoconf disable", "            config ip6-extra-addr", "            end",
    "        end", "    next", "end", `${prompt} ${refcnt}`, "The total reference number is 0", prompt,
  ].join("\n");
}

test("reads the licensed VM identity and mapped vNIC even before carrier comes up", () => {
  assert.deepEqual(fgcpVmPrepCommands("port4"), [
    "get system status", "diagnose netlink interface list port4", "show full-configuration system interface port4",
    "diagnose sys cmdb refcnt show system.interface.name port4",
  ]);
  assert.deepEqual(readFgcpVmPreparation(`\uFEFF\n${fixture().replaceAll("\n", "\r\n")}`, { device, port: "port4" }), {
    observation: { ...device, port: "port4", hostname: "FortiGate-VM64-KVM", serial, mac,
      resources: { vcpu: 1, vcpuLimit: 2, ramMb: 2010 } },
  });
  const esxi = { ...device, model: "FG-VM64" };
  assert.ok(readFgcpVmPreparation(fixture("port3", esxi.model), { device: esxi, port: "port3" }).observation);
});

test("preflight permits unaddressed IPv4 or the exact IPv4 and subnet mask already assigned to the node", () => {
  const issued = (ip: string) => fixture().replace("set ip 0.0.0.0 0.0.0.0", `set ip ${ip}`);
  for (const ip of ["192.0.2.1 255.255.255.252", "192.0.2.1/30"]) {
    const text = issued(ip);
    assert.deepEqual(readFgcpVmPreparation(text, { device, port: "port4", expected }).observation?.address, expected);
    assert.match(readFgcpVmPreparation(text, { device, port: "port4" }).error ?? "", /đúng IP heartbeat/);
  }
  for (const ip of ["192.0.2.2 255.255.255.252", "192.0.2.1 255.255.255.0", "192.0.2.1 255.255.253.0", "192.0.2.0/30", "0.0.0.0 255.255.255.252"]) {
    assert.match(readFgcpVmPreparation(issued(ip), { device, port: "port4", expected }).error ?? "", /đúng IP heartbeat/, ip);
  }
});

test("rejects a second console, missing boundaries, CLI errors, filtered commands and duplicate identity lines", () => {
  const source = fixture();
  for (const altered of [
    source.replace("FortiGate-VM64-KVM # diagnose netlink", "Other-VM # diagnose netlink"),
    source.replace("FortiGate-VM64-KVM # show full", "FortiGate-VM64-KVM (Primary) # show full"),
    source.replace("FortiGate-VM64-KVM # get system", "FortiGate-VM64-KVM $ get system"),
    source.replace("show full-configuration system interface port4", "show full-configuration system interface port4 | grep vrf"),
    source.replace("The total reference number is 0", "Command fail. Return code -1"),
    source.replace("Virtual domains status:", "--More--\nVirtual domains status:"),
    source.replace("License Status: Valid", "License Status: Valid\nLicense Status: Valid"),
    source.replace("Current HA mode: standalone", "Current HA mode: standalone\nCurrent HA mode: standalone"),
    source.replace(`Serial-Number: ${serial}`, `Serial-Number: ${serial}\nSerial-Number: ${serial}`),
    source.slice(0, source.lastIndexOf("\n")), `${source}\nstray output`, `${source}\nOther-VM #`,
  ]) assert.equal(readFgcpVmPreparation(altered, { device, port: "port4" }).observation, undefined, altered);
});

test("refuses mismatched VM images, non-GA or clustered state, invalid licenses and out-of-license VM resources", () => {
  const source = fixture();
  for (const [key, bad] of [
    ["build3744", "build3704"], ["(GA.M)", "(Beta)"], ["Current HA mode: standalone", "Current HA mode: a-p, primary"],
    ["Operation Mode: NAT", "Operation Mode: Transparent"], ["Virtual domain configuration: disable", "Virtual domain configuration: enable"],
    [serial, "FGVMEV0000000001"], [serial, "FGVM00UNLICENSED"], [serial, "FG201GTK00000001"],
    ["License Status: Valid", "License Status: Duplicate copy"], ["CPU/2 allowed", "CPU/0 allowed"],
    ["2010 MB RAM", "2010 MB RAM/1024 MB allowed"],
  ]) assert.equal(readFgcpVmPreparation(source.replace(key, bad), { device, port: "port4" }).observation, undefined, key);
  assert.equal(readFgcpVmPreparation(source, { device: { ...device, model: "FG-VM64" }, port: "port4" }).observation, undefined);
});

test("requires a single MAC in a physical unbound netlink record for the selected port", () => {
  const source = fixture();
  for (const [key, bad] of [
    ["if=port4", "if=port2"], ["link=0", "link=1"], ["master=0", "master=5"], ["type=1", "type=772"],
    ["family=00", "family=00 family=02"], [mac.toUpperCase(), "01:00:5e:00:00:01"],
    [mac.toUpperCase(), "FF:FF:FF:FF:FF:FF"], [mac.toUpperCase(), "00:00:00:00:00:00"],
    [mac.toUpperCase(), `${mac} hw_addr=${mac}`],
  ]) assert.match(readFgcpVmPreparation(source.replace(key, bad), { device, port: "port4" }).error ?? "", /đúng vNIC/, key);
});

test("requires a clean root/VRF0 interface with IPv4 static and no admin access, other addressing or object references", () => {
  const source = fixture();
  for (const [key, bad] of [
    ['edit "port4"', 'edit "port3"'], ['set vdom "root"', 'set vdom "work"'], ["set vrf 0", "set vrf 1"],
    ["set mode static", "set mode dhcp"], ["set type physical", "set type vlan"], ["set status up", "set status down"],
    ["unset allowaccess", "set allowaccess ping https"], ["unset ip6-allowaccess", "set ip6-allowaccess ssh"],
    ["unset allowaccess", ""], ["unset ip6-allowaccess", ""],
    ["ip6-address ::/0", "ip6-address 2001:db8::1/64"], ["set autoconf disable", "set autoconf enable"],
    ["set secondary-IP disable", "set secondary-IP enable"], ["set dhcp-relay-service disable", "set dhcp-relay-service enable"],
    ["set ip-managed-by-fortiipam inherit-global", "set ip-managed-by-fortiipam enable"],
    ["config ip6-extra-addr", "config ip6-extra-addr\nedit 2001:db8::2/64\nnext"],
    ["set vrf 0", "set vrf 0\nset vrf 0"], ["set vrf 0", "set vrf 0\nset virtual-mac 00:00:5e:00:00:01"],
  ]) assert.match(readFgcpVmPreparation(source.replace(key, bad), { device, port: "port4" }).error ?? "", /cấu hình port4/, key);
  const reference = "entry used by table router.static:seq-num '8' (From VDOM: 'root')";
  for (const bad of ["The total reference number is 1", `${reference}\nThe total reference number is 1`, `${reference}\nThe total reference number is 0`]) {
    assert.match(readFgcpVmPreparation(source.replace("The total reference number is 0", bad), { device, port: "port4" }).error ?? "", /refcnt bằng 0/);
  }
  assert.equal(readFgcpVmPreparation(source.replace("The total reference number is 0\n", ""), { device, port: "port4" }).observation, undefined);
});
