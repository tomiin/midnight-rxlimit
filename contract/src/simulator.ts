// In-memory harness around the compiled RxLimit contract.
// `as(name)` swaps the acting caller, so localSecretKey() resolves to them.
import {
  Contract,
  type Ledger,
  ledger,
  pureCircuits,
} from './managed/rxlimit/contract/index.js';
import { type RxPrivateState, createPrivateState, witnesses } from './witnesses.js';
import {
  type CircuitContext,
  type CircuitResults,
  type ContractAddress,
  QueryContext,
  sampleContractAddress,
  createConstructorContext,
  CostModel,
} from '@midnight-ntwrk/compact-runtime';

// A deterministic 32-byte value from a label, for readable test fixtures.
export const key = (label: string): Uint8Array => {
  const b = new Uint8Array(32);
  b.set(new TextEncoder().encode(label).slice(0, 32));
  return b;
};

const hex = (u: Uint8Array): string => Buffer.from(u).toString('hex');

// Off-chain mirrors of the contract's pure circuits.
export const patientId = (sk: Uint8Array): Uint8Array => pureCircuits.patientId(sk);
export const scriptLeaf = (patient: Uint8Array, serial: Uint8Array, drugClass: bigint): Uint8Array =>
  pureCircuits.scriptLeaf(patient, serial, drugClass);
// The contract's own ACTOR-domain derivation. Not mirrored in TypeScript — the
// test calls the real circuit so it cannot drift from the contract.
export const actorId = (sk: Uint8Array): Uint8Array => pureCircuits.actorId(sk);

export class RxSimulator {
  readonly contract: Contract<RxPrivateState>;
  circuitContext: CircuitContext<RxPrivateState>;
  private states: Record<string, RxPrivateState>;
  private commitState: (ps: RxPrivateState) => void;
  readonly address: ContractAddress;

  constructor(authoritySk: Uint8Array) {
    this.contract = new Contract<RxPrivateState>(witnesses);
    this.address = sampleContractAddress();
    const ps = createPrivateState(authoritySk);
    const { currentPrivateState, currentContractState, currentZswapLocalState } =
      this.contract.initialState(createConstructorContext(ps, hex(authoritySk)));
    this.circuitContext = {
      currentPrivateState,
      currentZswapLocalState,
      currentQueryContext: new QueryContext(currentContractState.data, this.address),
      costModel: CostModel.initialCostModel(),
    };
    this.states = { authority: ps };
    this.commitState = () => {};
  }

  /** Register an actor under a name so `as(name)` can act as them. */
  actor(name: string, secretKey: Uint8Array, serial?: Uint8Array, forgePathForLeaf?: Uint8Array): this {
    this.states[name] = createPrivateState(secretKey, serial, forgePathForLeaf);
    return this;
  }

  /** Set which prescription the named actor is currently trying to fill. */
  holding(name: string, serial: Uint8Array): this {
    const ps = this.states[name];
    if (!ps) throw new Error(`no actor '${name}'`);
    this.states[name] = { ...ps, serial };
    return this;
  }

  as(name: string): this {
    const ps = this.states[name];
    if (!ps) throw new Error(`no actor '${name}'`);
    this.circuitContext = { ...this.circuitContext, currentPrivateState: ps };
    this.commitState = (next) => { this.states[name] = next; };
    return this;
  }

  getLedger(): Ledger {
    return ledger(this.circuitContext.currentQueryContext.state);
  }

  private commit<T>(r: CircuitResults<RxPrivateState, T>): T {
    this.circuitContext = r.context;
    this.commitState(r.context.currentPrivateState);
    return r.result;
  }

  // ---- contract calls ----
  registerPrescriber(id: Uint8Array): void {
    this.commit(this.contract.impureCircuits.registerPrescriber(this.circuitContext, id));
  }
  revokePrescriber(id: Uint8Array): void {
    this.commit(this.contract.impureCircuits.revokePrescriber(this.circuitContext, id));
  }
  setClassLimit(drugClass: bigint, maxFills: bigint): void {
    this.commit(this.contract.impureCircuits.setClassLimit(this.circuitContext, drugClass, maxFills));
  }
  advancePeriod(): void {
    this.commit(this.contract.impureCircuits.advancePeriod(this.circuitContext));
  }
  issuePrescription(patient: Uint8Array, serial: Uint8Array, drugClass: bigint): void {
    this.commit(this.contract.impureCircuits.issuePrescription(this.circuitContext, patient, serial, drugClass));
  }
  dispense(drugClass: bigint): void {
    this.commit(this.contract.impureCircuits.dispense(this.circuitContext, drugClass));
  }
  isPrescriber(id: Uint8Array): boolean {
    return this.commit(this.contract.impureCircuits.isPrescriber(this.circuitContext, id));
  }
}

/** Deploy with an authority, a prescriber and one configured drug class. */
export const deploy = (opts?: { drugClass?: bigint; limit?: bigint }) => {
  const drugClass = opts?.drugClass ?? 4n;
  const limit = opts?.limit ?? 2n;

  const authoritySk = key('authority');
  const doctorSk = key('doctor');

  const sim = new RxSimulator(authoritySk);
  sim.actor('authority', authoritySk);
  sim.actor('doctor', doctorSk);

  // The prescriber id is derived in the ACTOR domain, same as callerId().
  const doctorId = actorId(doctorSk);

  sim.as('authority').setClassLimit(drugClass, limit);
  sim.as('authority').registerPrescriber(doctorId);

  return { sim, drugClass, limit, doctorId, authoritySk, doctorSk };
};

