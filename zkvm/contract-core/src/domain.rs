#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ElectionId16([u8; 16]);

macro_rules! hash32_domain_type {
    ($name:ident, $access:ident) => {
        #[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
        pub struct $name([u8; 32]);

        impl $name {
            pub fn new(value: [u8; 32]) -> Self {
                Self(value)
            }

            hash32_domain_type!($access);
        }
    };
    (borrow) => {
        pub fn as_bytes(&self) -> &[u8; 32] {
            &self.0
        }
    };
    (copy) => {
        pub fn get(self) -> [u8; 32] {
            self.0
        }
    };
}

hash32_domain_type!(VoteCommitment, borrow);
hash32_domain_type!(Randomness32, borrow);
hash32_domain_type!(SeenBitmapRoot, copy);
hash32_domain_type!(IncludedBitmapRoot, copy);
hash32_domain_type!(InputCommitment, copy);
hash32_domain_type!(ElectionConfigHash, copy);
hash32_domain_type!(LogId, borrow);
hash32_domain_type!(SthDigest, copy);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BulletinRoot([u8; 32]);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TreeSize(u32);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TotalExpected(u32);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct VoteCount(u32);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BulletinIndex(u32);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct UnixTimestampMillis(u64);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DomainValidationError {
    EmptyTree,
    NonPositiveTimestamp,
    IndexOutOfRange { index: u32, tree_size: u32 },
    AuditPathLengthMismatch { actual: usize, expected: usize },
    ZeroHash { field: &'static str },
    CountOverflow { field: &'static str },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ValidatedAuditPath<'a> {
    tree_size: TreeSize,
    leaf_index: BulletinIndex,
    nodes: &'a [[u8; 32]],
}

impl ElectionId16 {
    pub fn new(value: [u8; 16]) -> Self {
        Self(value)
    }

    pub fn get(self) -> [u8; 16] {
        self.0
    }

    pub fn as_bytes(&self) -> &[u8; 16] {
        &self.0
    }
}

impl BulletinRoot {
    pub fn new(value: [u8; 32]) -> Result<Self, DomainValidationError> {
        if value.iter().all(|&byte| byte == 0) {
            return Err(DomainValidationError::ZeroHash {
                field: "BulletinRoot",
            });
        }

        Ok(Self(value))
    }

    pub fn get(self) -> [u8; 32] {
        self.0
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl TreeSize {
    pub fn new(value: u32) -> Result<Self, DomainValidationError> {
        if value == 0 {
            return Err(DomainValidationError::EmptyTree);
        }
        Ok(Self(value))
    }

    pub fn get(self) -> u32 {
        self.0
    }
}

impl TotalExpected {
    pub fn new(value: u32) -> Self {
        Self(value)
    }

    pub fn get(self) -> u32 {
        self.0
    }
}

impl VoteCount {
    pub fn new(value: usize) -> Result<Self, DomainValidationError> {
        let count = u32::try_from(value)
            .map_err(|_| DomainValidationError::CountOverflow { field: "VoteCount" })?;

        Ok(Self(count))
    }

    pub fn get(self) -> u32 {
        self.0
    }
}

impl BulletinIndex {
    pub fn new(value: u32, tree_size: TreeSize) -> Result<Self, DomainValidationError> {
        if value >= tree_size.get() {
            return Err(DomainValidationError::IndexOutOfRange {
                index: value,
                tree_size: tree_size.get(),
            });
        }
        Ok(Self(value))
    }

    pub fn get(self) -> u32 {
        self.0
    }
}

impl UnixTimestampMillis {
    pub fn new(value: u64) -> Result<Self, DomainValidationError> {
        if value == 0 {
            return Err(DomainValidationError::NonPositiveTimestamp);
        }
        Ok(Self(value))
    }

    pub fn get(self) -> u64 {
        self.0
    }
}

impl<'a> ValidatedAuditPath<'a> {
    pub fn validate(
        tree_size: TreeSize,
        leaf_index: BulletinIndex,
        nodes: &'a [[u8; 32]],
    ) -> Result<Self, DomainValidationError> {
        let expected = expected_rfc6962_audit_path_len(tree_size, leaf_index);
        if nodes.len() != expected {
            return Err(DomainValidationError::AuditPathLengthMismatch {
                actual: nodes.len(),
                expected,
            });
        }

        Ok(Self {
            tree_size,
            leaf_index,
            nodes,
        })
    }

    pub fn tree_size(self) -> TreeSize {
        self.tree_size
    }

    pub fn leaf_index(self) -> BulletinIndex {
        self.leaf_index
    }

    pub fn nodes(self) -> &'a [[u8; 32]] {
        self.nodes
    }
}

fn expected_rfc6962_audit_path_len(tree_size: TreeSize, leaf_index: BulletinIndex) -> usize {
    let mut index = leaf_index.get();
    let mut level_size = tree_size.get();
    let mut expected = 0usize;

    while level_size > 1 {
        if index % 2 == 1 || index + 1 < level_size {
            expected += 1;
        }
        index /= 2;
        level_size = level_size.div_ceil(2);
    }

    expected
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_tree() {
        assert_eq!(TreeSize::new(0), Err(DomainValidationError::EmptyTree));
    }

    #[test]
    fn rejects_zero_bulletin_root() {
        assert_eq!(
            BulletinRoot::new([0u8; 32]),
            Err(DomainValidationError::ZeroHash {
                field: "BulletinRoot"
            })
        );
    }

    #[test]
    fn rejects_non_positive_unix_timestamp_millis() {
        assert_eq!(
            UnixTimestampMillis::new(0),
            Err(DomainValidationError::NonPositiveTimestamp)
        );
    }

    #[test]
    fn binds_bulletin_index_to_tree_size() {
        let tree_size = TreeSize::new(2).unwrap();

        assert_eq!(BulletinIndex::new(1, tree_size).unwrap().get(), 1);
        assert_eq!(
            BulletinIndex::new(2, tree_size),
            Err(DomainValidationError::IndexOutOfRange {
                index: 2,
                tree_size: 2
            })
        );
    }

    #[test]
    fn validates_promoted_audit_path_shape() {
        let tree_size = TreeSize::new(3).unwrap();
        let index = BulletinIndex::new(2, tree_size).unwrap();

        assert!(ValidatedAuditPath::validate(tree_size, index, &[[0u8; 32]]).is_ok());
        assert_eq!(
            ValidatedAuditPath::validate(tree_size, index, &[]),
            Err(DomainValidationError::AuditPathLengthMismatch {
                actual: 0,
                expected: 1
            })
        );
    }

    #[test]
    fn validates_sibling_audit_path_shape() {
        let tree_size = TreeSize::new(3).unwrap();
        let index = BulletinIndex::new(0, tree_size).unwrap();

        assert!(ValidatedAuditPath::validate(tree_size, index, &[[0u8; 32]; 2]).is_ok());
        assert_eq!(
            ValidatedAuditPath::validate(tree_size, index, &[[0u8; 32]]),
            Err(DomainValidationError::AuditPathLengthMismatch {
                actual: 1,
                expected: 2
            })
        );
    }
}
