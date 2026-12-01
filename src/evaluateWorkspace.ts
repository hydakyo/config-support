import type { WorkspaceDraft } from './draft.ts';
import { generate } from './generate.ts';
import { planLiveInterfaces, resultWithLiveInterfaces } from './liveInterfaceDesign.ts';

export function evaluateWorkspace(workspace: WorkspaceDraft) {
  const baseResult = generate(workspace.project);
  const live = planLiveInterfaces(workspace.project, baseResult, workspace.values);
  return { baseResult, live, resolved: live.project,
    result: resultWithLiveInterfaces(workspace.project, baseResult, live) };
}
