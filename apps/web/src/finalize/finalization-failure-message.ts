import type { FinalizationResource } from '@stark-ballot/api-contract/schemas/finalizations';
import type { UseTranslationResult } from '@stark-ballot/web/hooks/useTranslation';

export function finalizationFailureMessage(
  resource: Extract<FinalizationResource, { status: 'failed' | 'timeout' }>,
  t: UseTranslationResult['t'],
): string {
  if (resource.status === 'timeout') return t('pages.aggregate.errors.timeout');
  return resource.error.code === 'PROVER_CAPACITY_WAIT_TIMEOUT'
    ? t('pages.aggregate.errors.capacityWaitTimeout')
    : resource.error.message;
}
