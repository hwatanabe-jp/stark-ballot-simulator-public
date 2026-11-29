import StarkBallotFormal.InputCommitment

namespace StarkBallotFormal

inductive BitmapKind where
  | included
  | seen
  deriving DecidableEq, Repr

def bitmapKindByte : BitmapKind → Nat
  | .included => 0
  | .seen => 1

structure BitmapStatusLeaf where
  kind : BitmapKind
  index : Nat
  value : Bool
  nonce : List Nat
  deriving DecidableEq, Repr

def bitmapStatusLeaves (bits : List Bool) (kind : BitmapKind)
    (nonceAt : BitmapKind → Nat → List Nat) : List BitmapStatusLeaf :=
  (List.range bits.length).map fun index =>
    ⟨kind, index, bits.getD index false, nonceAt kind index⟩

theorem bitmap_status_leaf_count (bits : List Bool) (kind : BitmapKind)
    (nonceAt : BitmapKind → Nat → List Nat) :
    (bitmapStatusLeaves bits kind nonceAt).length = bits.length := by
  simp [bitmapStatusLeaves]

theorem bitmap_status_leaf_at (bits : List Bool) (kind : BitmapKind)
    (nonceAt : BitmapKind → Nat → List Nat) (index : Nat) (h : index < bits.length) :
    (bitmapStatusLeaves bits kind nonceAt)[index]? =
      some ⟨kind, index, bits[index], nonceAt kind index⟩ := by
  simp [bitmapStatusLeaves, h]

def bitmapAddress (kind : BitmapKind) (index : Nat) : List Nat :=
  bitmapKindByte kind :: u32LE index

theorem bitmap_address_binds_kind_and_index
    (leftKind rightKind : BitmapKind) (left right : Nat)
    (hl : left ≤ u32Max) (hr : right ≤ u32Max)
    (h : bitmapAddress leftKind left = bitmapAddress rightKind right) :
    leftKind = rightKind ∧ left = right := by
  simp [bitmapAddress, u32LE] at h
  constructor
  · cases leftKind <;> cases rightKind <;> simp_all [bitmapKindByte]
  · unfold u32Max at hl hr
    omega

def bitmapNonceMessage (kind : BitmapKind) (index : Nat) : List Nat :=
  "stark-ballot:bitmap-nonce".toUTF8.data.toList.map UInt8.toNat ++ bitmapAddress kind index

def bitmapLeafPreimage (leaf : BitmapStatusLeaf) : List Nat :=
  [0] ++ "stark-ballot:leaf|v1".toUTF8.data.toList.map UInt8.toNat ++
    "stark-ballot:bitmap-status".toUTF8.data.toList.map UInt8.toNat ++
    bitmapAddress leaf.kind leaf.index ++ [if leaf.value then 1 else 0] ++ leaf.nonce

theorem bitmap_leaf_preimage_binds_fields (left right : BitmapStatusLeaf)
    (hl : left.index ≤ u32Max) (hr : right.index ≤ u32Max)
    (h : bitmapLeafPreimage left = bitmapLeafPreimage right) : left = right := by
  rcases left with ⟨lk, li, lv, ln⟩
  rcases right with ⟨rk, ri, rv, rn⟩
  simp only [bitmapLeafPreimage, bitmapAddress, u32LE, List.cons_append, List.nil_append,
    List.append_assoc, List.append_cancel_left_eq, List.cons.injEq] at h
  have hi : li = ri := by
    simp only at hl hr
    unfold u32Max at hl hr
    omega
  cases lk <;> cases rk <;> cases lv <;> cases rv <;>
    simp_all [bitmapKindByte]

/-- SHA-256 is supplied by the evidence producer; its security is not a theorem here. -/
def bitmapNonce (hash : List Nat → List Nat) (seed : List Nat)
    (kind : BitmapKind) (index : Nat) : List Nat :=
  let key := seed ++ List.replicate (64 - seed.length) 0
  hash ((key.map (fun byte => Nat.xor byte 0x5c)) ++
    hash ((key.map (fun byte => Nat.xor byte 0x36)) ++ bitmapNonceMessage kind index))

inductive BitmapTree (Hash : Type) where
  | leaf : Hash → BitmapTree Hash
  | node : BitmapTree Hash → BitmapTree Hash → BitmapTree Hash
  deriving Repr

def BitmapTree.leaves : BitmapTree Hash → List Hash
  | .leaf hash => [hash]
  | .node left right => left.leaves ++ right.leaves

def BitmapTree.root (nodeHash : Hash → Hash → Hash) : BitmapTree Hash → Hash
  | .leaf hash => hash
  | .node left right => nodeHash (left.root nodeHash) (right.root nodeHash)

def pairBitmapTrees : List (BitmapTree Hash) → List (BitmapTree Hash)
  | left :: right :: rest => .node left right :: pairBitmapTrees rest
  | remaining => remaining

theorem pair_bitmap_trees_preserves_slots (trees : List (BitmapTree Hash)) :
    (pairBitmapTrees trees).flatMap BitmapTree.leaves = trees.flatMap BitmapTree.leaves := by
  induction trees using pairBitmapTrees.induct with
  | case1 left right rest ih => simp [pairBitmapTrees, BitmapTree.leaves, ih, List.append_assoc]
  | case2 remaining h => cases remaining with
    | nil => rfl
    | cons first rest => cases rest with
      | nil => rfl
      | cons second tail => exact False.elim (h first second tail rfl)

theorem pair_bitmap_trees_length (trees : List (BitmapTree Hash)) :
    (pairBitmapTrees trees).length = (trees.length + 1) / 2 := by
  induction trees using pairBitmapTrees.induct with
  | case1 left right rest ih => simp [pairBitmapTrees, ih]; omega
  | case2 remaining h => cases remaining with
    | nil => simp [pairBitmapTrees]
    | cons first rest => cases rest with
      | nil => simp [pairBitmapTrees]
      | cons second tail => exact False.elim (h first second tail rfl)

def reduceBitmapTrees : Nat → List (BitmapTree Hash) → List (BitmapTree Hash)
  | 0, trees => trees
  | fuel + 1, trees =>
    if trees.length ≤ 1 then trees else reduceBitmapTrees fuel (pairBitmapTrees trees)

theorem reduce_bitmap_trees_preserves_slots (fuel : Nat) (trees : List (BitmapTree Hash)) :
    (reduceBitmapTrees fuel trees).flatMap BitmapTree.leaves = trees.flatMap BitmapTree.leaves := by
  induction fuel generalizing trees with
  | zero => rfl
  | succ fuel ih =>
    simp only [reduceBitmapTrees]
    split
    · rfl
    · rw [ih, pair_bitmap_trees_preserves_slots]

theorem reduce_bitmap_trees_singleton (fuel : Nat) (trees : List (BitmapTree Hash))
    (hn : 0 < trees.length) (hf : trees.length ≤ fuel) :
    (reduceBitmapTrees fuel trees).length = 1 := by
  induction fuel generalizing trees with
  | zero => omega
  | succ fuel ih =>
    simp only [reduceBitmapTrees]
    split
    · omega
    · apply ih <;> rw [pair_bitmap_trees_length] <;> omega

def bitmapTrees (hashes : List Hash) : List (BitmapTree Hash) :=
  reduceBitmapTrees hashes.length (hashes.map BitmapTree.leaf)

theorem bitmap_tree_preserves_leaf_order (hashes : List Hash) :
    (bitmapTrees hashes).flatMap BitmapTree.leaves = hashes := by
  simp [bitmapTrees, reduce_bitmap_trees_preserves_slots, List.flatMap_map, BitmapTree.leaves]

structure BitmapSibling (Hash : Type) where
  hash : Hash
  onLeft : Bool
  deriving Repr

def bitmapPathRoot (nodeHash : Hash → Hash → Hash) (leaf : Hash)
    (path : List (BitmapSibling Hash)) : Hash :=
  path.foldl (fun current sibling =>
    if sibling.onLeft then nodeHash sibling.hash current else nodeHash current sibling.hash) leaf

def BitmapTree.proof (nodeHash : Hash → Hash → Hash) :
    BitmapTree Hash → Nat → Option (Hash × List (BitmapSibling Hash))
  | .leaf hash, index => if index = 0 then some (hash, []) else none
  | .node left right, index =>
    if index < left.leaves.length then
      (left.proof nodeHash index).map fun (hash, path) =>
        (hash, path ++ [⟨right.root nodeHash, false⟩])
    else
      (right.proof nodeHash (index - left.leaves.length)).map fun (hash, path) =>
        (hash, path ++ [⟨left.root nodeHash, true⟩])

theorem bitmap_proof_reconstructs_root (nodeHash : Hash → Hash → Hash)
    (tree : BitmapTree Hash) (index : Nat) (hash : Hash) (path : List (BitmapSibling Hash))
    (h : tree.proof nodeHash index = some (hash, path)) :
    bitmapPathRoot nodeHash hash path = tree.root nodeHash := by
  induction tree generalizing index hash path with
  | leaf value =>
    simp only [BitmapTree.proof] at h
    split at h
    · cases h; rfl
    · cases h
  | node left right ihl ihr =>
    simp only [BitmapTree.proof] at h
    split at h
    · cases hp : left.proof nodeHash index with
      | none => simp [hp] at h
      | some result =>
        rcases result with ⟨value, siblings⟩
        simp only [hp, Option.map_some, Option.some.injEq, Prod.mk.injEq] at h
        rcases h with ⟨rfl, rfl⟩
        have hi := ihl _ _ _ hp
        simp only [bitmapPathRoot] at hi
        simp [bitmapPathRoot, List.foldl_append, hi, BitmapTree.root]
    · cases hp : right.proof nodeHash (index - left.leaves.length) with
      | none => simp [hp] at h
      | some result =>
        rcases result with ⟨value, siblings⟩
        simp only [hp, Option.map_some, Option.some.injEq, Prod.mk.injEq] at h
        rcases h with ⟨rfl, rfl⟩
        have hi := ihr _ _ _ hp
        simp only [bitmapPathRoot] at hi
        simp [bitmapPathRoot, List.foldl_append, hi, BitmapTree.root]

theorem bitmap_proof_selects_slot (nodeHash : Hash → Hash → Hash)
    (tree : BitmapTree Hash) (index : Nat) :
    (tree.proof nodeHash index).map Prod.fst = tree.leaves[index]? := by
  induction tree generalizing index with
  | leaf hash =>
    cases index <;> simp [BitmapTree.proof, BitmapTree.leaves]
  | node left right ihl ihr =>
    simp only [BitmapTree.proof, BitmapTree.leaves]
    split
    · simp_all [Option.map_map, Function.comp_def, List.getElem?_append]
    · simp_all [Option.map_map, Function.comp_def, List.getElem?_append]
      omega

theorem bitmap_status_opening_locality (left right : List Bool) (kind : BitmapKind)
    (nonceAt : BitmapKind → Nat → List Nat) (index : Nat)
    (hl : index < left.length) (hr : index < right.length)
    (hs : left[index] = right[index]) :
    (bitmapStatusLeaves left kind nonceAt)[index]? =
      (bitmapStatusLeaves right kind nonceAt)[index]? := by
  rw [bitmap_status_leaf_at left kind nonceAt index hl,
    bitmap_status_leaf_at right kind nonceAt index hr, hs]

end StarkBallotFormal
