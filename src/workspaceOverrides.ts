import { createContext } from 'react';

export const WorkspaceOverridesContext = createContext<{
  fields: ReadonlySet<string>;
  reset: (path: string) => void;
} | undefined>(undefined);
