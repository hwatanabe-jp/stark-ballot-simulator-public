import { expect, it } from 'vitest';
import { t } from '@stark-ballot/web/i18n';
import { en } from '@stark-ballot/web/i18n/translations/en';
import { resolveVerificationPagePresentation } from './verification-presentation';

it('attributes a tally exclusion to the voter only with an authenticated personal exclusion', () => {
  const messages = en.pages.verify.resultSummary;
  const cases = [
    [1, 0, 'pages.verify.stepsCard.notes.myVoteIncluded.notPresented', messages.userVoteMissingSub],
    [0, 1, 'pages.verify.stepsCard.notes.myVoteIncluded.presentedButInvalid', messages.userVoteInvalidSub],
    [1, 1, 'pages.verify.stepsCard.notes.myVoteIncluded.excluded', messages.userVoteExcludedSub],
    [1, 0, undefined, messages.userVoteProofFailedSub],
    [0, 1, undefined, messages.userVoteProofFailedSub],
    [1, 1, undefined, messages.userVoteProofFailedSub],
    [1, 0, 'pages.verify.stepsCard.notes.myVoteIncluded.proofUnavailable', messages.userVoteProofFailedSub],
  ] as const;

  for (const [missingSlots, invalidPresentedSlots, noteKey, subMessage] of cases) {
    const { summary } = resolveVerificationPagePresentation({
      data: {
        missingSlots,
        invalidPresentedSlots,
        excludedSlots: missingSlots + invalidPresentedSlots,
        verificationChecks: [
          { id: 'counted_missing_indices_zero', status: 'failed', evidence: 'zk', inputs: [] },
          { id: 'counted_my_vote_included', status: 'failed', evidence: 'zk', inputs: [], ...(noteKey && { noteKey }) },
        ],
      },
      starkStep: { status: 'success' },
      sthSourcesConfigured: false,
      verificationStarted: true,
      sequenceComplete: true,
      t: (key) => t('en', key),
    });
    expect(summary).toMatchObject({ status: 'failed', message: messages.userVoteExcludedMain, subMessage });
  }
});
