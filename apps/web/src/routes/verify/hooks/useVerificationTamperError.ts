import { useEffect, useState } from 'react';
import type { VerificationRequest } from './useVerificationSession';
import { detectTampering } from '@stark-ballot/verification/tamper-detection';
import { omitUndefinedProperties } from '@stark-ballot/validation/definedProperties';
import { buildDetectionReceipt, buildDetectionVote, type VerificationPayload } from '../lib/verification-data';

export function useVerificationTamperError(
  data: VerificationPayload | null,
  beginRequest: () => VerificationRequest,
): string | null {
  const [tamperError, setTamperError] = useState<string | null>(null);
  useEffect(() => {
    const cancelledRef: { current: boolean } = { current: false };

    void (async () => {
      const request = beginRequest();
      const session = request.readSession();
      if (!session) return;
      if (!data) {
        setTamperError(null);
        return;
      }

      const receipt = buildDetectionReceipt(data);
      const vote = buildDetectionVote(data, session);
      if (!data.finalizationId || !receipt || !vote) {
        setTamperError(null);
        return;
      }

      const isCurrent = () => !cancelledRef.current && request.readSession();
      try {
        await detectTampering(receipt, vote, {
          ...omitUndefinedProperties({ expectedTotalVotes: data.totalExpected }),
          ...omitUndefinedProperties({ scenarios: data.scenarioId ? [data.scenarioId] : undefined }),
        });
        if (isCurrent()) {
          setTamperError(null);
        }
      } catch (err) {
        if (isCurrent()) {
          const message = err instanceof Error ? err.message : String(err);
          setTamperError(message);
        }
      }
    })();

    return () => {
      cancelledRef.current = true;
    };
  }, [data, beginRequest]);

  return tamperError;
}
