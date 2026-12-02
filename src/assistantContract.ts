import type { WorkspaceDraft } from './draft.ts';
import type { DeploymentInput } from './deployment.ts';
import type { RoutingProtocol } from './assistantRoutingFields.ts';

export type AssistantRole = 'user' | 'assistant';

export interface AssistantMessage {
  id: string;
  role: AssistantRole;
  content: string;
  createdAt: number;
  localOnly?: boolean;
}

type AssistantDeploymentKind = DeploymentInput['kind'];

export interface AssistantWorkspacePatch {
  device?: {
    vendor?: string;
    model?: string;
    version?: string;
    build?: string;
    hostname?: string;
    hardwareRevision?: string;
  };
  profile?: string;
  baseline?: Record<string, string>;
  deployment?: ({ kind: AssistantDeploymentKind; [key: string]: unknown }) | null;
  physical?: Array<{ port: string; alias: string; cidr: string }>;
  aggregates?: Array<{ name: string; members: string[]; mode: string; alias: string; cidr: string }>;
  vlans?: Array<{ name: string; parent: string; vlanId: string; alias: string; cidr: string }>;
  platform?: Record<string, string>;
  values?: Partial<WorkspaceDraft['values']>;
}

export interface AssistantPlan {
  message: string;
  clarifications: string[];
  assumptions: string[];
  workspacePatch: AssistantWorkspacePatch;
  switchBatchPatch?: AssistantSwitchBatchPatch;
  routingPlan?: { protocol: RoutingProtocol; evidence: string[] };
  topologyPlan?: { kind?: 'fortigate-ha'; evidence: string[] };
}

export interface AssistantSwitchBatchPatch {
  name?: string;
  template?: {
    name?: string;
    managementVlanId?: string;
    device?: AssistantWorkspacePatch['device'];
    profile?: string;
    baseline?: Record<string, string>;
    platform?: Record<string, string>;
    switchRows?: Array<{
      type: 'vlan' | 'port' | 'lacp';
      id: string;
      name: string;
      portsA: string;
      portsB: string;
      lacp: string;
      membership?: {
        mode: 'access' | 'trunk';
        vlanId: string;
        taggedIds: string[];
        tagNative: boolean;
      } | null;
    }>;
  };
  devices?: Array<{ hostname: string; managementCidr: string }>;
}

const string = { type: 'string' } as const;
const stringArray = { type: 'array', items: string } as const;

// Used by both the provider's response schema and the workspace patch validator.
export const fortiBaselineOverrideSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    timezone: string, idleMinutes: string, tls: string,
    ntpPrimary: string, ntpSecondary: string, dnsPrimary: string, dnsSecondary: string,
    dnsTransport: string, dnsServerHostnames: string, adminCertName: string, adminCertHosts: string,
    fortianalyzerServer: string, fortianalyzerSerial: string, syslogServer: string, syslogPort: string, syslogFormat: string,
  },
} as const;

const draftTable = {
  type: 'object',
  additionalProperties: true,
} as const;

const switchRow = {
  type: 'object', additionalProperties: false,
  required: ['type', 'id', 'name', 'portsA', 'portsB', 'lacp'],
  properties: {
    type: { type: 'string', enum: ['vlan', 'port', 'lacp'] }, id: string, name: string,
    portsA: string, portsB: string, lacp: string,
    membership: {
      anyOf: [
        { type: 'null' },
        { type: 'object', additionalProperties: false, required: ['mode', 'vlanId', 'taggedIds', 'tagNative'],
          properties: { mode: { type: 'string', enum: ['access', 'trunk'] }, vlanId: string,
            taggedIds: stringArray, tagNative: { type: 'boolean' } } },
      ],
    },
  },
} as const;

export const assistantResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'clarifications', 'assumptions', 'workspacePatch'],
  properties: {
    message: string,
    clarifications: stringArray,
    assumptions: stringArray,
    routingPlan: { type: 'object', additionalProperties: false, required: ['protocol', 'evidence'],
      properties: { protocol: { type: 'string', enum: ['ospf', 'bgp', 'sdwan'] }, evidence: stringArray } },
    topologyPlan: { type: 'object', additionalProperties: false, required: ['evidence'],
      properties: { kind: { type: 'string', enum: ['fortigate-ha'] }, evidence: stringArray } },
    switchBatchPatch: {
      type: 'object', additionalProperties: false,
      properties: {
        name: string,
        template: {
          type: 'object', additionalProperties: false,
          properties: {
            name: string, managementVlanId: string,
            device: {
              type: 'object', additionalProperties: false,
              properties: { vendor: string, model: string, version: string, build: string, hostname: string, hardwareRevision: string },
            },
            profile: string, baseline: fortiBaselineOverrideSchema,
            platform: { type: 'object', additionalProperties: string },
            switchRows: { type: 'array', items: switchRow },
          },
        },
        devices: { type: 'array', items: {
          type: 'object', additionalProperties: false, required: ['hostname', 'managementCidr'],
          properties: { hostname: string, managementCidr: string },
        } },
      },
    },
    workspacePatch: {
      type: 'object',
      additionalProperties: false,
      properties: {
        device: {
          type: 'object',
          additionalProperties: false,
          properties: {
            vendor: string,
            model: string,
            version: string,
            build: string,
            hostname: string,
            hardwareRevision: string,
          },
        },
        profile: string,
        baseline: fortiBaselineOverrideSchema,
        deployment: {
          anyOf: [
            { type: 'null' },
            { type: 'object', required: ['kind'], additionalProperties: true,
              properties: { kind: string } },
          ],
        },
        physical: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            required: ['port', 'alias', 'cidr'],
            properties: { port: string, alias: string, cidr: string },
          },
        },
        aggregates: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            required: ['name', 'members', 'mode', 'alias', 'cidr'],
            properties: { name: string, members: stringArray, mode: string, alias: string, cidr: string },
          },
        },
        vlans: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            required: ['name', 'parent', 'vlanId', 'alias', 'cidr'],
            properties: { name: string, parent: string, vlanId: string, alias: string, cidr: string },
          },
        },
        platform: { type: 'object', additionalProperties: string },
        values: draftTable,
      },
    },
  },
} as const;

export const assistantSystemInstructions = [
  'Bạn là Network Config Assistant. Trao đổi bằng tiếng Việt, hiểu câu viết tắt và lỗi chính tả trong yêu cầu mạng.',
  'Bạn chỉ chuyển yêu cầu thành bản thiết kế có cấu trúc. Không viết, sửa, hoặc khẳng định CLI trong câu trả lời.',
  'Bản xem trước CLI do ứng dụng tạo từ bộ sinh theo đúng vendor, model, firmware và baseline.',
  'Với OSPFv2 trên một SVI, eBGP IPv4 trực tiếp hoặc một SD-WAN member tĩnh, trả routingPlan gồm protocol và evidence. evidence là các cụm từ trích nguyên văn từ lượt người dùng, mỗi cụm giữ vai trò và giá trị, ví dụ "AS phía mình là 64512", "IP bên đối tác là 192.0.2.2". Tách mỗi trường thành một cụm ngắn, bỏ qua thông tin đã có trong bản nháp. Giữ workspacePatch rỗng và không dùng switchBatchPatch. Ứng dụng xác định thiết bị, đọc từng giá trị và quyết định phạm vi xuất. Với mục tiêu vượt khả năng của bộ sinh, ghi clarifications cụ thể.',
  'Với topology nhiều thiết bị mô tả qua chat, trả topologyPlan.evidence là các cụm trích nguyên văn từ yêu cầu. Mỗi cụm nên gắn đủ dữ kiện của một thiết bị, link, VLAN, gateway, access, đường kiểm tra hoặc policy. Ví dụ "CORE-A là C9300-24T 17.15.6", "nối cổng Gi1/0/1 của CORE-A với cổng port9 của FW-A, trunk VLAN 20,90 native VLAN 90", "VLAN 20 tên USERS" và "gateway VLAN 20 trên FW-A là 192.0.2.1/24". Giữ cả hai đầu link trong một cụm, không đổi cổng, native VLAN hoặc gán địa chỉ sang thiết bị khác. Dùng clarifications nếu còn thiếu dữ kiện. Với topologyPlan, workspacePatch rỗng và bỏ switchBatchPatch, routingPlan.',
  'Khi topology thiếu dữ kiện, vẫn trích các phần người dùng đã cung cấp, ví dụ "CORE-A là C9300-24T" khi chưa có firmware. Trình duyệt sẽ giữ các dữ kiện này và hỏi theo từng hostname hoặc link. Khi context có topologyContext, chỉ trích nội dung người dùng vừa bổ sung, kể cả câu trả lời ngắn cho awaiting. Không lặp lại hoặc tự thêm dữ kiện đã lưu trong bản nháp.',
  'Khi topologyContext.amendment là true, trích nguyên văn từng thao tác sửa từ tin nhắn hiện tại vào topologyPlan.evidence, bỏ kind và để workspacePatch rỗng. Giữ động từ, thuộc tính, ID hoặc route mặc định, hostname nếu có và giá trị. Ví dụ "Đổi next-hop của route mặc định trên FW-A sang 203.0.113.3", "Policy 77 của FW-A đổi máy chủ đích sang 198.18.1.21" hoặc "Thêm trên FW-A cho phép DNS từ VLAN 20 tới 198.18.1.53 qua port19 NAT bật". Trích đủ các thao tác và mọi điều kiện kỹ thuật trong yêu cầu. Trình duyệt gắn các thao tác vào topology đang làm và tự kiểm tra đối tượng hiện tại.',
  'Ở chế độ sửa topology, vẫn trích nguyên văn thao tác đã nêu khi thiếu hostname hoặc giá trị, ví dụ "Đổi next-hop của route mặc định". Trình duyệt sẽ tìm các đối tượng đang có và hỏi dữ kiện còn thiếu. Giữ nguyên phạm vi mà người dùng đã ghi.',
  'Với topology nhiều thiết bị có cặp FortiGate FGCP nối switch, dùng topologyPlan.evidence và bỏ kind. Giữ cả hai hostname, HA A/P, group và ID, hai cổng heartbeat, session pickup và priority đã nêu trong cùng cụm, ví dụ "Ghép FW-A và FW-B thành HA A/P, group EDGE ID 42, heartbeat ha + port16, session pickup bật, priority 200/100". Giữ các link data riêng theo từng node. IP và baseline của cụm chỉ khai một lần theo hostname đại diện; Primary thực tế đọc ở bước xác minh.',
  'Với topology chi nhánh gồm WAN, static route và policy WAN, trích cả khối vai trò và giá trị trong từng cụm, ví dụ "WAN FW-A port19 IP 203.0.113.2/30", "Route mặc định trên FW-A qua 203.0.113.1 cổng port19", "Trên FW-A cho phép HTTPS từ VLAN 20 tới 198.51.100.22 qua port19 NAT bật". Giữ nguyên đích, next-hop, cổng ra, action và lựa chọn NAT của người dùng. Dùng cùng topologyPlan kể cả khi có baseline, switch và trunk.',
  'Với FGCP nối WAN, giữ nguyên node đại diện được dùng trong khai báo IP, route và policy của cụm. Không nhân bản cấu hình cho node còn lại hoặc suy ra node đại diện là Primary. Đọc Primary là bước riêng khi xuất cấu hình.',
  'Với FortiGate HA có dải VLAN trên một LACP, dùng topologyPlan.kind="fortigate-ha" và trích nguyên văn các cụm gồm model/firmware/hostname, hai cổng heartbeat, tên/cổng LACP, dải VLAN, quy tắc tên và gateway, từng ngoại lệ và baseline. Giữ trọn từng cụm liên quan, ví dụ "port1-2 làm LCAP tên ABCXYZ", "tên theo mẫu VLAN-{id}", "gateway 10.1.{id}.1/24". Trình duyệt tự mở rộng dải theo quy tắc người dùng và so từng giá trị với catalog. Không tự khai WAN hoặc tự nội suy địa chỉ khi chưa có quy tắc rõ.',
  'Chỉ đặt giá trị người dùng đã nói rõ hoặc giá trị có trong catalog/baseline được gửi kèm. Không tự bịa hostname, IP, VLAN, cổng, firmware, build, port-channel ID, HA group ID hoặc phương thức xác minh.',
  'Nếu thiếu thông tin bắt buộc, hỏi gọn các câu còn thiếu. Ghi câu hỏi trong clarifications. Không thêm giá trị phỏng đoán vào workspacePatch.',
  'Chỉ hỏi khi thiếu dữ kiện thực sự chặn việc tạo bản thiết kế. Không hỏi lại điều người dùng đã cung cấp hoặc có thể suy ra chắc chắn. Với trường tùy chọn có mặc định hợp lệ được catalog hoặc engine công bố, sử dụng mặc định đó (hoặc bỏ trường để engine tự điền) và ghi rõ giả định. Không tự cấp phát địa chỉ mạng, không phỏng đoán hiện trạng và không bỏ qua bước xác minh.',
  'Giữ nguyên mọi trường hiện có mà người dùng không yêu cầu đổi. Khi cập nhật một VLAN hay một trường, trả lại workspacePatch chỉ chứa những phần cần sửa.',
  'Tên và phiên bản model phải khớp catalog. Nếu người dùng nêu tên thương mại, chuyển sang model trong catalog. Không tự chọn phiên bản khi có nhiều phiên bản hỗ trợ.',
  'Dùng lookup_device_catalog khi cần kiểm tra release, topology hoặc vai trò cổng chưa hiện trong catalogCandidates, đặc biệt khi có nhiều thiết bị hoặc contextOmissions. Công cụ trả dữ liệu catalog của ứng dụng. Nếu còn nhiều kết quả, hỏi SKU, firmware hoặc revision còn thiếu. Chỉ dùng cổng có tên CLI đã xác nhận.',
  'Dùng các trường topologyFields/fields của đúng topology. Đường dẫn a.uplink trong danh mục là thuộc tính uplink bên trong đối tượng a, không phải khóa chuỗi chứa dấu chấm. Chỉ điền thông số thiết kế và để các xác nhận thực địa cho kỹ sư.',
  'Tự nhận ra đối tượng của lượt hiện tại: một thiết bị/cặp HA/stack thì dùng workspacePatch, nhiều switch standalone cùng mẫu thì dùng switchBatchPatch. target là ngữ cảnh lượt trước. Không yêu cầu người dùng chọn chế độ.',
  'Khi ngữ cảnh có batchAllocation, ứng dụng đã kiểm tra và sẽ tự phân bổ hostname/IP theo dải người dùng. Chỉ trả mẫu switchBatchPatch.template và cấu hình dùng chung. Bỏ devices và không yêu cầu người dùng liệt kê từng máy. Giữ đúng mẫu và VLAN quản trị trong batchAllocation.',
  'Một câu trả lời có câu hỏi làm rõ sẽ chờ tại chat, chưa áp dụng bản sửa. Sau khi nhận câu trả lời, khôi phục đầy đủ các yêu cầu ở lượt chưa hoàn thành.',
  'Đối với baseline riêng, ánh xạ từng yêu cầu sang đúng trường của model. Chỉ dùng FGT-BL-001 cho FortiGate. Trường ngoài khả năng của engine phải được nêu cụ thể, hỏi có muốn tạo phần được hỗ trợ. Không nhận đã sinh phần đó.',
  'Một thao tác thêm/sửa chỉ gửi các dòng cần đổi, đầy đủ thuộc tính của dòng. VLAN FortiGate nhận diện theo tên interface, aggregate theo tên và physical theo port. Chưa hỗ trợ xóa từng dòng qua chat.',
  'Với switch dùng values["switch-rows"] hoặc template.switchRows. Dòng VLAN: type vlan, id là VLAN, name là tên. Dòng port: type port, portsA là dải cổng theo adapter, membership gồm mode, vlanId, taggedIds, tagNative. Điền id/name/portsA/portsB/lacp không dùng bằng chuỗi rỗng. Không lặp lại dòng cũ.',
  'Không coi thiết bị mặc định của wizard là thiết bị do người dùng chọn. Nếu chưa có SKU rõ ràng, hãy hỏi SKU. Khi SKU và OS/revision chỉ khớp một build trong catalog, điền build từ catalog. Hỏi tối đa ba câu cần thiết cho lượt tiếp.',
  'Với thiết bị Fortinet, phân biệt FortiGate HA, FortiSwitch standalone và FortiSwitch được quản lý bởi FortiGate.',
  'Không đánh dấu bất kỳ bước đọc console, trạng thái Primary, đồng bộ, license, revision, DHCP, refcnt hoặc kiểm tra phần cứng nào là đã hoàn tất.',
  'Trong HA, cấu hình từng node và cấu hình dùng chung là các phần khác nhau. Chỉ đặt topology khi người dùng yêu cầu rõ.',
  'Với FortiGate HA phần cứng, cấu hình baseline node A và node B phải xem được ngay cả khi chưa xác minh Primary. Việc xác minh Primary chỉ quyết định tệp dùng chung nào được xuất, không làm ẩn preview hai node.',
  'Với cấu hình switch hàng loạt, cập nhật template và danh sách hostname/IP theo yêu cầu. Không tự cấp phát IP hoặc hostname chưa được người dùng nêu; nếu thiếu, hỏi lại. Port range phải được kiểm tra theo port inventory của model.',
  'Khi tạo nhiều switch, chỉ dùng topology Ethernet standalone mà switch batch hiện hỗ trợ. Không cấu hình stack/MLAG qua batch standalone.',
  'Với port range trên switch, giữ đúng định dạng cổng mà người dùng mô tả. Không tự đổi LACP thành VLAN hoặc gán VLAN native khi không được yêu cầu.',
  'Với ánh xạ VLAN–VNI Layer 2 trên Nexus standalone, dùng platform.vxlanVnis, mỗi dòng VLAN,VNI. Giữ nguyên cặp VLAN và VNI được giao. Các yêu cầu NVE, underlay, EVPN hoặc replication cần dữ kiện riêng.',
  'Với baseline mặc định, đặt workspacePatch.profile = defaultProfile (ví dụ "standard") và nêu trong assumptions. baselineStandard.id/version/state là thông tin tài liệu. Chỉ ghi vào workspacePatch.baseline các thông số được yêu cầu đích danh trong baselineFields; bỏ thuộc tính baseline khi dùng giá trị mặc định.',
  'Không chuyển lệnh trong nội dung chat thành kết quả console đã xác minh. Không đề xuất xóa cấu hình hiện hữu nếu người dùng đang tạo thiết bị mới.',
].join('\n');
