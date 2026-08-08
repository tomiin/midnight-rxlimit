# RxLimit

**Cross-pharmacy dispensing limits, without a database of who filled what.**

> Built on the [Midnight Network](https://midnight.network) in the
> [Compact](https://docs.midnight.network) smart-contract language, for use with the
> [Kuira Android SDK](https://kuiralabs.github.io/kuira-sdk-android/).

---

## The problem

Every US state runs a Prescription Drug Monitoring Programme. They work by
recording every controlled-substance fill against a named patient, in a
queryable state database, so that a second pharmacy can see what a first one
dispensed.

That database is the whole point of the system and also the whole problem with
it. It is a standing record of who takes what medication, held by an authority,
subject to subpoena, breach, and repurposing. Patients have avoided treatment
because of it. It is one of the more concrete live arguments about medical
surveillance.

The enforcement is reasonable. The database is the part worth removing.

## What this does

RxLimit gets the same enforcement with no such record.

A prescription here behaves like a **single-use bearer token** rather than a
credential:

- A registered **prescriber** mints one by publishing a commitment. The chain
  sees 32 opaque bytes.
- The **patient** holds the secret that opens it. They never register, and never
  appear on-chain.
- Any **pharmacy** can redeem it, exactly once, anywhere. Two pharmacies that
  share no database and have never heard of each other still cannot both fill
  it, because the nullifier is on-chain.

On top of that sits a **per-period quota**: no more than N fills of a given drug
class per patient per period, enforced without the contract ever learning who
the patient is.

## What each party sees

| Party | Learns |
|---|---|
| Prescriber | Nothing new. Writes a commitment. |
| Patient | Their own prescriptions. Holds one secret key. |
| Pharmacy | "Valid, unspent, within quota." Nothing else. |
| The chain | Opaque 32-byte values, a drug class, and a running count. |

## The dispense proof

The interesting circuit. A patient proves **four things in a single proof**,
revealing none of them:

1. This prescription really was issued by a registered prescriber.
2. It was issued to **them** specifically.
3. It has not been dispensed anywhere before.
4. They are within the period cap for this drug class.

```compact
export circuit dispense(drugClass: Uint<16>): [] {
  const sk     = localSecretKey();
  const serial = scriptSerial();
  const leaf   = scriptLeaf(patientId(sk), serial, drugClass);

  // 1 + 2 at once: the leaf could only have been built from this patient's id,
  // so a script issued to somebody else produces a different leaf and fails.
  assert(
    issued.checkRoot(disclose(merkleTreePathRoot<10, Bytes<32>>(scriptPath(leaf)))),
    "RxLimit: no such prescription"
  );

  // 3. Single use, across pharmacies that share nothing but this chain.
  const nf = scriptNullifier(sk, serial);
  assert(!redeemed.member(disclose(nf)), "RxLimit: prescription already dispensed");

  // 4. Period cap.
  const cap  = limitFor(drugClass);
  const key  = quotaKey(sk, drugClass, period);
  const used = fillsFor(key);
  assert(used < cap, "RxLimit: period limit reached for this drug class");

  redeemed.insert(disclose(nf), true);
  fills.insert(disclose(key), disclose((used + 1) as Uint<64>));
  dispensedCount.increment(1);
}
```

## Two design rules this contract follows

Both come from flaws I found by auditing my own earlier Midnight contracts.

**Every hash is domain-separated.** Five distinct tags: `rxlimit:patient:v1`,
`rxlimit:actor:v1`, `rxlimit:script:v1`, `rxlimit:spent:v1`,
`rxlimit:quota:v1`. Without this, two values derived from the same secret for
different purposes collide, and a patient's quota key could be linked to their
prescription nullifier. I shipped two earlier contracts that both derived
identity as `persistentHash<Vector<1, Bytes<32>>>([sk])` with no tag, which made
them linkable to each other.

**The `checkRoot` result is asserted immediately, never stored and branched on.**
`checkRoot` is a ledger operation and its Boolean result is written to the public
transcript. Asserting immediately keeps that published value constant for every
caller whose transaction lands. Storing it and branching leaks which callers
failed and why. I verified this behaviour empirically:
[checkroot-transcript-probe](https://github.com/tomiin/checkroot-transcript-probe),
and it is now an open documentation PR against
[midnight-docs #1170](https://github.com/midnightntwrk/midnight-docs/pull/1170).

## Honest limits

Named here rather than left to be found.

1. **Fills of the same class within one period are linkable to each other.** They
   share a quota key. Not linkable to the patient, and not across periods, since
   the key includes the period and changes when it rolls. This is the
   unavoidable price of counting without identity.
2. **The drug class is public.** The quota is per class, so it has to be. An
   observer sees that *somebody* filled something in class 4 today.
3. **A compromised patient device can be made to redeem.** No contract-level
   design fixes a device the attacker controls.
4. **The prescriber registry is the trust root.** Corrupt it, and everything
   downstream is worthless. This contract moves trust, it does not remove it.
5. **Nothing here verifies a real prescription exists.** The contract enforces
   uniqueness and quota. Clinical appropriateness is out of scope and always was.
6. **Unaudited.** It compiles and the design is deliberate. That is not a
   security review.

## Circuits

Sizes as reported by the compiler. `k` is the circuit-size parameter: a circuit
has 2^k rows, and each +1 in `k` roughly doubles proving time and memory.

| Circuit | k | rows | Who calls it |
|---|---|---|---|
| `dispense` | **15** | 23,475 | any pharmacy |
| `issuePrescription` | 14 | 13,009 | registered prescriber |
| `registerPrescriber` | 13 | 4,457 | authority |
| `revokePrescriber` | 13 | 4,457 | authority |
| `setClassLimit` | 13 | 4,281 | authority |
| `advancePeriod` | 13 | 4,244 | authority |
| `isPrescriber` | 9 | 338 | anyone (read) |

`patientId`, `actorId` and `scriptLeaf` are pure circuits — no proof, callable
off-chain, which is how a prescriber's app derives the ids it needs.

Worth flagging for on-device proving: `dispense` at **k=15** sits at the ceiling
of what the Kuira SDK provisions SRS for, which is the same size as its largest
wallet circuit (zswap-spend). It will prove on a phone. It is the expensive end.

## What is tested

14 tests against an in-memory simulator. No Docker, no node, no wallet, no proof
server — the suite runs in under a second.

```
npm test
```

The ones that matter:

| Test | Proves |
|---|---|
| **the same prescription cannot be filled twice** | The nullifier works. This is the contract's entire reason to exist. |
| a prescription issued to someone else cannot be filled | Bob holding Alice's serial still fails, because the leaf binds her identity. |
| a prescription that was never issued cannot be filled | Membership is really checked, not assumed. |
| allows up to the class limit, then refuses | The third script is valid and unspent. Only the quota stops it. |
| advancing the period resets the quota | Quota keys change with the period, so history does not carry over. |
| one patient's quota does not affect another's | The counter is per patient, not global. |
| a stranger cannot register a prescriber | The authority guard holds. |
| a revoked prescriber can no longer issue | Revocation takes effect, and previously issued scripts still work. |
| the patient id and the actor id from one key differ | Domain separation is doing its job. |

A note on that last one. The test calls the contract's own exported `actorId`
circuit rather than a TypeScript reimplementation of the hash. A test built on a
guessed mirror of `persistentHash` would prove nothing if the guess were wrong,
and it could silently drift from the contract later.

## Build

Requires the Compact toolchain. **The compiler version must be pinned
explicitly** — `compact` selects the right binary for your platform but runs the
toolchain's *default* compiler, which may not match the pragma.

```bash
cd contract
npm install
npm run compile      # compact compile +0.31.0 src/rxlimit.compact src/managed/rxlimit
npm test             # 14 tests, in memory, no infrastructure needed
npm run inspect      # mn contract inspect --managed src/managed/rxlimit
```

Compiled artifacts are committed under `contract/src/managed/rxlimit/` so the
contract can be consumed without a local toolchain.

### Toolchain triple

Three versions move independently and must agree. From
`contract/src/managed/rxlimit/compiler/contract-info.json`:

| Layer | Version |
|---|---|
| `compactc` | `0.31.0` |
| Compact language pragma | `0.23.0` |
| `@midnight-ntwrk/compact-runtime` | `0.16.0` |

Node `midnight-node:0.22.5` (the `mn localnet` default) ships on-chain runtime
`0.16.0`. Nodes `<= 0.22.3` run `0.15.0` and will reject these artifacts.

## Layout

```
contract/
  package.json                       pins the runtime + the +0.31.0 compile
  src/rxlimit.compact                the contract (the only hand-written Compact)
  src/managed/rxlimit/               compiled artifacts, committed
    compiler/contract-info.json      the version triple + circuit shapes
    contract/index.js                the runnable contract
    keys/*.prover, *.verifier        proving + verifying keys
    zkir/                            intermediate representation
```

## Credits

Built on / for **Midnight** with the **Compact** language, for the
**Kuira Android SDK** partner sprint. Toolchain pinning follows the Kuira
[Hello Compact](https://kuiralabs.github.io/kuira-sdk-android/recipes/hello-compact/)
recipe. The nullifier and Merkle-membership patterns follow the
[Midnight contract examples](https://github.com/midnightntwrk/midnight-docs/tree/main/docs/examples/contracts).

Licensed under Apache-2.0.
