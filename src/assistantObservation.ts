import { createContext } from 'react';

export interface AssistantObservation {
  label: string;
  maxLength: number;
  read: (transcript: string) => string | undefined;
}

export const AssistantObservationContext = createContext<((capture: AssistantObservation) => void) | undefined>(undefined);
