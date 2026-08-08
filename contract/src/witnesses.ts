// Private state + witness implementations for RxLimit.
//
// Every actor holds exactly one secret key. A patient additionally holds the
// serial of the prescription they are currently trying to fill — in a real app
// that arrives from their prescriber, out of band.
import type { Ledger } from './managed/rxlimit/contract/index.js';

// Tree depth declared in rxlimit.compact: HistoricMerkleTree<10, Bytes<32>>.
const TREE_DEPTH = 10;

export type RxPrivateState = {
  secretKey: Uint8Array;
  serial: Uint8Array;
  // Test-only. Set this and the witness returns the path for SOMEBODY ELSE'S
  // leaf, which is exactly what a malicious prover would do: the witness runs
  // on their machine, so nothing stops them editing it. Used by the
  // path-binding regression test to prove `dispense` now rejects this.
  forgePathForLeaf?: Uint8Array;
};

export const createPrivateState = (
  secretKey: Uint8Array,
  serial: Uint8Array = new Uint8Array(32),
  forgePathForLeaf?: Uint8Array,
): RxPrivateState => ({ secretKey, serial, forgePathForLeaf });

type WitnessContext<L, PS> = { privateState: PS; ledger: L };

// The shape the compiler expects back for a MerkleTreePath<10, Bytes<32>>.
type PathValue = {
  leaf: Uint8Array;
  path: { sibling: { field: bigint }; goes_left: boolean }[];
};

// A well-formed but deliberately invalid path.
//
// When the prescription is not in the tree we still have to hand the circuit a
// path of the right shape. This one recomputes to a root that matches nothing,
// so checkRoot returns false and the assert fires with our error message —
// rather than the witness throwing and producing an opaque crash.
const dummyPath = (leaf: Uint8Array): PathValue => ({
  leaf,
  path: Array.from({ length: TREE_DEPTH }, () => ({
    sibling: { field: 0n },
    goes_left: false,
  })),
});

export const witnesses = {
  localSecretKey: ({ privateState }: WitnessContext<Ledger, RxPrivateState>): [RxPrivateState, Uint8Array] =>
    [privateState, privateState.secretKey],

  scriptSerial: ({ privateState }: WitnessContext<Ledger, RxPrivateState>): [RxPrivateState, Uint8Array] =>
    [privateState, privateState.serial],

  scriptPath: (
    { privateState, ledger }: WitnessContext<Ledger, RxPrivateState>,
    leaf: Uint8Array,
  ): [RxPrivateState, PathValue] => {
    const target = privateState.forgePathForLeaf ?? leaf;
    const found = (ledger.issued as unknown as {
      findPathForLeaf(l: Uint8Array): unknown;
    }).findPathForLeaf(target);
    return [privateState, (found as PathValue) ?? dummyPath(target)];
  },
};
