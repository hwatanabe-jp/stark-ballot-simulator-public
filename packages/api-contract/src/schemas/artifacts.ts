import { s, type Infer } from '@stark-ballot/validation/schema';
import {
  apiResponseSchema,
  finalizationIdSchema,
  hex32Schema,
  nonNegativeIntegerQuerySchema,
  publicObject,
  sessionIdSchema,
} from './primitives';

const BITMAP_KIND_VALUES = ['included', 'seen'] as const;

const bitmapKindSchema = s.enum(BITMAP_KIND_VALUES);
export type BitmapKind = Infer<typeof bitmapKindSchema>;

export const FinalizationArtifactParamsSchema = publicObject({
  sessionId: sessionIdSchema,
  finalizationId: finalizationIdSchema,
});

export const CurrentFinalizationBitmapProofParamsSchema = publicObject({
  sessionId: sessionIdSchema,
  kind: bitmapKindSchema,
  voteIndex: nonNegativeIntegerQuerySchema,
});

export const CurrentFinalizationInputCommitmentParamsSchema = publicObject({
  sessionId: sessionIdSchema,
});

export const BitmapProofResponseSchema = apiResponseSchema(
  publicObject({
    leaf: publicObject({ value: s.boolean(), nonce: hex32Schema }),
    auditPath: s.array(
      publicObject({
        hash: hex32Schema,
        position: s.enum(['left', 'right']),
      }),
    ),
  }),
);
export type BitmapProofResponse = Infer<typeof BitmapProofResponseSchema>;

export const InputCommitmentResponseSchema = apiResponseSchema(
  publicObject({
    inputCommitment: hex32Schema,
  }),
);
export type InputCommitmentResponse = Infer<typeof InputCommitmentResponseSchema>;
