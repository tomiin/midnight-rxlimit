import { describe, it, expect } from 'vitest';
import { deploy, key, actorId, patientId } from '../simulator.js';

const SERIAL_A = key('script-aaa');
const SERIAL_B = key('script-bbb');

describe('RxLimit — registry', () => {
  it('the deployer becomes the authority and can configure the registry', () => {
    const { sim, doctorId } = deploy();
    expect(sim.isPrescriber(doctorId)).toBe(true);
  });

  it('a stranger cannot register a prescriber', () => {
    const { sim } = deploy();
    sim.actor('stranger', key('stranger'));
    expect(() => sim.as('stranger').registerPrescriber(actorId(key('rogue'))))
      .toThrow(/not the registry authority/);
  });

  it('a revoked prescriber can no longer issue', () => {
    const { sim, drugClass, doctorId } = deploy();
    sim.as('authority').revokePrescriber(doctorId);
    expect(sim.isPrescriber(doctorId)).toBe(false);
    expect(() => sim.as('doctor').issuePrescription(patientId(key('alice')), SERIAL_A, drugClass))
      .toThrow(/not a registered prescriber/);
  });
});

describe('RxLimit — issuing', () => {
  it('a registered prescriber can issue a prescription', () => {
    const { sim, drugClass } = deploy();
    sim.as('doctor').issuePrescription(patientId(key('alice')), SERIAL_A, drugClass);
    expect(sim.getLedger().issuedCount).toBe(1n);
  });

  it('a stranger cannot issue', () => {
    const { sim, drugClass } = deploy();
    sim.actor('stranger', key('stranger'));
    expect(() => sim.as('stranger').issuePrescription(patientId(key('alice')), SERIAL_A, drugClass))
      .toThrow(/not a registered prescriber/);
  });

  it('cannot issue against an unconfigured drug class', () => {
    const { sim } = deploy();
    expect(() => sim.as('doctor').issuePrescription(patientId(key('alice')), SERIAL_A, 99n))
      .toThrow(/drug class not configured/);
  });
});

describe('RxLimit — dispensing', () => {
  it('a patient can fill a prescription issued to them', () => {
    const { sim, drugClass } = deploy();
    const aliceSk = key('alice');
    sim.actor('alice', aliceSk, SERIAL_A);
    sim.as('doctor').issuePrescription(patientId(aliceSk), SERIAL_A, drugClass);

    sim.as('alice').dispense(drugClass);
    expect(sim.getLedger().dispensedCount).toBe(1n);
  });

  it('THE SAME PRESCRIPTION CANNOT BE FILLED TWICE', () => {
    const { sim, drugClass } = deploy();
    const aliceSk = key('alice');
    sim.actor('alice', aliceSk, SERIAL_A);
    sim.as('doctor').issuePrescription(patientId(aliceSk), SERIAL_A, drugClass);

    sim.as('alice').dispense(drugClass);
    expect(() => sim.as('alice').dispense(drugClass)).toThrow(/already dispensed/);
    expect(sim.getLedger().dispensedCount).toBe(1n);
  });

  it('a prescription issued to someone else cannot be filled', () => {
    const { sim, drugClass } = deploy();
    sim.as('doctor').issuePrescription(patientId(key('alice')), SERIAL_A, drugClass);
    sim.actor('bob', key('bob'), SERIAL_A);
    expect(() => sim.as('bob').dispense(drugClass)).toThrow(/no such prescription/);
  });

  it('a prescription that was never issued cannot be filled', () => {
    const { sim, drugClass } = deploy();
    sim.actor('alice', key('alice'), SERIAL_A);
    expect(() => sim.as('alice').dispense(drugClass)).toThrow(/no such prescription/);
  });
});

describe('RxLimit — period quota', () => {
  it('allows up to the class limit, then refuses', () => {
    const { sim, drugClass } = deploy({ limit: 2n });
    const aliceSk = key('alice');
    const s1 = key('s1'), s2 = key('s2'), s3 = key('s3');

    sim.actor('alice', aliceSk);
    for (const s of [s1, s2, s3]) {
      sim.as('doctor').issuePrescription(patientId(aliceSk), s, drugClass);
    }

    sim.holding('alice', s1).as('alice').dispense(drugClass);
    sim.holding('alice', s2).as('alice').dispense(drugClass);

    expect(() => sim.holding('alice', s3).as('alice').dispense(drugClass))
      .toThrow(/period limit reached/);
    expect(sim.getLedger().dispensedCount).toBe(2n);
  });

  it('advancing the period resets the quota', () => {
    const { sim, drugClass } = deploy({ limit: 1n });
    const aliceSk = key('alice');
    const s1 = key('s1'), s2 = key('s2');

    sim.actor('alice', aliceSk);
    sim.as('doctor').issuePrescription(patientId(aliceSk), s1, drugClass);
    sim.as('doctor').issuePrescription(patientId(aliceSk), s2, drugClass);

    sim.holding('alice', s1).as('alice').dispense(drugClass);
    expect(() => sim.holding('alice', s2).as('alice').dispense(drugClass))
      .toThrow(/period limit reached/);

    sim.as('authority').advancePeriod();
    sim.holding('alice', s2).as('alice').dispense(drugClass);
    expect(sim.getLedger().dispensedCount).toBe(2n);
  });

  it("one patient's quota does not affect another's", () => {
    const { sim, drugClass } = deploy({ limit: 1n });
    const aliceSk = key('alice'), bobSk = key('bob');
    sim.actor('alice', aliceSk, SERIAL_A).actor('bob', bobSk, SERIAL_B);

    sim.as('doctor').issuePrescription(patientId(aliceSk), SERIAL_A, drugClass);
    sim.as('doctor').issuePrescription(patientId(bobSk), SERIAL_B, drugClass);

    sim.as('alice').dispense(drugClass);
    sim.as('bob').dispense(drugClass);
    expect(sim.getLedger().dispensedCount).toBe(2n);
  });
});

describe('RxLimit — domain separation', () => {
  it('the patient id and the actor id from one key are different values', () => {
    const sk = key('same-person');
    expect(Buffer.from(patientId(sk)).toString('hex'))
      .not.toBe(Buffer.from(actorId(sk)).toString('hex'));
  });
});
