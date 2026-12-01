import { devices } from './catalog.ts';
import { resolveAssistantDevice } from './assistantIntent.ts';
import { readNetworkIntent } from './assistantNetworkInput.ts';
import { listChangeBaselines, type ChangeBaseline } from './assistantChangeRegistry.ts';

function stop(message: string): never { throw Error(message); }
const named = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}(?:@[\w.-]{1,32})?$/u;
const pairRequest = /^(?:(?:hãy|vui lòng|giúp tôi|nhờ bạn)\s+)?(?:cấu hình|tạo cấu hình|sinh cấu hình|chuẩn bị cấu hình|triển khai)\s+(?:cho\s+)?(?:một\s+)?(?:cặp|hai|2)\s+(?:firewall\s+)?((?:FortiGate\s*[- ]?\s*|FG-)[a-z0-9-]+)\s+(?:chạy\s+|dùng\s+)?(?:FortiOS|firmware)\s+v?(\d+\.\d+\.\d+)(?:\s+build\s+(\d+))?(?:\s+(?:revision|rev)\s*(\d+))?$/iu;

// Retain every clause. Periods inside firmware releases and commas inside VLAN lists stay intact.
function clauses(request: string) {
  return request.normalize('NFC').trim().replace(/[.!]$/u,'')
    .split(/\.(?=\s)|[,;](?!\s*\d)|[\r\n]+|\s+và\s+(?=(?:kết nối|tạo VLAN|dùng baseline|áp dụng baseline|kiểm tra)\b)/iu)
    .map(s=>s.trim()).filter(Boolean);
}

export function resolveNetworkWorkOrder(source: string, request: string, registry?: readonly ChangeBaseline[]): string | undefined {
  if (request.length > 8000) stop('Yêu cầu topology vượt 8.000 ký tự.');
  const [head,...rest] = clauses(request);
  const identity = head?.match(pairRequest);
  if (!identity) return;
  const [,model,version,build,revision]=identity;
  const specified = resolveAssistantDevice([[model,'FortiOS',version,build && 'build '+build,revision && 'revision '+revision].filter(Boolean).join(' ')]);
  const device=specified.entry;
  if (!device?.fortios) stop(specified.question ?? 'Cần xác định đúng SKU FortiGate và firmware của cả hai node.');
  const intent = readNetworkIntent(source);
  if (intent.ha.length !== 1 || intent.nodes.length !== 3) stop('Cần một cặp FortiGate và một core trong phạm vi yêu cầu. Hãy đối chiếu các node và cặp HA trong planning.');
  const pair = intent.ha[0];
  const a=intent.nodes.find(n=>n.hostname===pair.a), b=intent.nodes.find(n=>n.hostname===pair.b);
  if (!a || !b || [a,b].some(n=>n.model!==device.model || n.version!==device.version || (n.build && n.build!==device.build) ||
      (n.hardwareRevision ?? undefined)!==(device.hardwareRevision ?? undefined))) stop('SKU, firmware, build hoặc revision của cặp HA trong yêu cầu không khớp planning.');
  const core=intent.nodes.find(n=>n!==a&&n!==b);
  const coreDevice=core && devices.find(d=>d.model===core.model && d.version===core.version && (!core.build || d.build===core.build) && d.hardwareRevision===core.hardwareRevision);
  if (!core || coreDevice?.vendor !== 'cisco') stop('Planning cần đúng một core Cisco kết nối với hai thành viên HA.');
  const coreLinks=(host:string)=>intent.links.filter(l=>(l.a.host===host&&l.b.host===core.hostname)||(l.b.host===host&&l.a.host===core.hostname));
  const linksA=coreLinks(pair.a), linksB=coreLinks(pair.b);
  if (!linksA.length || !linksB.length || linksA.length+linksB.length!==intent.links.length) stop('Port mapping cần xác định hai đường từ cặp HA xuống đúng core Cisco và không chứa link ngoài phạm vi.');

  let ha=false, wantsCore=false, baseline='', project='', changed=false;
  let requestedVlans:number[]|undefined;
  for (const clause of rest) {
    if (/^(?:chạy\s+)?HA\s+(?:Active[- /]Passive|A-P|chủ động[- /]dự phòng)$/iu.test(clause)) { if (ha) stop('Vai trò HA được khai báo nhiều lần.');ha=true;continue; }
    if (/^(?:kiểm tra|xác minh|rà soát)(?:\s+giúp (?:tôi|mình))?\s+(?:tất cả |toàn bộ )?cấu hình(?:\s+trước khi xuất(?: (?:file|gói))?)?$/iu.test(clause)) continue;
    const site=/^(?:thuộc |cho )?dự án\s+(.+)$/iu.exec(clause);
    if (site) {
      if (project || !named.test(site[1]) || site[1].includes('@')) stop('Tên dự án thiếu hoặc mơ hồ.');
      project=site[1];continue;
    }
    const use=/^(?:dùng|áp dụng)\s+baseline\s+(.+)$/iu.exec(clause);
    if (use) {
      if (baseline || !named.test(use[1])) stop('Yêu cầu baseline mơ hồ. Ghi một tham chiếu hoặc dùng baseline đã khai báo trong planning.');
      baseline=use[1]; continue;
    }
    const vlan=/^(?:tạo|cấu hình|sinh)\s+(?:các\s+)?VLAN(?:\s+(\d+(?:\s*,\s*\d+)*))?$/iu.exec(clause);
    if (vlan) {
      if (requestedVlans) stop('Phạm vi VLAN được khai báo nhiều lần.');
      requestedVlans=vlan[1]?vlan[1].split(',').map(v=>Number(v.trim())):[]; continue;
    }
    const connect=/^kết nối\s+(?:xuống|với|đến)\s+(?:switch\s+)?Core Cisco(?:\s+(?:hostname\s+)?([A-Za-z0-9-]+?))?(?:\s+theo\s+(?:(?:file|tệp|bảng)\s+)?(?:LLD\s+và\s+(?:bảng\s+)?IP Planning|IP Planning\s+và\s+LLD|LLD|IP Planning|port mapping)(?:\s+đính kèm)?)?$/iu.exec(clause);
    if (connect) {
      if (wantsCore || (connect[1] && connect[1]!==core.hostname)) stop('Tên thiết bị core trong yêu cầu không khớp planning.');
      wantsCore=true;
      if (/IP Planning/iu.test(clause) && !intent.addresses.length) stop('Yêu cầu dẫn chiếu IP Planning nhưng bảng chưa có IP theo hostname/VLAN.');
      continue;
    }
    stop('Có điều kiện ngoài phạm vi câu giao việc topology. Ghi rõ SKU, HA Active-Passive, baseline, VLAN và core phù hợp với planning.');
  }
  if (!ha || !wantsCore || requestedVlans===undefined) stop('Cần làm rõ HA Active-Passive, VLAN và kết nối core trong yêu cầu dành cho bảng topology này.');
  const attachedVlans=new Set(intent.vlans.map(v=>v.id));
  if (requestedVlans.length && (attachedVlans.size!==requestedVlans.length || new Set(requestedVlans).size!==requestedVlans.length ||
      requestedVlans.some(v=>!attachedVlans.has(v)))) stop('Danh sách VLAN trong yêu cầu khác với phạm vi VLAN mà gói topology sẽ tạo.');
  for (const id of attachedVlans) {
    if (!linksA.some(l=>l.vlans.includes(id)) || !linksB.some(l=>l.vlans.includes(id))) stop(`VLAN ${id} chưa có đường từ cả hai node HA tới core trong port mapping.`);
  }
  if (project && intent.project && project!==intent.project) stop('Tên dự án trong yêu cầu và trong planning không khớp.');
  if (project && !intent.project) { intent.project=project; changed=true; }
  if (baseline) {
    const refs=[a.baseline??[]].flat(), pinned=refs.filter(r=>r!=='standard');
    const generic = /^(?:đã lưu|đã duyệt|dự án|dự án đã lưu)$/iu.test(baseline);
    if (pinned.length) {
      if (!generic && !pinned.some(ref=>baseline.includes('@') ? ref===baseline : ref.slice(0,ref.lastIndexOf('@'))===baseline)) {
        stop('Baseline được chỉ định trong hội thoại khác với tham chiếu đã gắn trên node HA trong planning.');
      }
    } else {
      if (!intent.project) stop('Planning chưa gắn phiên bản baseline. Ghi rõ dự án hoặc thêm một dòng Baseline cho node đầu của cặp HA.');
      const available=registry??(typeof localStorage!=='undefined'?listChangeBaselines():[]);
      const matches=available.filter(r=>r.level==='project' && r.scope.project===intent.project && r.scope.vendor===device.vendor &&
        r.scope.model===device.model && r.scope.version===device.version && r.scope.build===device.build && r.scope.hardwareRevision===device.hardwareRevision &&
        (generic || (baseline.includes('@') ? r.id+'@'+r.version===baseline : r.id===baseline)));
      if (matches.length!==1) stop('Cần một phiên bản baseline dự án đã duyệt khớp model và firmware. Ghi rõ Baseline HOST TÊN@PHIÊN-BẢN trong planning.');
      a.baseline=[...refs,matches[0].id+'@'+matches[0].version]; changed=true;
    }
  }
  return changed?JSON.stringify(intent,null,2):source;
}
