import type { SQL } from 'bun';

// A test's view of how many SQL statements a read sends, counting those sent
// inside a transaction it begins, such as a snapshot. Only tagged-template
// calls count, so building a fragment with `sql(value)` does not.
export const countingSql = (sql: SQL): { sql: SQL; statements: () => number } => {
  let statements = 0;
  const wrap = (target: SQL): SQL =>
    new Proxy(target, {
      apply: (fn, _this, args: unknown[]) => {
        const [first] = args;
        if (Array.isArray(first) && 'raw' in first) {
          statements += 1;
        }
        return Reflect.apply(fn, target, args);
      },
      get: (held, property) => {
        const value: unknown = Reflect.get(held, property, held);
        if (property === 'begin' && typeof value === 'function') {
          return (...args: unknown[]) => {
            const work: unknown = args.at(-1);
            if (typeof work !== 'function') {
              return Reflect.apply(value, held, args);
            }
            return Reflect.apply(value, held, [
              ...args.slice(0, -1),
              (tx: SQL): unknown => Reflect.apply(work, undefined, [wrap(tx)]),
            ]);
          };
        }
        return typeof value === 'function' ? value.bind(held) : value;
      },
    });
  return { sql: wrap(sql), statements: () => statements };
};
