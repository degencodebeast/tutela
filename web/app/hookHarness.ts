// A small stand-in for React's hooks, for panel tests that need a panel's effects and state to run (no DOM library is
// installed, and renderToStaticMarkup runs no effects). A test mocks "react" with `reactWithRuntime`, then `mount` calls
// a panel as a function and keeps its state between renders. Only what the panels use exists: useState, useEffect,
// useRef, useCallback, and useSyncExternalStore (read on each render; it subscribes once). Children components are not expanded: a test finds the panel's own elements in the returned tree.
import type { ReactElement, ReactNode } from "react";

type EffectSlot = { deps: unknown[] | undefined; cleanup: (() => void) | void };
type Fiber = { hooks: unknown[]; index: number; pending: Array<() => void>; dirty: boolean; run: () => void };
let current: Fiber | null = null;

const sameDeps = (a: unknown[] | undefined, b: unknown[] | undefined) => a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

export function reactWithRuntime<T extends object>(actual: T): T {
  const fiber = () => {
    if (!current) throw new Error("a hook ran outside a mounted panel");
    return current;
  };
  return {
    ...actual,
    useState<S>(initial: S | (() => S)) {
      const f = fiber();
      const i = f.index++;
      if (!(i in f.hooks)) f.hooks[i] = typeof initial === "function" ? (initial as () => S)() : initial;
      const set = (next: S | ((prev: S) => S)) => {
        const prev = f.hooks[i] as S;
        const value = typeof next === "function" ? (next as (p: S) => S)(prev) : next;
        if (Object.is(prev, value)) return;
        f.hooks[i] = value;
        f.dirty = true;
        queueMicrotask(f.run);
      };
      return [f.hooks[i] as S, set];
    },
    useSyncExternalStore<S>(subscribe: unknown, getSnapshot: () => S) {
      const f = fiber();
      const i = f.index++;
      // Subscribes once, as React does; a change draws the panel again.
      if (!(i in f.hooks)) {
        const cleanup = typeof subscribe === "function" ? (subscribe as (changed: () => void) => () => void)(() => {
          f.dirty = true;
          queueMicrotask(f.run);
        }) : undefined;
        f.hooks[i] = { deps: [], cleanup } satisfies EffectSlot;
      }
      return getSnapshot();
    },
    useRef<R>(initial: R) {
      const f = fiber();
      const i = f.index++;
      if (!(i in f.hooks)) f.hooks[i] = { current: initial };
      return f.hooks[i] as { current: R };
    },
    useCallback<F>(fn: F, deps: unknown[]) {
      const f = fiber();
      const i = f.index++;
      const slot = f.hooks[i] as { fn: F; deps: unknown[] } | undefined;
      if (slot && sameDeps(slot.deps, deps)) return slot.fn;
      f.hooks[i] = { fn, deps };
      return fn;
    },
    useEffect(effect: () => (() => void) | void, deps?: unknown[]) {
      const f = fiber();
      const i = f.index++;
      const slot = f.hooks[i] as EffectSlot | undefined;
      if (slot && sameDeps(slot.deps, deps)) return;
      f.pending.push(() => {
        if (slot?.cleanup) slot.cleanup();
        f.hooks[i] = { deps, cleanup: effect() } satisfies EffectSlot;
      });
      f.hooks[i] = { deps: slot?.deps, cleanup: slot?.cleanup } satisfies EffectSlot;
    },
  } as T;
}

export type Mounted = {
  /** The panel's latest output. */
  tree: () => ReactNode;
  /** Draws the panel again, as when its parent draws it again: change the props object first. */
  render: () => void;
  /** Runs the queued state changes and effects, and waits for the promises that are already resolved. */
  settle: () => Promise<void>;
  /** Runs every effect cleanup, as React does when the panel leaves the screen. */
  unmount: () => void;
};

/** Calls `panel(props)` and keeps its hook state. Effects run after each render, as in React. */
export function mount<P>(panel: (props: P) => ReactElement | null, props: P): Mounted {
  let output: ReactNode = null;
  const f: Fiber = {
    hooks: [],
    index: 0,
    pending: [],
    dirty: false,
    run: () => {
      if (!f.dirty) return;
      f.dirty = false;
      f.index = 0;
      current = f;
      try {
        output = panel(props);
      } finally {
        current = null;
      }
      const effects = f.pending.splice(0);
      for (const e of effects) e();
    },
  };
  f.dirty = true;
  f.run();
  return {
    unmount: () => {
      for (const h of f.hooks) {
        const slot = h as Partial<EffectSlot> | null;
        if (slot && typeof slot === "object" && typeof slot.cleanup === "function") slot.cleanup();
      }
    },
    tree: () => output,
    render: () => {
      f.dirty = true;
      f.run();
    },
    settle: async () => {
      for (let n = 0; n < 20; n++) {
        await Promise.resolve();
        f.run();
      }
    },
  };
}

type Props = Record<string, unknown> & { children?: ReactNode };

/** The first element in the tree that the predicate accepts. */
export function find(node: ReactNode, want: (props: Props, type: unknown) => boolean): { props: Props } {
  const walk = (n: ReactNode): { props: Props } | null => {
    if (Array.isArray(n)) {
      for (const c of n) {
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof n !== "object" || n === null || !("props" in n)) return null;
    const el = n as ReactElement<Props>;
    if (want(el.props, el.type)) return el;
    return walk(el.props.children);
  };
  const hit = walk(node);
  if (!hit) throw new Error("element not found in the panel output");
  return hit;
}
