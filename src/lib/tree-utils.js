export function isFolder(item) {
  return Array.isArray(item?.item);
}

export function methodOf(item) {
  const request = item?.request;
  if (!request) return '';
  if (typeof request === 'string') return 'GET';
  return request.method ?? 'GET';
}
