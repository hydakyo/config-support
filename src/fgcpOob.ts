import { fgcpHardware, usesLegacyFgcpGuide } from "./fgcpHardware.ts";
import type { DeviceCatalogEntry, Issue, PreviewStep } from "./model.ts";
import { parseCidr, type ParsedAddress } from "./validator.ts";

export interface FgcpOobInput {
  port: string;
  addressA: string;
  addressB: string;
  gateway: string;
}

export interface FgcpOobPlan {
  port: string;
  a: ParsedAddress;
  b: ParsedAddress;
  gateway: string;
}

export const fgcpOobDocs = (version: string) =>
  `https://docs.fortinet.com/document/fortigate/${version}/administration-guide/313152/out-of-band-management-with-reserved-management-interfaces`;

export function fgcpOobPorts(device: DeviceCatalogEntry) {
  if (device.os !== "FortiOS" || !fgcpHardware(device) || usesLegacyFgcpGuide(device)) return [];
  return device.ports.filter(({ name, role }) => /^mgmt[12]?$/.test(name) && role === "Quản trị riêng");
}

export function fgcpOobDocumented(device: DeviceCatalogEntry, port: string) {
  // Fortinet's 100F console example and issue 1056138 for 120G/121G identify the CLI name.
  return port === "mgmt" && /^FG-(?:100F|12[01]G)$/.test(device.model);
}

export function planFgcpOob(device: DeviceCatalogEntry, input?: FgcpOobInput,
  data: readonly ParsedAddress[] = []): { plan?: FgcpOobPlan; issues: Issue[] } {
  const issues: Issue[] = [];
  if (!input) return { issues };
  function invalid(field: keyof FgcpOobInput, message: string) {
    issues.push({ path: `deployment.oob.${field}`, message, section: "interfaces", severity: "error" });
  }
  if (!fgcpOobPorts(device).some(({ name }) => name === input.port)) {
    invalid("port", "Chọn cổng quản trị riêng có trong danh mục của model và firmware.");
  }
  const a = parseCidr(input.addressA);
  const b = parseCidr(input.addressB);
  if (!a || a.last - a.first < 3) invalid("addressA", "Nhập một IPv4 host/CIDR cho node A trong subnet /1 đến /30.");
  if (!b || b.last - b.first < 3) invalid("addressB", "Nhập một IPv4 host/CIDR cho node B trong subnet /1 đến /30.");
  if (!a || !b || issues.length) return { issues };
  if (a.first !== b.first || a.last !== b.last || a.address === b.address) {
    invalid("addressB", "Dùng hai địa chỉ khác nhau, cùng subnet và cùng prefix.");
  }
  if (input.gateway) {
    const gateway = parseCidr(`${input.gateway}/${input.addressA.split("/")[1]}`);
    if (!gateway || gateway.first !== a.first || gateway.address === a.address || gateway.address === b.address) {
      invalid("gateway", "Gateway phải là một IPv4 host khác hai node và nằm trong subnet OOB.");
    }
  }
  if (data.some(({ first, last }) => first <= a.last && last >= a.first)) {
    invalid("addressA", "Subnet OOB chồng lấn mạng dữ liệu hoặc mạng quản lý FortiLink đã khai báo.");
  }
  return issues.length ? { issues } : { issues, plan: { port: input.port, a, b, gateway: input.gateway } };
}

export function fgcpOobSteps(plan: FgcpOobPlan, role: "A" | "B"): PreviewStep[] {
  const { port, gateway } = plan;
  const { address, mask } = role === "A" ? plan.a : plan.b;
  return [
    {
      title: "Dành cổng cho quản trị OOB",
      detail: `Thực hiện qua console node ${role} khi cáp heartbeat, OOB và dữ liệu đang rời. Đối chiếu refcnt và mục 1 trong ha-mgmt-interfaces. Chỉ tiếp tục khi mục 1 trống và ${port} có trong set interface ?. Dừng nếu CLI báo lỗi.`,
      cli: ["config system ha", "    set ha-mgmt-status enable", "    config ha-mgmt-interfaces", "        edit 1",
        `            set interface "${port}"`, "        next", "    end", "end", ""].join("\n"),
    },
    {
      title: `Đặt IP OOB của node ${role}`,
      detail: `Dán trên chính console node ${role} sau khi xác nhận ${port} đã được dành riêng. Đối chiếu IP và gateway vừa đặt trước khi nối cáp. Kiểm tra các dịch vụ quản trị và giới hạn nguồn được phép theo thiết kế.`,
      cli: ["config system interface", `    edit "${port}"`, `        set ip ${address} ${mask}`,
        "    next", "end",
        ...(gateway ? ["config system ha", "    config ha-mgmt-interfaces", "        edit 1",
          `            set gateway ${gateway}`, "        next", "    end", "end"] : []), ""].join("\n"),
    },
  ];
}
