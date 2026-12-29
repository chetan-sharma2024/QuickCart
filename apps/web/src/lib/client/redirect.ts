export function sanitizeClientReturnTo(
  rawReturnTo: string | null | undefined,
  fallback = '/',
): string {
  if (!rawReturnTo) {
    return fallback;
  }
  const trimmed = rawReturnTo.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  if (/[\r\n\t\0]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}
