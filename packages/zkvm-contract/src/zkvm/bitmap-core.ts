import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { bytesToHex, hexToBytes, utf8ToBytes, concatBytes } from '@noble/hashes/utils.js';

export type BitmapCommitmentKind = 'included' | 'seen';
export interface BitmapLeaf {
  value: boolean;
  nonce: string;
}
export interface BitmapCommitmentContext {
  /** Private per-finalization randomness. Never publish this seed. */
  seed: string;
  kind: BitmapCommitmentKind;
}

const LEAF_TAG = utf8ToBytes('stark-ballot:leaf|v1');
const NONCE_TAG = utf8ToBytes('stark-ballot:bitmap-nonce');
const STATUS_TAG = utf8ToBytes('stark-ballot:bitmap-status');

export function isBitmapHashHex(value: string): boolean {
  return /^(0x)?[0-9a-fA-F]{64}$/.test(value);
}

function hashBytes(value: string): Uint8Array {
  if (!isBitmapHashHex(value)) throw new Error('Expected a 32-byte bitmap hash or seed');
  return hexToBytes(value.replace(/^0x/, ''));
}

function address(kind: BitmapCommitmentKind, index: number): Uint8Array {
  if ((kind !== 'included' && kind !== 'seen') || !Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) {
    throw new Error('Invalid bitmap leaf address');
  }
  const bytes = new Uint8Array(5);
  bytes[0] = kind === 'included' ? 0 : 1;
  new DataView(bytes.buffer).setUint32(1, index, true);
  return bytes;
}

export function createBitmapLeaf(value: boolean, index: number, context: BitmapCommitmentContext): BitmapLeaf {
  if (typeof value !== 'boolean') throw new Error('Invalid bitmap value');
  return {
    value,
    nonce: bytesToHex(hmac(sha256, hashBytes(context.seed), concatBytes(NONCE_TAG, address(context.kind, index)))),
  };
}

export function hashBitmapLeaf(leaf: BitmapLeaf, index: number, kind: BitmapCommitmentKind): string {
  if (typeof leaf.value !== 'boolean') throw new Error('Invalid bitmap leaf value');
  return bytesToHex(
    sha256(
      concatBytes(
        Uint8Array.of(0),
        LEAF_TAG,
        STATUS_TAG,
        address(kind, index),
        Uint8Array.of(leaf.value ? 1 : 0),
        hashBytes(leaf.nonce),
      ),
    ),
  );
}

export function hashBitmapInternalNodeHex(left: string, right: string): string {
  return bytesToHex(sha256(concatBytes(Uint8Array.of(1), hashBytes(left), hashBytes(right))));
}

export function buildBitmapMerkleTreeHexLevels(
  bitmap: readonly boolean[],
  context: BitmapCommitmentContext,
): string[][] {
  // Validate even an empty input; empty trees have no admissible individual proofs.
  hashBytes(context.seed);
  address(context.kind, 0);
  const leaves = bitmap.map((value, index) =>
    hashBitmapLeaf(createBitmapLeaf(value, index, context), index, context.kind),
  );
  const levels = [leaves];
  let current = leaves;
  while (current.length > 1) {
    const next: string[] = [];
    for (let index = 0; index < current.length; index += 2) {
      const left = current[index];
      if (left === undefined) throw new Error('Missing bitmap node');
      const right = current[index + 1];
      next.push(right === undefined ? left : hashBitmapInternalNodeHex(left, right));
    }
    levels.push(next);
    current = next;
  }
  return levels;
}

export function computeBitmapRoot(bitmap: readonly boolean[], context: BitmapCommitmentContext): string {
  const levels = buildBitmapMerkleTreeHexLevels(bitmap, context);
  return `0x${levels.at(-1)?.[0] ?? bytesToHex(sha256(new Uint8Array()))}`;
}
