import { useState } from 'react';
import App, { initialProject } from './App';
import AssistantView from './AssistantView';
import SwitchFleet from './SwitchFleetView';
import { emptySwitchBatch } from './switchFleet';
import type { WorkspaceDraft } from './draft';

export default function Root() {
  const [mode, setMode] = useState<'assistant' | 'single' | 'batch'>('assistant');
  const [workspace, setWorkspace] = useState<WorkspaceDraft>(() => ({ project: structuredClone(initialProject), values: {} }));
  const [batch, setBatch] = useState(emptySwitchBatch);
  if (mode === 'assistant') return <AssistantView workspace={workspace} setWorkspace={setWorkspace} batch={batch} setBatch={setBatch}
    onOpenWizard={() => setMode('single')} onOpenBatch={() => setMode('batch')} />;
  return mode === 'single'
    ? <App workspace={workspace} onWorkspaceChange={setWorkspace} onOpenBatch={() => setMode('batch')} onOpenAssistant={() => setMode('assistant')} />
    : <SwitchFleet batch={batch} setBatch={setBatch} source={workspace} close={() => setMode('single')} onOpenAssistant={() => setMode('assistant')} />;
}
