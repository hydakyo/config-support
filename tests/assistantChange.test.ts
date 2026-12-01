import assert from 'node:assert/strict';
import test from 'node:test';
import { devices } from '../src/catalog.ts';
import { runAssistantChange } from '../src/assistantChange.ts';
import { createChangeBaseline, listChangeBaselines, readChangeBaseline, removeChangeBaseline, saveChangeBaseline } from '../src/assistantChangeRegistry.ts';
import type { DeviceInput } from '../src/model.ts';

function device(os: string): DeviceInput {
  const {model, vendor, version, build, hardwareRevision} = devices.find(entry => entry.os === os)!;
  return {model, vendor, version, build, hardwareRevision, hostname:'EDGE-01'};
}
const forti = device('FortiOS');
const asIs = ['config system global', '    set hostname "EDGE-01"', '    set admintimeout 5',
  '    set timezone "UTC"', '    set admin-https-ssl-versions tlsv1-2', '    set cli-audit-log enable', 'end',
  'config system interface', '    edit "port15"', '        set alias "Data"', '    next', 'end'].join('\n');
const run = (target: string, capture = asIs) => runAssistantChange({device:forti,asIs:capture,target,mode:'brownfield'});
const cli = (result: ReturnType<typeof run>) => result.files.filter(f => f.name.endsWith('.cli')).map(f => f.content);
const blocked = (result: ReturnType<typeof run>) => {
  assert.equal(result.status, 'blocked', JSON.stringify(result)); assert.deepEqual(result.files, []); assert.deepEqual(result.changes, []);
};

test('FortiOS scalar delta restores observed settings, omits unrelated config, includes locations and operating checks', () => {
  const result = run('đổi timeout 10 phút, múi giờ Việt Nam, TLS quản trị 1.2 và 1.3');
  assert.equal(result.status, 'ready', JSON.stringify(result));
  assert.deepEqual(result.changes.map(f => [f.field, f.line]), [['idleMinutes',3],['timezone',4],['tls',5]]);
  const [delta, rollback] = cli(result);
  assert.match(delta,/set admintimeout 10/); assert.match(delta,/set timezone "Asia\/Ho_Chi_Minh"/);
  assert.match(rollback,/set timezone "UTC"/); assert.match(rollback,/set admintimeout 5/); assert.match(rollback,/ssl-versions tlsv1-2\n/);
  assert.doesNotMatch(delta + rollback,/hostname|port15|cli-audit-log/);
  assert.match(result.messages.join(' '),/dòng 6, 8, 10/);
  assert.match(result.files.at(-1)!.content,/As-is dòng 3 = 5 → 10 \(Target · mục\/dòng 1\)/);
  assert.match(result.files[0].content,/sao lưu/);
  assert.equal(run('hostname EDGE-02').status, 'ready');
  assert.equal(run('config system global\n set admintimeout 10\nend').status, 'ready');
});

test('compliance/no-op produce reports only, unknown current and mixed intent fail atomically', () => {
  const result = runAssistantChange({device:forti,mode:'compliance',asIs,target:'timeout 10 phút'});
  assert.equal(result.status,'drift'); assert.equal(result.files.length,1); assert.deepEqual(cli(result),[]);
  assert.equal(run('timeout 5 phút').status,'noop'); assert.deepEqual(cli(run('timeout 5 phút')),[]);
  for (const target of ['timeout 10 phút, sửa luôn BGP', 'timeout 50 phút, timeout 7 phút','đừng đổi timeout 10 phút',
    'DNS chính 10.1.1.1', 'config system global\nset admintimeout 9\nset bogus ignored\nend', 'hostname EDGE-2; end; halt']) blocked(run(target));
  for (const text of ['', asIs.replace('EDGE-01','EDGE-02'),asIs.replace('set admintimeout 5','unset admintimeout'),asIs + '\nnext',
    asIs + '\nconfig system global\nset admintimeout 10\nend', asIs + '\nconfig system ha\nset mode a-p\nend',
    asIs + '\nconfig vdom\nedit root\nnext\nend', asIs + '\n--More--', asIs.replace('set admintimeout 5','set admintimeout 0\nset admintimeout 5')]) blocked(run('timeout 10 phút', text));
  const resultSecret = run('timeout 10 phút', asIs+'\nconfig user local\nedit "op"\nset passwd ENC local-sensitive-marker\nnext\nend');
  blocked(resultSecret); assert.doesNotMatch(JSON.stringify(resultSecret),/local-sensitive-marker/);
});

test('FortiOS DNS/NTP explicitly scoped slots retain siblings, reject missing dependency, overlapping servers and special NTP attributes', () => {
  const source = asIs + '\nconfig system dns\nset primary 192.0.2.1\nset secondary 192.0.2.2\nset protocol cleartext\nend\n' +
    'config system ntp\nset ntpsync enable\nset type custom\nconfig ntpserver\nedit 1\nset server "192.0.2.3"\nnext\nedit 2\nset server "time.example.org"\nnext\nend\nend';
  const result = run('DNS chính 192.0.2.8, NTP phụ ntp.example.org', source);
  assert.equal(result.status, 'ready', JSON.stringify(result));
  const [delta,rollback] = cli(result);
  assert.match(delta,/set primary 192\.0\.2\.8/); assert.match(delta,/edit 2\n\s+set server "ntp.example.org"/);
  assert.match(rollback,/set primary 192\.0\.2\.1/); assert.doesNotMatch(delta+rollback,/set secondary|edit 1|set type/);
  blocked(run('NTP chính 192.0.2.8',source.replace('set type custom\n','')));
  blocked(run('NTP phụ ntp.example.org',source.replace('edit 2\n','edit 2\nset authentication enable\n')));
  const renumber = run('DNS chính 192.0.2.2, DNS phụ 192.0.2.9',source);
  assert.equal(renumber.status,'ready');
  assert.match(cli(renumber)[0], /set secondary 192.0.2.9\n    set primary 192.0.2.2/);
  assert.match(cli(renumber)[1], /set primary 192.0.2.1\n    set secondary 192.0.2.2/);
  blocked(run('DNS chính 192.0.2.2, DNS phụ 192.0.2.1',source));
  blocked(run('DNS chính 192.0.2.2',source)); blocked(run('DNS chính 192.0.2.8',source.replace('cleartext','dot')));
});

test('IOS/IOS XE and NX-OS scoped lines mirror the observed state with platform-native syntax', () => {
  for (const os of ['IOS', 'IOS XE','NX-OS']) {
    const targetDevice = device(os), nx = os === 'NX-OS';
    const source = [nx?'switchname EDGE-01':'hostname EDGE-01',nx?'line console':'line con 0',
      ' exec-timeout 5' + (nx?'':' 0'), '!', nx?'line vty':'line vty 0 15', ' exec-timeout 8' + (nx?'':' 0'),
      ' transport input ssh','end'].join('\n');
    const request = {device:targetDevice,mode:'brownfield' as const,asIs:source,target:'đổi timeout 10 phút'};
    const result = runAssistantChange(request);
    assert.equal(result.status,'ready',JSON.stringify(result)); assert.equal(result.changes.length,2);
    assert.match(cli(result)[0],/^configure terminal\nline console/m); assert.match(cli(result)[1],/exec-timeout 8/);
    assert.doesNotMatch(cli(result).join(''),/hostname|switchname|transport/);
    blocked(runAssistantChange({...request,asIs:'version 99.15.123\n'+source}));
    blocked(runAssistantChange({...request,asIs:source.replace(' exec-timeout 8',' security-other 8')}));
    blocked(runAssistantChange({...request,asIs:source.replace('end','banner motd ^\nhostname EDGE-01\n^\nend')}));
    if (!nx) blocked(runAssistantChange({...request,asIs:source.replace('line vty 0 15','line vty 0 4')}));
  }
});

test('Junos set-format hostname from the global scope, stops on ambiguous groups or partial readback', () => {
  const request = {device:device('Junos OS'),mode:'brownfield' as const,asIs:'set system host-name EDGE-01\nset interfaces ge-0/0/0 description example',target:'hostname EDGE-02'};
  const result = runAssistantChange(request);
  assert.equal(result.status,'ready',JSON.stringify(result));
  assert.deepEqual(cli(result), ['set system host-name EDGE-02\n','set system host-name EDGE-01\n']);
  for (const line of ['set apply-groups my-group','deactivate system host-name','set interfaces foo ACCESS-DENIED','set version 12.1']) blocked(runAssistantChange({...request,asIs:request.asIs+'\n'+line}));
  blocked(runAssistantChange({...request,target:'set system host-name EDGE-02\nset system services ssh'}));
});

test('baseline precedence, locked fields, exact project/release, competing versions and same-level conflicts', () => {
  const create = (id:string, target:string, level:'personal'|'project', locked:string[] = []) => createChangeBaseline({
    device:forti,id,version:'1',level,target,locked,project:level==='project'?'LAB':undefined});
  const lower = create('A','timeout 7 phút','personal'), project = create('B','timeout 9 phút','project',['idleMinutes']);
  const request = {device:forti,asIs,target:'',mode:'brownfield' as const,baselines:[project,lower],project:'LAB'};
  const result = runAssistantChange(request);
  assert.equal(result.status,'ready'); assert.deepEqual(result.changes[0],{field:'idleMinutes',before:'5',after:'9',line:3,source:'B@1'});
  const inherited = runAssistantChange({...request,baselines:[create('Mandatory','timeout 9 phút','personal',['idleMinutes']),project],target:'timeout 8 phút'});
  blocked(inherited); assert.match(inherited.messages[0],/khóa bởi Mandatory@1/);
  blocked(runAssistantChange({...request,target:'timeout 8 phút'})); blocked(runAssistantChange({...request,project:'OTHER'}));
  blocked(runAssistantChange({...request,baselines:[lower,{...lower,version:'2'}]}));
  blocked(runAssistantChange({...request,baselines:[lower,create('D','timeout 11 phút','personal')]}));
  blocked(runAssistantChange({...request,baselines:[{...lower,scope:{...lower.scope,build:'unlisted'}}]}));
  assert.throws(()=>readChangeBaseline({...lower,locked:['dnsPrimary']}));
  assert.throws(()=>readChangeBaseline({...lower,values:{idleMinutes:'7\nexec reboot'}}));
});

test('versioned local registry keeps the approved normalized values, prevents overwrite, handles removal', () => {
  const entries = new Map<string,string>();
  const storage: Storage = {get length(){return entries.size}, key(i){return [...entries.keys()][i]??null},clear(){entries.clear()},
    getItem(k){return entries.get(k)??null}, setItem(k,v){entries.set(k,v)},removeItem(k){entries.delete(k)}};
  const baseline = createChangeBaseline({device:forti,id:'Chuẩn VP',version:'1.2',level:'personal',target:'timeout 7 phút'});
  saveChangeBaseline(baseline,storage); saveChangeBaseline(baseline,storage);
  assert.deepEqual(listChangeBaselines(storage),[baseline]); assert.throws(()=> saveChangeBaseline({...baseline,values:{idleMinutes:'10'}},storage));
  removeChangeBaseline(baseline.id,baseline.version,storage); assert.deepEqual(listChangeBaselines(storage),[]);
});
