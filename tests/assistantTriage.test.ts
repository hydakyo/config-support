import test from 'node:test';
import assert from 'node:assert/strict';
import { triageAssistantWorkOrder as triage } from '../src/assistantTriage.ts';

test('Vietnamese one-liner with a saved baseline becomes a complete, locally scoped work order',()=>{
  const result=triage('Cấu hình giúp tôi chiếc FG-201G mới chạy FortiOS 7.6.7, đặt tên FW-HQ, dùng baseline BANK@2, thuộc dự án DC, đổi timeout lên 10 phút và NTP chính thành ntp.dc.local.');
  assert.equal(result,'Thiết bị mới FG-201G 7.6.7 build 3704 hostname FW-HQ\nDự án DC\nDùng baseline BANK@2\ntimeout 10 phút\nNTP chính ntp.dc.local');
});
test('explicit current config and compliance stay a read-only request, with hostname supplied by the capture',()=>{
  const text='Đối chiếu FortiGate 201G chạy FortiOS 7.6.7, theo file running-config đính kèm, dùng baseline dự án, dự án DC';
  assert.match(triage(text,[{name:'running-config.txt'}])!,/^Compliance FG-201G 7.6.7 build 3704\nDự án DC\nDùng baseline dự án$/);
  assert.equal(triage('FG-201G đang vận hành chạy FortiOS 7.6.7 hostname FW-X, đặt tên FW-NEW'), 'Brownfield FG-201G 7.6.7 build 3704 hostname FW-X\nhostname FW-NEW');
});
test('triage never consumes irrelevant or contradictory clauses',()=>{
  const base='FG-201G mới chạy FortiOS 7.6.7 hostname FW-X';
  for(const text of [base+', đừng đổi hostname',base+', chỉ khi uplink còn kết nối',base+', OSPF area 0',base+', hostname hiện tại OTHER',
    'FG-999Z mới chạy FortiOS 7.6.7 hostname FW-X, timeout 10 phút','FG-201G mới hostname FW-X, timeout 10 phút',
    'FG-201G mới chạy FortiOS 7.6.7 nếu failover hostname FW-X, timeout 10 phút']) assert.equal(triage(text),undefined,text);
  assert.equal(triage(base+', timeout 10 phút',[{name:'running-config.txt'}]),undefined);
});
