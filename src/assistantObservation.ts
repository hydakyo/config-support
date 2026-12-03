import { createContext } from 'react';

type ReadResult = string | { next: AssistantObservation } | undefined;

export interface AssistantObservation {
  label: string;
  commands?: readonly string[];
  detail?: string;
  maxLength: number;
  read: (transcript: string) => ReadResult | Promise<ReadResult>;
}

export const AssistantObservationContext = createContext<((capture: AssistantObservation) => void) | undefined>(undefined);
