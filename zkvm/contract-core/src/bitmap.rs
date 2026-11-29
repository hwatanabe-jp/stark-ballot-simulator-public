use crate::inclusion_proof::compute_merkle_root;
use alloc::vec;
use alloc::vec::Vec;
use risc0_zkvm::sha::{Impl, Sha256};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BitmapKind {
    Included,
    Seen,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BitmapLeaf {
    pub value: bool,
    pub nonce: [u8; 32],
}
fn digest(bytes: &[u8]) -> [u8; 32] {
    let mut result = [0u8; 32];
    result.copy_from_slice(Impl::hash_bytes(bytes).as_bytes());
    result
}
fn address(kind: BitmapKind, index: usize) -> [u8; 5] {
    let mut bytes = [0u8; 5];
    bytes[0] = match kind {
        BitmapKind::Included => 0,
        BitmapKind::Seen => 1,
    };
    bytes[1..].copy_from_slice(
        &u32::try_from(index)
            .expect("bitmap index exceeds u32")
            .to_le_bytes(),
    );
    bytes
}
/// RFC 2104 HMAC-SHA256 with the fixed 32-byte private seed.
fn nonce(seed: &[u8; 32], kind: BitmapKind, index: usize) -> [u8; 32] {
    let mut inner = vec![0x36u8; 64];
    let mut outer = vec![0x5cu8; 64];
    for i in 0..32 {
        inner[i] ^= seed[i];
        outer[i] ^= seed[i];
    }
    inner.extend_from_slice(b"stark-ballot:bitmap-nonce");
    inner.extend_from_slice(&address(kind, index));
    outer.extend_from_slice(&digest(&inner));
    digest(&outer)
}
pub fn bitmap_leaf(value: bool, seed: &[u8; 32], kind: BitmapKind, index: usize) -> BitmapLeaf {
    BitmapLeaf {
        value,
        nonce: nonce(seed, kind, index),
    }
}
pub fn hash_bitmap_leaf(leaf: &BitmapLeaf, kind: BitmapKind, index: usize) -> [u8; 32] {
    let mut payload = Vec::from(b"\x00stark-ballot:leaf|v1stark-ballot:bitmap-status".as_slice());
    payload.extend_from_slice(&address(kind, index));
    payload.push(u8::from(leaf.value));
    payload.extend_from_slice(&leaf.nonce);
    digest(&payload)
}
fn leaves(bitmap: &[bool], seed: &[u8; 32], kind: BitmapKind) -> Vec<[u8; 32]> {
    bitmap
        .iter()
        .enumerate()
        .map(|(index, value)| {
            hash_bitmap_leaf(&bitmap_leaf(*value, seed, kind, index), kind, index)
        })
        .collect()
}
pub fn compute_bitmap_merkle_root(bitmap: &[bool], seed: &[u8; 32], kind: BitmapKind) -> [u8; 32] {
    compute_merkle_root(&leaves(bitmap, seed, kind))
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::inclusion_proof::hash_internal;
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub enum BitmapAuditPathPosition {
        Left,
        Right,
    }
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub struct BitmapAuditPathNode {
        pub hash: [u8; 32],
        pub position: BitmapAuditPathPosition,
    }
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub struct BitmapMerkleProof {
        pub leaf: BitmapLeaf,
        pub audit_path: Vec<BitmapAuditPathNode>,
        pub leaf_index: usize,
        pub bit_index: usize,
    }
    pub fn generate_bitmap_merkle_proof(
        bitmap: &[bool],
        bit_index: usize,
        seed: &[u8; 32],
        kind: BitmapKind,
    ) -> Option<BitmapMerkleProof> {
        let value = *bitmap.get(bit_index)?;
        let mut level = leaves(bitmap, seed, kind);
        let mut index = bit_index;
        let mut audit_path = Vec::new();
        while level.len() > 1 {
            let sibling = if index.is_multiple_of(2) {
                index + 1
            } else {
                index - 1
            };
            if let Some(hash) = level.get(sibling) {
                audit_path.push(BitmapAuditPathNode {
                    hash: *hash,
                    position: if index.is_multiple_of(2) {
                        BitmapAuditPathPosition::Right
                    } else {
                        BitmapAuditPathPosition::Left
                    },
                });
            }
            level = level
                .chunks(2)
                .map(|pair| {
                    if pair.len() == 2 {
                        hash_internal(&pair[0], &pair[1])
                    } else {
                        pair[0]
                    }
                })
                .collect();
            index /= 2;
        }
        Some(BitmapMerkleProof {
            leaf: bitmap_leaf(value, seed, kind, bit_index),
            audit_path,
            leaf_index: bit_index,
            bit_index,
        })
    }

    use crate::{
        CURRENT_METHOD_VERSION, INPUT_COMMITMENT_FORMAT_VERSION,
        MAX_GUEST_MERKLE_PATH_NODES_PER_RECORD, MAX_GUEST_SERIALIZED_INPUT_BYTES,
        MAX_GUEST_TOTAL_EXPECTED, MAX_GUEST_TOTAL_PATH_NODES, MAX_GUEST_TREE_SIZE,
        MAX_GUEST_VOTE_COUNT, VERIFIED_TALLY_WIDTH,
    };
    use alloc::string::String;
    use alloc::vec::Vec;
    use serde::Deserialize;

    mod formal_vector_test_support {
        include!("formal_vector_test_support.rs");
    }
    use formal_vector_test_support::{
        admit_current_formal_vector, assert_formal_vector_bounds, FormalVectorEnvelope,
    };

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FormalBitmapCase {
        #[serde(rename = "name")]
        _name: String,
        bit_length: usize,
        true_indices: Vec<usize>,
        probes: Vec<FormalBitmapProbe>,
        commitments: Vec<FormalBitmapCommitment>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FormalBitmapProbe {
        bit_index: usize,
        expected_value: bool,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FormalBitmapCommitment {
        kind: String,
        seed: String,
        leaf_count: usize,
        root: String,
        proofs: Vec<FormalBitmapProof>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FormalBitmapProof {
        bit_index: usize,
        leaf_index: usize,
        value: bool,
        nonce: String,
        leaf_preimage_hex: String,
        leaf_hash: String,
        audit_path: Vec<BitmapTsGoldenAuditNode>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct BitmapTsGoldenVectors {
        envelope_type: String,
        generated_by: String,
        cases: Vec<BitmapTsGoldenCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct BitmapTsGoldenCase {
        seed: String,
        kind: String,
        name: String,
        bit_length: usize,
        true_indices: Vec<usize>,
        probes: Vec<usize>,
        root: String,
        proofs: Vec<BitmapTsGoldenProof>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct BitmapTsGoldenProof {
        leaf: GoldenLeaf,
        audit_path: Vec<BitmapTsGoldenAuditNode>,
        leaf_index: usize,
        bit_index: usize,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct BitmapTsGoldenAuditNode {
        hash: String,
        position: String,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct GoldenLeaf {
        value: bool,
        nonce: String,
    }

    fn formal_bitmap(case: &FormalBitmapCase) -> Vec<bool> {
        let mut bitmap = vec![false; case.bit_length];
        for index in &case.true_indices {
            bitmap[*index] = true;
        }
        bitmap
    }

    fn ts_golden_bitmap(case: &BitmapTsGoldenCase) -> Vec<bool> {
        let mut bitmap = vec![false; case.bit_length];
        for index in &case.true_indices {
            bitmap[*index] = true;
        }
        bitmap
    }

    fn decode_hex_32(value: &str) -> [u8; 32] {
        let normalized = value.strip_prefix("0x").unwrap_or(value);
        let bytes = hex::decode(normalized).expect("fixture hex should decode");
        assert_eq!(bytes.len(), 32, "fixture hex should be 32 bytes");
        let mut result = [0u8; 32];
        result.copy_from_slice(&bytes);
        result
    }

    fn expected_position(value: &str) -> BitmapAuditPathPosition {
        match value {
            "left" => BitmapAuditPathPosition::Left,
            "right" => BitmapAuditPathPosition::Right,
            other => panic!("unexpected bitmap proof position: {other}"),
        }
    }

    #[test]
    fn empty_bitmap_roots_match_rfc6962() {
        for kind in [BitmapKind::Included, BitmapKind::Seen] {
            assert_eq!(
                hex::encode(compute_bitmap_merkle_root(&[], &[0; 32], kind)),
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
            );
        }
    }

    #[test]
    fn formal_individual_bitmap_commitments_match_lean() {
        let envelope: FormalVectorEnvelope<FormalBitmapCase> = admit_current_formal_vector(
            include_str!("../../../docs/formal/generated-vectors/bitmap-cases.json"),
            "bitmap-cases",
        )
        .expect("current formal bitmap vectors should admit");
        assert_formal_vector_bounds(&envelope.modeled_bounds, MAX_GUEST_TREE_SIZE);
        for case in envelope.payload {
            let bitmap = formal_bitmap(&case);
            assert_eq!(
                case.commitments.len(),
                if bitmap.is_empty() { 0 } else { 2 }
            );
            if bitmap.is_empty() {
                assert!(generate_bitmap_merkle_proof(
                    &bitmap,
                    0,
                    &[0x42; 32],
                    BitmapKind::Included
                )
                .is_none());
            }
            for (kind_index, commitment) in case.commitments.iter().enumerate() {
                let kind = if kind_index == 0 {
                    BitmapKind::Included
                } else {
                    BitmapKind::Seen
                };
                assert_eq!(
                    commitment.kind,
                    if kind_index == 0 { "included" } else { "seen" }
                );
                let seed = decode_hex_32(&commitment.seed);
                assert_eq!(commitment.leaf_count, bitmap.len());
                assert_eq!(
                    compute_bitmap_merkle_root(&bitmap, &seed, kind),
                    decode_hex_32(&commitment.root)
                );
                assert_eq!(commitment.proofs.len(), case.probes.len());
                for (expected, probe) in commitment.proofs.iter().zip(&case.probes) {
                    assert_eq!(expected.bit_index, probe.bit_index);
                    assert_eq!(expected.value, probe.expected_value);
                    let proof =
                        generate_bitmap_merkle_proof(&bitmap, expected.bit_index, &seed, kind)
                            .expect("modeled in-range proof");
                    assert_eq!(proof.leaf_index, expected.leaf_index);
                    assert_eq!(proof.leaf.value, expected.value);
                    assert_eq!(proof.leaf.nonce, decode_hex_32(&expected.nonce));
                    assert_eq!(
                        hash_bitmap_leaf(&proof.leaf, kind, expected.bit_index),
                        decode_hex_32(&expected.leaf_hash)
                    );
                    assert_eq!(
                        digest(&hex::decode(&expected.leaf_preimage_hex).unwrap()),
                        decode_hex_32(&expected.leaf_hash)
                    );
                    assert_eq!(proof.audit_path.len(), expected.audit_path.len());
                    for (actual, node) in proof.audit_path.iter().zip(&expected.audit_path) {
                        assert_eq!(actual.hash, decode_hex_32(&node.hash));
                        assert_eq!(actual.position, expected_position(&node.position));
                    }
                }
                assert!(generate_bitmap_merkle_proof(&bitmap, bitmap.len(), &seed, kind).is_none());
            }
        }
    }

    #[test]
    fn test_typescript_bitmap_root_and_proof_golden_vectors() {
        let vectors: BitmapTsGoldenVectors =
            serde_json::from_str(include_str!("../testdata/bitmap-ts-golden-vectors.json"))
                .expect("TS bitmap golden vectors should parse");

        assert_eq!(
            vectors.envelope_type,
            "stark-ballot.bitmap-proof-parity.current"
        );
        assert_eq!(
            vectors.generated_by,
            "scripts/tests/generate-bitmap-golden-vectors.ts"
        );

        for case in vectors.cases {
            assert!(
                !case.name.is_empty(),
                "bitmap golden case name must be present"
            );
            let bitmap = ts_golden_bitmap(&case);
            let seed = decode_hex_32(&case.seed);
            let kind = match case.kind.as_str() {
                "included" => BitmapKind::Included,
                "seen" => BitmapKind::Seen,
                _ => panic!("invalid fixture kind"),
            };
            assert_eq!(
                compute_bitmap_merkle_root(&bitmap, &seed, kind),
                decode_hex_32(&case.root)
            );
            assert_eq!(
                case.probes,
                case.proofs
                    .iter()
                    .map(|proof| proof.bit_index)
                    .collect::<Vec<_>>()
            );

            for expected in case.proofs {
                let proof = generate_bitmap_merkle_proof(&bitmap, expected.bit_index, &seed, kind)
                    .expect("proof should generate for fixture bit");
                assert_eq!(proof.leaf.value, expected.leaf.value);
                assert_eq!(proof.leaf.nonce, decode_hex_32(&expected.leaf.nonce));
                assert_eq!(proof.leaf_index, expected.leaf_index);
                assert_eq!(proof.bit_index, expected.bit_index);
                assert_eq!(proof.audit_path.len(), expected.audit_path.len());

                for (actual_node, expected_node) in
                    proof.audit_path.iter().zip(expected.audit_path.iter())
                {
                    assert_eq!(actual_node.hash, decode_hex_32(&expected_node.hash));
                    assert_eq!(
                        actual_node.position,
                        expected_position(&expected_node.position)
                    );
                }
            }
        }
    }

    #[test]
    fn typescript_bitmap_golden_vectors_reject_unknown_keys_at_every_level() {
        let source = include_str!("../testdata/bitmap-ts-golden-vectors.json");
        for pointer in [
            "",
            "/cases/0",
            "/cases/0/proofs/0",
            "/cases/3/proofs/0/auditPath/0",
        ] {
            let mut value: serde_json::Value =
                serde_json::from_str(source).expect("bitmap fixture should parse as JSON");
            value
                .pointer_mut(pointer)
                .and_then(serde_json::Value::as_object_mut)
                .expect("reviewed bitmap fixture pointer should identify an object")
                .insert(String::from("retired"), serde_json::Value::Bool(true));

            assert!(
                serde_json::from_value::<BitmapTsGoldenVectors>(value).is_err(),
                "unknown key at {pointer} must fail closed"
            );
        }
    }
}
