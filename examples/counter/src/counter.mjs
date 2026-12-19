export function current(count) {
  if (typeof count !== 'number' || !Number.isFinite(count)) {
    throw new TypeError('count must be a finite number');
  }
  return count;
}
