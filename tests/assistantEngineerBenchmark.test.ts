import assert from 'node:assert/strict';
import { test } from 'node:test';
import { devices } from '../src/catalog.ts';
import { resolveAssistantDevice } from '../src/assistantIntent.ts';
import { runAssistantDesignTurn } from '../src/assistantEngineer.ts';
import { evaluateWorkspace } from '../src/evaluateWorkspace.ts';
import { emptySwitchBatch } from '../src/switchFleet.ts';

test('all catalog SKUs resolve to the exact vendor, release, build and hardware revision in a fully identified turn', () => {
  for (const device of devices) {
    const text = [device.product, 'firmware ' + device.version, device.build && 'build ' + device.build, device.hardwareRevision].filter(Boolean).join(', ');
    assert.equal(resolveAssistantDevice([text]).entry, device, text);
  }
});

test('a fully specified hostname baseline for one catalog device per OS flows from chat to matching compiled output offline', async () => {
  const samples = devices.filter((device, i, all) => all.findIndex(other => other.os === device.os) === i);
  for (const device of samples) {
    const text = device.product + ' firmware ' + device.version + ' hostname LAB-HQ';
    const workspace = { project: { device: { vendor: '', model: '', version: '', build: '', hostname: '' },
      profile: 'standard', baseline: {}, physical: [], aggregates: [], vlans: [] }, values: {} };
    const result = await runAssistantDesignTurn({ workspace, batch: emptySwitchBatch(), target: 'device', hold: 'turn', text,
      requestMessages: [{ id: 'turn', role: 'user', content: text, createdAt: 0 }], turns: [text], offline: true,
      localOnly: false, progress: { deviceIdentified: false } }, async () => { throw new Error('unexpected provider call'); });
    assert.equal(result.workspace.project.device.model, device.model, text + ' · ' + result.message);
    assert.equal(result.progress.pendingFrom, undefined, result.message);
    const files = evaluateWorkspace(result.workspace).result;
    const emitted = [...files.files.filter(file => file.name.endsWith('.cli')).map(file => file.text), ...files.previewBlocks.map(block => block.cli)];
    assert.ok(emitted.some(cli => cli.includes('LAB-HQ')), text);
  }
});
