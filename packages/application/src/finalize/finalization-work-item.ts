import type {
  FinalizationId,
  FinalizationScenarioContext,
} from '@stark-ballot/application/finalize/finalization-types';
import type { SessionId } from '@stark-ballot/domain/types/identifiers';

export type FinalizationScenarioCode = `S${0 | 1 | 2 | 3 | 4 | 5}`;

export type FinalizationWorkItem = {
  inputSource: 's3';
  sessionId: SessionId;
  finalizationId: FinalizationId;
  queuedAtMs: number;
  expectedImageId: string;
  scenarios: FinalizationScenarioCode[];
  simulateTampering: boolean;
  scenarioContext: FinalizationScenarioContext;
};

export function createFinalizationWorkItem(input: FinalizationWorkItem): FinalizationWorkItem {
  return {
    ...input,
    scenarios: [...input.scenarios],
  };
}
