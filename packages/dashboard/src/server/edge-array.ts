// `edges` as a PostgreSQL array of times, for width_bucket to find the bucket
// each time falls in by binary search, as no join by range could.
export const edgeArray = (edges: readonly number[]) =>
  `{${edges.map((t) => new Date(t).toISOString()).join(',')}}`;
