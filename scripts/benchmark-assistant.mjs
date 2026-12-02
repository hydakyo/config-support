// Runs entirely in Node, with synthetic inputs and no network/provider/device access.
import assert from 'node:assert/strict';
import { devices } from '../src/catalog.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { runLocalConversationTurn, runLocalWorkOrder } from '../src/assistantWorkOrder.ts';
import { resolveAssistantDevice } from '../src/assistantIntent.ts';
import { buildAssistantContext } from '../src/assistantPatch.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { findAdapter } from '../src/platforms/index.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

const workspace = {project:{device:{vendor:'fortinet',model:'FG-201G',version:'7.6.7',build:'3704',hostname:'BENCH-FW'},
  profile:'standard', baseline:{},physical:[],aggregates:[],vlans:[]},values:{}};
const forbidden = async () => { throw Error('Unexpected hosted call on local benchmark'); };
const cli = files => files.filter(f => f.name.endsWith('.cli')).map(f => f.text).join('\n');
const preview = result => evaluateWorkspace(result.workspace).result.previewBlocks.map(b => b.cli).join('\n');
function design(text, bound = false, current = workspace, planner = forbidden) {
  return runAssistantDesignTurn({text, turns:[text], requestMessages:[{id:'q',role:'user',createdAt:0,content:text}],
    workspace:current, batch:emptySwitchBatch(), target:'device', progress:{deviceIdentified:bound},
    hold:'q',localOnly:false,offline:planner === forbidden},planner);
}
function order(text, attachments = [], previousTopology) {
  return runLocalWorkOrder(text,attachments,workspace,false,previousTopology);
}

const metrics = new Map();
const failures = [];
function record(category, ok, name, message = '') {
  const result = metrics.get(category) ?? {passed:0,total:0};
  result.total++;
  if (ok) result.passed++;
  else failures.push({category,name,message});
  metrics.set(category,result);
}
async function scenario(category, name, run) {
  try { await run(); record(category,true,name); }
  catch (error) { record(category,false,name,String(error?.message ?? error).slice(0,220)); }
}
const canonicalKey = d => [d.vendor,d.model,d.version,d.build ?? '',d.hardwareRevision ?? ''].join('|');
const exactQuery = d => [d.vendor,d.model,'firmware',d.version,d.build && 'build ' + d.build,d.hardwareRevision].filter(Boolean).join(' ');
const storedReviews = new Set(['auditSyslog','defaults','vwireConfirmed','azureNicReviewed','ssh','factoryReviewed',
  'routingIntent','dhcpDownloads','ztp','sanIsolatedA','sanActiveA','sanIsolatedB','sanActiveB']);
const expectedFortiFields = ['timezone','idleMinutes','tls','ntpPrimary','ntpSecondary','dnsPrimary','dnsSecondary','dnsTransport',
  'dnsServerHostnames','adminCertName','adminCertHosts','fortianalyzerServer','fortianalyzerSerial','syslogServer','syslogPort','syslogFormat'];
const fieldNames = new Set(), excluded = new Set(), catalogExport = {generated:0,reviewRequired:0,unmet:0};
for (const d of devices) {
  const id = canonicalKey(d), q = exactQuery(d);
  const resolved = resolveAssistantDevice([q]);
  record('catalogIdentity',Boolean(resolved.entry && canonicalKey(resolved.entry) === id),id,resolved.question);
  const firstTerm = /^\d+$/.test(d.model) ? d.vendor + ' ' + d.model : d.model;
  const prompt = ['Tạo baseline',firstTerm,'firmware',d.version,d.build && 'build ' + d.build,d.hardwareRevision,'hostname EDGE-01'].filter(Boolean).join(' ');
  await scenario('catalogBaselineOutcome',id,async () => {
    const result = await design(prompt);
    const generation = evaluateWorkspace(result.workspace).result;
    const targetMatches = canonicalKey(result.workspace.project.device) === id && result.workspace.project.device.hostname === 'EDGE-01';
    const wanted = d.os === 'FortiSwitchOS' ? 'reviewRequired' : 'generated';
    const outcome = !result.progress.pendingFrom && targetMatches && generation.files.some(f => f.name.endsWith('.cli') && f.text.includes('EDGE-01')) ? 'generated' :
      !result.progress.pendingFrom && targetMatches && !cli(generation.files) && generation.issues.some(i => i.path === 'platform.factoryReviewed' && i.pending) ? 'reviewRequired' : 'unmet';
    catalogExport[outcome]++;
    assert.equal(outcome,wanted,result.message);
  });
  const adapter = findAdapter(d);
  const expected = adapter?.fieldsForDevice?.(d) ?? adapter?.fields ?? [];
  const context = buildAssistantContext(workspace,emptySwitchBatch(),'device',q,{hasDeviceTarget:false});
  const defs = context.catalogCandidates.find(c => c.model === d.model && c.hardwareRevision === d.hardwareRevision &&
    c.fieldDefinitionsVersion === d.version)?.fieldDefinitions ?? [];
  for (const f of expected) {
    fieldNames.add(f.key);
    const present = defs.some(item => item.key === f.key);
    if (storedReviews.has(f.key)) { excluded.add(f.key); record('reviewFieldsExcluded',!present,id+'/'+f.key); }
    else record('platformFieldsInContext',present,id+'/'+f.key);
  }
  if (d.fortios) for (const key of expectedFortiFields) record('fortiFieldsInContext',context.baselineFields.some(f=>f.key===key),id+'/'+key);
}

const topology = ['Topology','Node CORE-2 C9300-24T 17.15.6','Node EDGE-2 FG-201G 7.6.7 3704',
  'VLAN 42 OFFICE','VLAN 77 NATIVE','Link L7 CORE-2 Gi1/0/1 EDGE-2 port9 trunk 42,77 77',
  'IP EDGE-2 42 192.0.2.1/24','IP EDGE-2 77 198.51.100.1/24','Path CORE-2 EDGE-2 42'].join('\n');
const services = ['Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-2','Interface port9 192.0.2.2/30','Interface port10 10.42.0.1/24',
  'Static route 7 tới 198.51.100.0/24 qua 192.0.2.1 trên port9','Address OFFICE 10.42.0.0/24','Address APP 198.51.100.23/32',
  'Policy 120 WEB từ port10 OFFICE đến port9 APP dịch vụ HTTPS cho phép NAT bật'].join('\n');
const switchDesign = 'C1000-24T-4G-L 15.2(7)E14, hostname ACC-1, VLAN 40 STAFF, VLAN 50 IOT, cổng 1 access VLAN 40, cổng 2 trunk native VLAN 40 tagged VLAN 50';
const fwHeader = 'FG-201G FortiOS 7.6.7 hostname EDGE-2';
const current = [{name:'running.cfg',text:'config system global\n set hostname "EDGE-2"\n set admintimeout 5\n set timezone "UTC"\nend\nconfig system interface\n edit "port18"\n set alias "Private"\n next\nend'}];
const changed = 'Brownfield '+fwHeader+'\nĐổi timeout 12 phút';
const stored = new Map();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
  get length(){return stored.size;},key(i){return [...stored.keys()][i]??null;},
  setItem(k,v){stored.set(k,v);},getItem(k){return stored.get(k)??null;},removeItem(k){stored.delete(k);}}});
const asserted = (s,res) => assert.match(s,res);
const compiled = (result,expected) => {
  assert.ok(result.progress.deviceIdentified && !result.progress.pendingFrom,result.message);
  asserted(cli(evaluateWorkspace(result.workspace).result.files) + '\n' + preview(result),expected);
};
const tasks = [
  ['FortiOS timeout',async()=>compiled(await design('Tạo baseline FortiGate 201G FortiOS 7.6.7 hostname EDGE-2 timeout 12 phút'), /set admintimeout 12/)],
  ['FortiOS routed VLAN',async()=>compiled(await design('FG-201G FortiOS 7.6.7 hostname EDGE-2, VLAN 42 OFFICE trên port19 IP 192.0.2.1/24'), /set vlanid 42[\s\S]*set ip 192.0.2.1 255.255.255.0/)],
  ['Access and trunk draft',async()=>compiled(await design(switchDesign), /switchport trunk native vlan 40/)],
  ['LACP switch draft',async()=>compiled(await design('C1000-24T-4G-L 15.2(7)E14 hostname ACC-1, VLAN 40 STAFF, LACP 1 active cổng 1-2 access VLAN 40'), /channel-group 1 mode active/)],
  ['Switch edit preserves previous membership',async()=>{
    const first=await design(switchDesign), next=await design('Thêm VLAN 90 tên LAB',true,first.workspace);
    compiled(next,/name LAB/); asserted(preview(next),/switchport access vlan 40/); asserted(preview(next),/switchport trunk native vlan 40/);
  }],
  ['Brownfield exact delta and inverse',()=>{
    const result=order(changed,current), cmds=cli(result.files);
    assert.deepEqual(result.files.filter(f=>f.name.endsWith('.cli')).map(f=>f.text.trim()),
      ['config system global\n    set admintimeout 12\nend','config system global\n    set admintimeout 5\nend']);
    assert.doesNotMatch(cmds,/hostname|interface|alias/);
    asserted(result.files.find(f=>/Validation/.test(f.name)).text,/As-is dòng 3/);
  }],
  ['Compliance reports drift only',()=>{
    const r=order(changed.replace('Brownfield','Compliance'),current);
    assert.equal(cli(r.files),''); asserted(r.files.find(f=>/Report/.test(f.name)).text,/5 → 12/);
  }],
  ['Idempotent delta',()=>{
    const r=order(changed.replace('12 phút','5 phút'),current);
    assert.equal(cli(r.files),''); asserted(r.summary,/đã khớp/);
  }],
  ['New baseline from a target attachment',()=>{
    const r=order('Thiết bị mới '+fwHeader,[{name:'baseline.cfg',text:'config system global\nset admintimeout 14\nend'}]);
    asserted(cli(r.files),/set hostname "EDGE-2"/); asserted(cli(r.files),/set admintimeout 14/);
  }],
  ['Save and reuse versioned project baseline',()=>{
    order('Lưu baseline OFFICE@2 [project]\nDự án DEMO\n'+fwHeader+'\nTimeout 7 phút');
    const r=order('Brownfield '+fwHeader+'\nDự án DEMO\nDùng baseline OFFICE@2',current);
    asserted(cli(r.files),/set admintimeout 7/); asserted(r.files.find(f=>/Report/.test(f.name)).text,/OFFICE@2/);
  }],
  ['Change supersedes attached baseline',()=>{
    const r=order(changed,[...current,{name:'baseline.cfg',text:'config system global\nset admintimeout 14\nset timezone "Asia/Ho_Chi_Minh"\nend'}]);
    asserted(cli(r.files),/set admintimeout 12/); assert.doesNotMatch(cli(r.files),/set admintimeout 14/);
    asserted(cli(r.files),/set timezone "Asia\/Ho_Chi_Minh"/);
  }],
  ['Migrate an observed console setting',()=>{
    const request='Migration\nNguồn C9300-24T 17.15.6 hostname OLD-CORE\nĐích C9300-24T 17.15.6 hostname NEW-CORE\nChuyển timeout console';
    const state=(host,n)=>'hostname '+host+'\nline con 0\n exec-timeout '+n+' 0\nend';
    const r=order(request,[{name:'source.cfg',text:state('OLD-CORE',6)},{name:'destination.cfg',text:state('NEW-CORE',4)}]);
    asserted(r.files.find(f=>f.name.endsWith('delta.cli')).text,/exec-timeout 6 0/);
    asserted(r.files.find(f=>f.name.endsWith('rollback.cli')).text,/exec-timeout 4 0/);
    asserted(r.files.find(f=>f.name.includes('mapping')).text,/OLD-CORE dòng 3/);
  }],
  ['Conversational greenfield project request',()=>{
    const r=order('Cấu hình giúp tôi chiếc FG-201G mới chạy FortiOS 7.6.7, đặt tên EDGE-3, dùng baseline OFFICE@2, dự án DEMO, đổi timeout lên 12 phút.');
    asserted(cli(r.files),/set hostname "EDGE-3"/);asserted(cli(r.files),/set admintimeout 12/);
  }],
  ['FortiOS static route + policy + source NAT',()=>{
    const r=order(services); const cmds=cli(r.files);
    asserted(cmds,/set dst 198.51.100.0 255.255.255.0/); asserted(cmds,/set srcintf "port10"/); asserted(cmds,/set nat enable/);
  }],
  ['OSPFv2 explicit greenfield SVI',()=>{
    const text='Thiết bị mới C9300-24T 17.15.6 hostname CORE-4, cấu hình OSPF process 10 area 0 trên VLAN 41 192.0.2.1/24, router-id 198.51.100.41.';
    const r=order(text); asserted(cli(r.files),/router ospf 10/); asserted(cli(r.files),/network 192.0.2.1 0.0.0.0 area 0/);
  }],
  ['Direct IPv4 eBGP pair',()=>{
    const text='Thiết bị mới FG-201G FortiOS 7.6.7 hostname EDGE-4, tạo BGP local AS 64514 và neighbor 192.0.2.2 remote AS 64515, router-id 192.0.2.1, trên port9 192.0.2.1/30 VRF 0.';
    const r=order(text); asserted(cli(r.files),/set as 64514/); asserted(cli(r.files),/set remote-as 64515/);
    asserted(cli(r.files),/edit "192.0.2.2"/); asserted(cli(r.files),/set interface "port9"/);
  }],
  ['SD-WAN explicit member preference',()=>{
    const text=['Thiết bị mới '+fwHeader, 'SD-WAN zone WAN',
      'SD-WAN member 1 port9 192.0.2.2/30 gateway 192.0.2.1',
      'SD-WAN member 2 port10 198.51.100.2/30 gateway 198.51.100.1',
      'SD-WAN address OFFICE 10.42.0.0/24','SD-WAN address ERP 203.0.113.55/32',
      'SD-WAN rule 7 ERP-PREFERRED từ OFFICE đến ERP ưu tiên 2,1'].join('\n');
    const generated = cli(order(text).files); asserted(generated,/set priority-members 2 1/); asserted(generated,/set interface "port10"/);
  }],
  ['IKEv2 reviewed template without secrets',()=>{
    const text=['Thiết bị mới '+fwHeader,'VPN IKEv2 HQ-BR trên port9 local 192.0.2.2/30 peer 198.51.100.2',
      'Phase1 aes256-sha256 DH 19','Phase2 HQ-BR-DATA aes256-sha256 PFS 19 từ 10.21.0.0/24 đến 10.31.0.0/24'].join('\n');
    const r=order(text); const template=r.files.find(f=>f.name.includes('template'));
    asserted(template.text,/set dst-subnet 10.31.0.0 255.255.255.0/); assert.doesNotMatch(template.text,/^\s*set psksecret/m);
    assert.doesNotMatch(cli(r.files),/set ike-version 2/);
  }],
  ['Mixed-vendor trunk + L3',()=>{
    const r=order(topology);
    asserted(cli(r.files),/allowed vlan 42,77/); asserted(cli(r.files),/set vlanid 42/);
    asserted(r.files.find(f=>/Verification/.test(f.name)).text,/CORE-2 → EDGE-2 qua L7/);
  }],
  ['Follow-up preserves mixed-vendor trunk',()=>{
    const r=order('Thêm VLAN 100 tên LAB vào link L7',[],topology);
    asserted(cli(r.files),/allowed vlan 42,77,100/); asserted(cli(r.files),/set vlanid 42/);
  }],
];
for (const [name,task] of tasks) await scenario('offlineWorkflows',name,task);
const negatives = [
  ['Ambiguous SKU',async()=>{ const r=await design('Tạo baseline FortiGate hostname EDGE-2'); assert.ok(r.progress.pendingFrom);assert.equal(r.workspace,workspace); }],
  ['Unsupplied firmware selection',async()=>{ const r=await design('Tạo baseline FG-201G hostname EDGE-2'); assert.ok(r.progress.pendingFrom);assert.equal(r.workspace,workspace); }],
  ['Unsupported clause cannot yield partial switch config',async()=>{const r=await design(switchDesign+', thêm OSPF'); assert.equal(r.workspace,workspace); assert.ok(r.progress.pendingFrom);}],
  ['Unknown SKU does not fallback to bound device',async()=>{const r=await design('FG-9999Z hostname OTHER',true); assert.equal(r.workspace,workspace);assert.ok(r.progress.pendingFrom);}],
  ['Brownfield requires evidence',()=>{assert.throws(()=>order(changed),/running-config|hiện trạng/i);}],
  ['Wrong evidence hostname',()=>{assert.deepEqual(order(changed,[{name:'running.cfg',text:current[0].text.replace('EDGE-2','OTHER')}]).files,[]);}],
  ['Secret not echoed or exported',()=>{const r=order(changed,[{name:'running.cfg',text:current[0].text+'\nset password sensitive-marker'}]);assert.deepEqual(r.files,[]);assert.doesNotMatch(JSON.stringify(r),/sensitive-marker/);}],
  ['Mixed/unknown intent',()=>{assert.deepEqual(order(changed+', đổi BGP',current).files,[]);}],
  ['Mismatched link endpoint',()=>{assert.deepEqual(order(topology.replace('Gi1/0/1','Gi1/0/999')).files,[]);}],
  ['Mismatched L3 addressing',()=>{assert.deepEqual(order(topology+'\nIP CORE-2 42 192.0.2.1/24').files,[]);}],
  ['Unknown observed subnet for route',()=>{assert.throws(()=>order(services.replace('qua 192.0.2.1','qua 203.0.113.1')));}],
  ['Shared HA CLI held without observed primary',()=>{
    const r=order(topology+'\nNode EDGE-3 FG-201G 7.6.7 3704\nLink L8 CORE-2 Gi1/0/2 EDGE-3 port9 trunk 42,77 77\nHA EDGE-2 EDGE-3 DC 42 ha port16 on\nBaseline EDGE-2 standard');
    assert.ok(r.files.length); assert.doesNotMatch(r.files.map(f=>f.name).join('\n'),/primary-|shared.*\.cli/);
  }],
  ['Reserved scope block',()=>{assert.deepEqual(order(changed,[{name:'running.cfg',text:current[0].text+'\nconfig system ha\nset mode a-p\nend'}]).files,[]);}],
];
for (const [name,task] of negatives) await scenario('safetyOutcomes',name,task);
const mockPrompt = 'Gán dữ liệu cho PORT19 với 10.2.0.1 mask 255.255.255.0';
const hosted = (port,cidr) => async()=>({workspacePatch:{physical:[{port,alias:'',cidr}]},message:'Đã lập thiết kế.',assumptions:[],clarifications:[]});
for (const [name,port,ip,positive] of [['Normalize explicit mask and port','PORT19','10.2.0.1 255.255.255.0',true],
  ['Invented port','port99','10.2.0.1/24',false],['Invented IP','port19','10.2.0.9/24',false]]) {
  await scenario('hostedPlannerFixture',name,async()=>{
    const r=await design(mockPrompt,true,workspace,hosted(port,ip));
    if (positive) compiled(r,/set ip 10.2.0.1 255.255.255.0/);
    else {assert.ok(r.progress.pendingFrom); assert.equal(r.workspace,workspace);}
  });
}

// Product coverage probes. A correct refusal is still an unfinished automation goal here.
// These concrete roadmap requests remain in the denominator even on future releases.
const roadmap = [
 ['OSPF adjacency','Trên C9300-24T 17.15.6 hostname CORE-X, cấu hình OSPF process 2 area 0 trên VLAN 100 192.0.2.1/24, router-id 198.51.100.1.',/router ospf 2/i],
 ['BGP IPv4 peer','FG-201G FortiOS 7.6.7 hostname EDGE-2, tạo BGP local AS 64512 và neighbor 192.0.2.2 remote AS 64513, router-id 192.0.2.1.',/config router bgp/i],
 ['Free-form single SD-WAN member','FG-201G FortiOS 7.6.7 hostname EDGE-2, cấu hình SD-WAN zone WAN, member 1 port19 gateway 192.0.2.1.',/config system sdwan/i],
 ['VXLAN VNI','N9K-C93180YC-FX3 10.4(3)F hostname LEAF-1, cấu hình VLAN 200 VNI 10200 cho VXLAN.',/vn-segment 10200/i],
];
let roadmapCompleted=0;
let roadmapPreviewed=0;
const roadmapResults = [];
const followups = {
  'OSPF adjacency': ['Xác nhận đây là thiết bị mới.', /router ospf 2[\s\S]*router-id 198\.51\.100\.1/],
  'BGP IPv4 peer': ['Thiết bị mới, trên port9 192.0.2.1/24 VRF 0', /edit "192\.0\.2\.2"\s+set remote-as 64513\s+set interface "port9"/],
  'Free-form single SD-WAN member': ['Xác nhận thiết bị mới, IP local 192.0.2.2/30.', /edit 1\s+set interface "port19"\s+set zone "WAN"\s+set gateway 192\.0\.2\.1/],
};
// Measure the completed conversation separately so the original first-turn denominator stays comparable.
for (const [name, text] of roadmap) {
  const followup = followups[name];
  if (!followup) continue;
  await scenario('clarifiedRoadmapJobs', name, async () => {
    const first = runLocalConversationTurn(text, [], workspace, false);
    assert.ok(first?.routingReview);
    assert.ok(!cli(first.files));
    const next = runLocalConversationTurn(followup[0], [], workspace, false, first);
    assert.match(cli(next.files), followup[1]);
  });
}
for(const [name,text,expected] of roadmap) {
  let completed = false, review = false, previewed = false;
  try {
    const orderResult = order(text);
    if (orderResult) {
      completed = expected.test(cli(orderResult.files));
      review = orderResult.files.some(f => /review/i.test(f.name) && expected.test(f.text));
      previewed = expected.test(cli(orderResult.previewFiles ?? []));
    }
    else {
      const r = await design(text);
      completed = !r.progress.pendingFrom && expected.test(cli(evaluateWorkspace(r.workspace).result.files));
      previewed = !r.progress.pendingFrom && expected.test(preview(r));
    }
  } catch { /* A clarification or unsupported intent does not fulfil this configuration request. */ }
  roadmapResults.push({name,completed,previewed,review});
  if (completed) roadmapCompleted++;
  if (completed || previewed) roadmapPreviewed++;
}
console.log(JSON.stringify({metrics:Object.fromEntries(metrics),catalogBaselineExport:catalogExport,
  distinctAdapterPlatformFieldNames:fieldNames.size,excludedAdapterFieldNames:[...excluded].sort(),
  roadmap:{completed:roadmapCompleted,cliAvailable:roadmapPreviewed,total:roadmap.length,cases:roadmapResults},
  provider:'fixture only; no live call',hardware:'none',failures},null,2));
if(failures.length) process.exitCode=1;
