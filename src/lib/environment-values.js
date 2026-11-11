export function environmentValueKind(row) {
  if (row['x-freeman-valueType']) return row['x-freeman-valueType'];
  if (row.value !== null && typeof row.value === 'object') return 'object';
  if (['number', 'boolean'].includes(typeof row.value)) return typeof row.value;
  return 'string';
}
export function environmentValueText(value) {
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
}
export function parseEnvironmentValue(raw, kind) {
  if (kind === 'string') return raw;
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error(`Enter a valid JSON ${kind} value.`); }
  if ((kind === 'number' && typeof value === 'number' && Number.isFinite(value)) || (kind === 'boolean' && typeof value === 'boolean') || (kind === 'object' && value !== null && typeof value === 'object')) return value;
  throw new Error(`Enter a valid JSON ${kind} value.`);
}
