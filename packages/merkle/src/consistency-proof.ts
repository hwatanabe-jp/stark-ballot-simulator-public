/**
 * Bulletin-board consistency proof. A one-to-two-leaf extension carries the raw second commitment.
 *
 * `oldSubtreeHashes` and `appendSubtreeHashes` are optional public diagnostic
 * metadata. The verifier uses `proofNodes` with the expected tree sizes and roots.
 */

/**
 * Consistency proof data structure
 * Contains the minimal set of nodes needed to verify consistency
 */
export interface ConsistencyProof {
  oldSize: number; // Size of the tree at the older state
  newSize: number; // Size of the tree at the newer state
  proofNodes: string[]; // Minimal set of nodes for verification (hex strings)
  oldSubtreeHashes?: string[];
  appendSubtreeHashes?: string[];
}
