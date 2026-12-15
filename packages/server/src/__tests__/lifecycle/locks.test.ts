/**
 * Spec 014 FR-010/FR-012: bounded lock acquisition for the backup broker.
 *
 * `tryRunExclusive` is what lets the broker take ONE participant's lock at a
 * time and never wait while holding another, so it cannot join a lock-order
 * cycle. The property that matters most is the last test here: a waiter that
 * gave up must never be handed the lock later, or the key leaks for good.
 */
import { describe, it, expect } from 'bun:test';
import { DeploymentLocks } from '../../services/core/jobs';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('DeploymentLocks.tryRunExclusive', () => {
  it('runs immediately on a free key', async () => {
    const locks = new DeploymentLocks();
    const r = await locks.tryRunExclusive('a', 0, async () => 42);
    expect(r).toEqual({ ran: true, value: 42 });
    expect(locks.isHeld('a')).toBe(false);
  });

  it('with waitMs=0 on a held key returns ran:false without running fn', async () => {
    const locks = new DeploymentLocks();
    const gate = deferred();
    const holder = locks.runExclusive('a', () => gate.promise);
    let ran = false;
    const r = await locks.tryRunExclusive('a', 0, async () => { ran = true; });
    expect(r).toEqual({ ran: false });
    expect(ran).toBe(false);
    gate.resolve();
    await holder;
    expect(locks.isHeld('a')).toBe(false);
  });

  it('runs after the holder when the key is released within the wait', async () => {
    const locks = new DeploymentLocks();
    const gate = deferred();
    const order: string[] = [];
    const holder = locks.runExclusive('a', async () => { await gate.promise; order.push('holder'); });
    const waiter = locks.tryRunExclusive('a', 2000, async () => { order.push('waiter'); return 'ok'; });
    setTimeout(() => gate.resolve(), 20);
    await holder;
    expect(await waiter).toEqual({ ran: true, value: 'ok' });
    expect(order).toEqual(['holder', 'waiter']);
    expect(locks.isHeld('a')).toBe(false);
  });

  it('a timed-out waiter is never handed the lock later (no leak)', async () => {
    const locks = new DeploymentLocks();
    const gate = deferred();
    const holder = locks.runExclusive('a', () => gate.promise);
    let lateRun = false;
    const r = await locks.tryRunExclusive('a', 20, async () => { lateRun = true; });
    expect(r).toEqual({ ran: false });
    gate.resolve();
    await holder;
    // The key must be FREE now: had the expired waiter stayed queued, release()
    // would have handed it over and nobody would ever release it.
    expect(locks.isHeld('a')).toBe(false);
    expect(lateRun).toBe(false);
    expect(await locks.tryRunExclusive('a', 0, async () => 'again')).toEqual({ ran: true, value: 'again' });
  });

  it('a held key does not affect another key', async () => {
    const locks = new DeploymentLocks();
    const gate = deferred();
    const holder = locks.runExclusive('a', () => gate.promise);
    expect(await locks.tryRunExclusive('b', 0, async () => 'b')).toEqual({ ran: true, value: 'b' });
    gate.resolve();
    await holder;
  });

  it('releases the key when fn throws', async () => {
    const locks = new DeploymentLocks();
    await expect(locks.tryRunExclusive('a', 0, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(locks.isHeld('a')).toBe(false);
  });
});
