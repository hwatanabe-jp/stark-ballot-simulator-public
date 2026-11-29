import type { PersistAsyncProverInput } from '../usecases/finalize-async';

export function createProverInputStore() {
  type Input = Parameters<PersistAsyncProverInput>[0];
  const inputs = new Map<string, Input>();
  const persist: PersistAsyncProverInput = (input) => {
    inputs.set(`${input.sessionId}/${input.finalizationId}`, input);
    return Promise.resolve();
  };
  return { inputs, persist };
}
