import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveNetworkWorkOrder } from '../src/assistantNetworkRequest.ts';
import { assistantNetworkHaExample as example,readNetworkIntent } from '../src/assistantNetworkInput.ts';
import { createChangeBaseline, saveChangeBaseline } from '../src/assistantChangeRegistry.ts';
import { runLocalWorkOrder } from '../src/assistantWorkOrder.ts';
import { runAssistantNetwork } from '../src/assistantNetwork.ts';

const request='Cấu hình cặp FortiGate 201G chạy FortiOS 7.6.7, HA Active-Passive. Dùng baseline đã lưu, tạo VLAN và kết nối xuống Core Cisco theo file LLD và IP Planning. Kiểm tra giúp tôi tất cả cấu hình trước khi xuất.';
const source=example+'\nProject BANK-HQ';
const pinned=source.replace('Baseline FW-A standard','Baseline FW-A BANK@1');
const device={vendor:'fortinet',model:'FG-201G',version:'7.6.7',build:'3704',hostname:'FW-A'};
const baseline=createChangeBaseline({device,level:'project',project:'BANK-HQ',id:'BANK',version:'1',target:'timeout 8 phút'});
const workspace={project:{device,profile:'standard',baseline:{},physical:[],aggregates:[],vlans:[]},values:{}};

test('verbatim HA assignment binds a pinned cluster baseline and obeys the lead-node evidence gate',()=>{
  assert.equal(resolveNetworkWorkOrder(pinned,request),pinned);
  const registry=[baseline], selected=resolveNetworkWorkOrder(source,request,registry)!;
  const planned=readNetworkIntent(selected);
  assert.deepEqual(planned.nodes.find(n=>n.hostname==='FW-A')?.baseline,['standard','BANK@1']);
  assert.equal(planned.nodes.find(n=>n.hostname==='FW-B')?.baseline,undefined);
  const output=runAssistantNetwork(selected,undefined,[],registry);
  assert.equal(output.stage,'ha-preparation',output.summary);
  assert.equal(output.ready,false);
  assert.ok(output.stageFiles?.some(f=>f.name==='devices/CORE-A/02-interfaces.cli'));
  assert.ok(!output.stageFiles?.some(f=>f.name.includes('/primary-')));
  assert.equal(resolveNetworkWorkOrder(source,request.replace('tạo VLAN','tạo VLAN 20, 90'),registry),selected);
});
test('one-sentence HA assignment reaches the normal attachment dispatcher and cannot use standard instead of a saved baseline',()=>{
  const data=new Map<string,string>();
  const storage={get length(){return data.size},key(i:number){return [...data.keys()][i]??null},setItem(k:string,v:string){data.set(k,v)},
    getItem(k:string){return data.get(k)??null},removeItem(k:string){data.delete(k)}};
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
  try {
    const output=runLocalWorkOrder(request,[{name:'LLD.txt',text:pinned}],workspace,false);
    assert.deepEqual(output?.files,[]); assert.match(output!.summary,/baseline/i);
    assert.throws(()=>runLocalWorkOrder(request,[{name:'LLD.txt',text:example}],workspace,false),/dự án|baseline/i);
    saveChangeBaseline(baseline);
    const done=runLocalWorkOrder(request,[{name:'LLD.txt',text:source}],workspace,false);
    assert.ok(done?.files.some(f=>f.name==='devices/CORE-A/02-interfaces.cli'));
    assert.ok(!done?.files.some(f=>f.name.includes('/primary-')));
    assert.match(done!.topology!,/BANK@1/);
  } finally {
    if(descriptor) Object.defineProperty(globalThis,'localStorage',descriptor);
    else Reflect.deleteProperty(globalThis,'localStorage');
  }
});
test('rejects conflicting identity, unsupported side requests, missing peer evidence, wrong VLAN or baseline scope',()=>{
  for(const text of [request.replace('201G','200G'),request.replace('7.6.7','7.6.8'),request.replace('Active-Passive','Active-Active'),
    request.replace('đã lưu','OTHER@2'),request.replace('tạo VLAN','tạo VLAN 20,200'),request.replace('Core Cisco','Core Cisco OTHER'),
    request.replace('tạo VLAN','không tạo VLAN'),request+' Bật thêm OSPF.',request.replace('đã lưu','đã lưu, nhưng bỏ bước kiểm tra')]) {
    assert.throws(()=>resolveNetworkWorkOrder(pinned,text),Error,text);
  }
  for(const input of [pinned.replace('C9300-24T','FG-200G'),pinned.replace('Link L2 CORE-A Gi1/0/2 FW-B','Link L2 CORE-A Gi1/0/2 FW-A'),
    pinned.replace(/^IP .+$/gm,''),pinned.replace(/\nHA [^\n]+/,'')]) assert.throws(()=>resolveNetworkWorkOrder(input,request));
  assert.throws(()=>resolveNetworkWorkOrder(source,request,[baseline,{...baseline,version:'2'}]),/phiên bản/);
  assert.throws(()=>resolveNetworkWorkOrder(source,request,[{...baseline,scope:{...baseline.scope,project:'ELSE'}}]),/phiên bản/);
  assert.throws(()=>resolveNetworkWorkOrder(source,request.replace('tạo VLAN','dự án ELSE, tạo VLAN'),[baseline]),/dự án/);
  assert.equal(resolveNetworkWorkOrder(source,'Thêm VLAN 300 tên APP vào link L1'),undefined);
});
