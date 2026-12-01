import { createContext, useContext, useState, type Dispatch, type SetStateAction } from 'react';

export type InterfaceEditor = 'switch-rows' | 'fortigate-rows' | 'panos-rows' | 'routed-rows' | 'gaia-cluster-rows' | 'srx-cluster-rows' | 'san-aliases' | 'san-zone' |
  'switch-table' | 'fortigate-table' | 'san-alias-table';

export type InterfaceEntryValues = Partial<Record<InterfaceEditor, unknown>>;
export const InterfaceEntryContext = createContext<{
  values: InterfaceEntryValues;
  update: (editor: InterfaceEditor, update: (current: unknown) => unknown) => void;
} | undefined>(undefined);

export function useInterfaceEntry<T>(editor: InterfaceEditor, initial: () => T) {
  const session = useContext(InterfaceEntryContext);
  const [fallback, setFallback] = useState(initial);
  const setValue: Dispatch<SetStateAction<T>> = (action) => {
    if (!session) return setFallback(action);
    session.update(editor, (current) => typeof action === 'function'
      ? (action as (value: T) => T)((current as T | undefined) ?? fallback)
      : action);
  };
  return [(session?.values[editor] as T | undefined) ?? fallback, setValue] as const;
}
