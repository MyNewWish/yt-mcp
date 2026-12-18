// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * In-memory Durable Objects that run the real classes: key-value storage, one alarm each, and
 * blockConcurrencyWhile as a lock. Alarms don't fire by themselves; tests run them with runAlarms.
 */

/** A Durable Object's state: storage and its alarm. */
export class FakeDurableObjectState {
  readonly data = new Map<string, unknown>();
  alarmAt: number | null = null;
  private gate: Promise<unknown> = Promise.resolve();
  readonly storage = {
    get: async <T>(key: string) => structuredClone(this.data.get(key)) as T | undefined,
    put: async (key: string, value: unknown) => void this.data.set(key, structuredClone(value)),
    delete: async (key: string) => this.data.delete(key),
    deleteAll: async () => this.data.clear(),
    setAlarm: async (at: number | Date) => void (this.alarmAt = Number(at)),
    getAlarm: async () => this.alarmAt,
    deleteAlarm: async () => void (this.alarmAt = null),
  };

  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
    const run = this.gate.then(callback);
    this.gate = run.catch(() => {});
    return run;
  }
}

/** A Durable Object, which may handle alarms. */
interface FakeableObject {
  alarm?(): void | Promise<void>;
}

/** A Durable Object namespace whose objects are created on first use. */
export class FakeDurableObjectNamespace<T extends FakeableObject> {
  readonly objects = new Map<string, T>();
  readonly states = new Map<string, FakeDurableObjectState>();
  /** Object names whose calls fail, as an unreachable object would. */
  readonly failingNames = new Set<string>();

  constructor(private readonly createObject: (state: DurableObjectState) => T) {}

  idFromName(name: string): DurableObjectId {
    return { name, toString: () => name } as unknown as DurableObjectId;
  }

  get(id: DurableObjectId): T {
    const name = (id as unknown as { name: string }).name;
    if (this.failingNames.has(name)) {
      return new Proxy({}, { get: () => async () => Promise.reject(new Error("Durable Object unavailable")) }) as T;
    }
    let object = this.objects.get(name);
    if (!object) {
      const state = new FakeDurableObjectState();
      object = this.createObject(state as unknown as DurableObjectState);
      this.states.set(name, state);
      this.objects.set(name, object);
    }
    return object;
  }

  /** When the named object's alarm is set for, or null. */
  readAlarm(name: string): number | null {
    return this.states.get(name)?.alarmAt ?? null;
  }

  /**
   * Fires alarms in time order, as the runtime would, until none is due by `until` (default: all of
   * them, however far ahead). `setClock`, when given, moves the test clock to each alarm's time before
   * it fires. Returns how many ran. Stops after `maxCount` to catch endless loops.
   */
  async runAlarms({ until = Infinity, maxCount = 500, setClock }: { until?: number; maxCount?: number; setClock?: (at: number) => void } = {}): Promise<number> {
    let count = 0;
    for (;;) {
      const due = [...this.states.entries()].filter(([, s]) => s.alarmAt !== null && s.alarmAt <= until).sort((a, b) => a[1].alarmAt! - b[1].alarmAt!)[0];
      if (!due) return count;
      if (++count > maxCount) throw new Error(`More than ${maxCount} alarms ran; something keeps re-arming.`);
      const [name, state] = due;
      setClock?.(state.alarmAt!);
      state.alarmAt = null;
      await this.objects.get(name)!.alarm?.();
    }
  }
}
