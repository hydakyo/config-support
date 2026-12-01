import { fortiSyslogFilename, type prepareBaseline } from "./baseline.ts";
import type { FactoryPlan } from "./factory.ts";
import type { Block } from "./model.ts";
import type { ValidInterface } from "./validator.ts";

type BaselineValues = NonNullable<ReturnType<typeof prepareBaseline>["values"]>;

function config(path: string, lines: string[]) {
  return [`config ${path}`, ...lines.map((line) => `    ${line}`), "end", ""].join("\n");
}

// Only call these functions with values accepted by the validator for this build.
export const fortios = {
  factoryCleanup(plan: FactoryPlan): string {
    const blocks: string[] = [];
    if (plan.policies.length) blocks.push(config("firewall policy", plan.policies.map((id) => `delete ${id}`)));
    if (plan.dhcp.length) blocks.push(config("system dhcp server", plan.dhcp.map((id) => `delete ${id}`)));
    if (plan.addresses.length) blocks.push(config("firewall address", plan.addresses.map((name) => `delete "${name}"`)));
    for (const { name, remove, deleteSwitch, type } of plan.lan) {
      const table = type === "software" ? "system switch-interface" : "system virtual-switch";
      const removeMembers = type === "software"
        ? remove.map((port) => `    unselect member "${port}"`)
        : ["    config port", ...remove.map((port) => `        delete "${port}"`), "    end"];
      blocks.push(config(table, deleteSwitch ? [`delete "${name}"`] : [`edit "${name}"`, ...removeMembers, "next"]));
    }
    if (plan.clearZtp.length) {
      blocks.push(config("system interface", plan.clearZtp.flatMap((port) => [
        `edit "${port}"`, "    set mode static", "    unset ip", "next",
      ])));
    }
    if (plan.helpers.length) blocks.push(config("system session-helper", plan.helpers.map((id) => `delete ${id}`)));
    return blocks.join("\n");
  },

  releaseFortiLink(remove: string[]) {
    return config("system interface", [
      'edit "fortilink"', ...remove.map((port) => `    unselect member "${port}"`), "next",
    ]);
  },

  deleteFortiLink(disableNtp: boolean) {
    return [
      ...(disableNtp ? [config("system ntp", ["unset interface", "set server-mode disable"])] : []),
      config("system interface", ['edit "fortilink"', "    set fortilink disable", "    unset member", "next", 'delete "fortilink"']),
    ].join("\n");
  },

  baseline(values: BaselineValues, logStorage: "disk" | "memory", { includeHostname = true } = {}): Block[] {
    const lines = includeHostname ? [`set hostname "${values.hostname}"`] : [];
    lines.push(`set admintimeout ${values.idleMinutes}`);
    if (values.timezone) lines.push(`set timezone ${values.timezone}`);
    if (values.enforceModernTls) lines.push("set admin-https-ssl-versions tlsv1-2 tlsv1-3");
    lines.push(
      "set admin-ssh-v1 disable",
      `set admin-lockout-threshold ${values.lockoutAttempts}`,
      `set admin-lockout-duration ${values.lockoutSeconds}`,
      "set cli-audit-log enable",
    );
    const blocks: Block[] = [
      { title: "Baseline · Quản trị", cli: config("system global", lines) },
      { title: "Baseline · Chính sách mật khẩu", cli: config("system password-policy", [
        "set status enable", "set apply-to admin-password", `set minimum-length ${values.passwordLength}`,
        "set min-upper-case-letter 1", "set min-lower-case-letter 1", "set min-number 1", "set min-non-alphanumeric 1",
      ]) },
      { title: "Baseline · Nhật ký cục bộ", cli: [
        config("log eventfilter", ["set event enable", "set system enable"]),
        config(`log ${logStorage} setting`, logStorage === "disk"
          ? ["set status enable", `set maximum-log-age ${values.localLogDays}`, "set diskfull overwrite"]
          : ["set status enable"]),
        config(`log ${logStorage} filter`, ["set severity information"]),
      ].join("\n") },
    ];
    if (values.dns) {
      const { primary, secondary, transport, hostnames } = values.dns;
      blocks.push({ title: "Baseline · DNS", cli: config("system dns", [
        `set primary ${primary}`, `set secondary ${secondary}`, `set protocol ${transport}`,
        ...(hostnames.length ? [`set server-hostname ${hostnames.map((name) => `"${name}"`).join(" ")}`] : []),
      ]) });
    }
    if (values.ntp) {
      blocks.push({ title: "Baseline · NTP", cli: config("system ntp", [
        "set type custom", "set ntpsync enable", "config ntpserver",
        ...values.ntp.flatMap((server, index) => [`    edit ${index + 1}`, `        set server "${server}"`, "    next"]),
        "end",
      ]) });
    }
    if (values.fortianalyzer) {
      const { server, serial } = values.fortianalyzer;
      blocks.push({ title: "Baseline · FortiAnalyzer", cli: config("log fortianalyzer setting", [
        "set status enable",
        `set server "${server}"`,
        `set serial "${serial}"`,
        "set certificate-verification enable",
        "set access-config disable",
        "set reliable enable",
        "set upload-option realtime",
        "set ssl-min-proto-version TLSv1-2",
        "set enc-algorithm high",
      ]) });
    }
    return blocks;
  },

  syslog({ server, port, format }: NonNullable<ReturnType<typeof prepareBaseline>["syslog"]>): Block {
    return { title: "Baseline · Syslog TLS", file: fortiSyslogFilename, cli: config("log syslogd setting", [
      "set status enable", `set server "${server}"`, "set mode reliable", `set port ${port}`,
      "set enc-algorithm high", "set ssl-min-proto-version TLSv1-2", `set format ${format}`,
    ]) };
  },

  adminCertificate(name: string): Block {
    return { title: "Baseline · Chứng thư HTTPS quản trị", cli: config("system global", [`set admin-server-cert "${name}"`]) };
  },

  interfaces(interfaces: ValidInterface[], lacpSecondary?: "enable" | "disable") {
    const order = { physical: 0, aggregate: 1, vlan: 2 };
    const sorted = [...interfaces].sort((a, b) =>
      order[a.kind] - order[b.kind] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    return config("system interface", sorted.flatMap((entry) => {
      const lines = [`edit "${entry.name}"`];
      const set = (value: string) => lines.push(`    set ${value}`);
      if (entry.kind !== "physical") set('vdom "root"');
      if (entry.kind === "aggregate") {
        set("type aggregate");
        set(`member ${entry.members.map((name) => `"${name}"`).join(" ")}`);
        set(`lacp-mode ${entry.mode}`);
        if (lacpSecondary) set(`lacp-ha-secondary ${lacpSecondary}`);
      }
      if (entry.kind === "vlan") {
        set("type vlan");
        set(`interface "${entry.parent}"`);
        set(`vlanid ${entry.vlanId}`);
      }
      if (entry.alias) set(`alias "${entry.alias}"`);
      if (entry.address) {
        set("mode static");
        set(`ip ${entry.address.address} ${entry.address.mask}`);
      }
      return [...lines, "next"];
    }));
  },
};
