import { useState } from 'react';
import App, { initialProject } from './App';
import SwitchFleet from './SwitchFleetView';
import { emptySwitchBatch } from './switchFleet';
import type { WorkspaceDraft } from './draft';

export default function Root() {
  const [mode, setMode] = useState<'single' | 'batch'>('single');
  const [workspace, setWorkspace] = useState<WorkspaceDraft>(() => ({ project: structuredClone(initialProject), values: {} }));
  const [batch, setBatch] = useState(emptySwitchBatch);
  return mode === 'single'
    ? <App workspace={workspace} onWorkspaceChange={setWorkspace} onOpenBatch={() => setMode('batch')} />
    : <SwitchFleet batch={batch} setBatch={setBatch} source={workspace} close={() => setMode('single')} />;
}
