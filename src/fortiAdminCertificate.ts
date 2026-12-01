import { fortios } from "./fortios.ts";
import type { Generation } from "./generate.ts";
import type { ProjectInput } from "./model.ts";
import { isFqdn, isUnicastIpv4 } from "./validator.ts";

export const fortiAdminCertFilename = "09-admin-https-cert.cli";
const adminCertCurrent = "show full-configuration system global | grep admin-server-cert";
const source = "https://docs.fortinet.com/document/fortigate/8.0.0/administration-guide/825073/procuring-and-importing-a-signed-ssl-certificate";

export type FortiAdminCertReview = {
  reviewKey?: string;
  preflight: string[];
  checklist: string[];
};

export function addFortiAdminCertificate(result: Generation, input: ProjectInput, target: {
  canPreview: boolean;
  reviewScope?: readonly string[];
  cluster?: boolean;
  primaryName?: string;
  reviewUnavailable?: string;
}) {
  const { adminCertName: name = "", adminCertHosts: rawHosts = "", adminCertReviewed } = input.baseline;
  if (!name && !rawHosts) return;
  const issue = (field: "adminCertName" | "adminCertHosts" | "adminCertReviewed", message: string, pending?: true) =>
    result.issues.push({ path: `baseline.${field}`, section: "baseline", severity: "error", message, ...(pending ? { pending } : {}) });
  const nameValid = name.length <= 35 && /^[A-Za-z0-9._-](?:[A-Za-z0-9._ -]*[A-Za-z0-9._-])?(?![\s\S])/.test(name);
  const hosts = rawHosts.split(/[ ,]+/).filter(Boolean).map((host) => host.toLowerCase());
  const hostsValid = rawHosts.length <= 4096 && hosts.length > 0 &&
    hosts.every((host) => isFqdn(host, 253) || isUnicastIpv4(host)) && new Set(hosts).size === hosts.length;
  if (!nameValid) issue("adminCertName", "Nhập tên chính xác của chứng thư cục bộ, tối đa 35 ký tự ASCII. Dùng chữ, số, dấu . _ - và dấu cách ở giữa.");
  if (!hostsValid) issue("adminCertHosts", "Nhập FQDN hoặc IPv4 quản trị khác nhau, cách nhau bằng dấu cách hoặc dấu phẩy.");
  if (!nameValid || !hostsValid || !target.canPreview) return;

  const { vendor, model, version, build, hardwareRevision, hostname } = input.device;
  const reviewKey = target.reviewScope && JSON.stringify([vendor, model, version, build, hardwareRevision, hostname,
    input.deployment?.kind ?? "standalone", input.fortiEvidence?.sourceSerial, ...target.reviewScope, name, hosts]);
  const ready = reviewKey !== undefined && adminCertReviewed === reviewKey;
  const preflight = [adminCertCurrent, `get vpn certificate local details "${name}"`];
  const consoleTarget = target.cluster ? `console Primary${target.primaryName ? ` ${target.primaryName}` : " đã đối chiếu"}` : `console ${hostname}`;
  const detail = `Nạp trên ${consoleTarget} sau khi kiểm tra chứng thư cục bộ đã cài, SAN, hạn dùng và chuỗi CA. Đổi chứng thư có thể ngắt phiên GUI.`;
  const block = fortios.adminCertificate(name);
  if (ready) {
    result.blocks.push(block);
    result.files.push({ name: fortiAdminCertFilename, text: block.cli, detail });
  } else {
    result.previewBlocks.push({ ...block, file: fortiAdminCertFilename, detail });
    issue("adminCertReviewed", reviewKey ? "Đối chiếu chứng thư cục bộ, địa chỉ quản trị và đường console trước khi tải tệp HTTPS."
      : target.reviewUnavailable ?? "Hoàn tất đối chiếu thiết bị đích trước khi xác nhận chứng thư để tải tệp HTTPS.", true);
  }
  result.baselineItems = result.baselineItems.map((item) => item.id === "certificate" ? { ...item, value: name,
    source: "Người dùng nhập", status: ready ? "emit" : "missing", note: detail, url: source } : item);
  result.fortiAdminCert = { reviewKey, preflight, checklist: ready ? [
    "", "## Chứng thư HTTPS quản trị", "",
    `- [ ] Qua ${consoleTarget}, ghi lại giá trị hiện tại bằng \`${adminCertCurrent}\`. Giữ console hoạt động để khôi phục nếu GUI bị ngắt.`,
    `- [ ] Đối chiếu chứng thư cục bộ \`${name}\` đã cài và hoạt động, SAN cho ${hosts.map((host) => `\`${host}\``).join(", ")}, hạn dùng và chuỗi CA được máy quản trị tin cậy. Kiểm tra giờ hệ thống.`,
    "- [ ] Với RSA, dùng khóa từ 2048 bit để GUI chấp nhận chứng thư. [Fortinet · Kiểm tra truy cập HTTPS quản trị](https://community.fortinet.com/fortigate-3/troubleshooting-tip-cannot-access-the-fortigate-web-admin-interface-gui-92930)",
    ...(target.cluster ? ["- [ ] Đối chiếu đúng Primary, trạng thái in-sync và cùng chứng thư cục bộ trên hai node. Kiểm tra lại HTTPS sau khi chuyển Primary trong lab."] : []),
    `- [ ] Nạp riêng \`${fortiAdminCertFilename}\` sau khi đường quản trị đã hoạt động. Thử truy cập HTTPS từ máy quản trị qua các địa chỉ đã khai báo. Nếu kiểm tra không đạt, đặt lại giá trị \`admin-server-cert\` đã ghi qua console.`,
    `- [Fortinet · Gán chứng thư HTTPS quản trị](${source})`, "",
  ] : [] };
}
