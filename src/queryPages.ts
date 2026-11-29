/**
 * Fetch all rows even when PostgREST enforces its per-response row cap.
 * The supplied query must have deterministic ordering before `.range()`.
 */
export async function readAllPages<T>(
  query: (start: number, end: number) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
  pageSize = 500,
): Promise<T[]> {
  const all: T[] = [];
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await query(start, start + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return all;
}
