export interface ClientGeoPoint {
  lat: number;
  lng: number;
}

export function calculateClientGeoDistanceMeters(from: ClientGeoPoint, to: ClientGeoPoint): number {
  const earthRadiusMeters = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const a =
    sinDLat * sinDLat + Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
}

export function shouldEmitClientGpsSample(params: {
  current: ClientGeoPoint;
  lastSent: { coordinates: ClientGeoPoint; sentAtMs: number } | null;
  nowMs: number;
  minDistanceMeters: number;
  targetIntervalMs: number;
}): boolean {
  if (!params.lastSent) {
    return true;
  }
  if (params.nowMs - params.lastSent.sentAtMs >= params.targetIntervalMs) {
    return true;
  }
  const moved = calculateClientGeoDistanceMeters(params.lastSent.coordinates, params.current);
  return moved >= params.minDistanceMeters;
}

export function formatRelativeAgeLabel(isoTimestamp: string, nowMs: number): string {
  const ts = new Date(isoTimestamp).getTime();
  if (Number.isNaN(ts)) {
    return 'Unknown';
  }
  const diffSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSeconds < 5) {
    return 'Just now';
  }
  if (diffSeconds < 60) {
    return `${diffSeconds}s ago`;
  }
  const mins = Math.floor(diffSeconds / 60);
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  return `${hours}h ago`;
}
