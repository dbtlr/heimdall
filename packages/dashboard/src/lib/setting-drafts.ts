import { useSyncExternalStore } from 'react';

// What this browser has started on a section of Hub settings, by the item its
// inspector shows. It outlives the page, so going back, opening another section
// or leaving Hub settings loses no draft; reloading does. It is only ever in
// memory, so a typed secret reaches neither storage nor the address. Only what a
// person does writes it, so the server never holds any.
export const taskStore = <Task>() => {
  const none: ReadonlyMap<string, Task> = new Map();
  let tasks = none;
  const listeners = new Set<() => void>();
  const publish = (next: ReadonlyMap<string, Task>) => {
    tasks = next;
    for (const listener of listeners) {
      listener();
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    clear: () => publish(none),
    get: (item: string) => tasks.get(item),
    set: (item: string, task: Task) => publish(new Map([...tasks, [item, task]])),
    useTasks: () =>
      useSyncExternalStore(
        subscribe,
        () => tasks,
        () => none,
      ),
  };
};
