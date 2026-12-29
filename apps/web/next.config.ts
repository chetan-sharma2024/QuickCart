import type { NextConfig } from 'next';

function parseDevOriginHost(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const normalized = trimmed.includes('://') ? trimmed : `http://${trimmed}`;
    const { hostname } = new URL(normalized);
    const unwrapped = hostname.replace(/^\[|\]$/g, '');
    return unwrapped || null;
  } catch {
    return null;
  }
}

function resolveAllowedDevOrigins(): string[] {
  const origins = new Set<string>(['localhost', '127.0.0.1', '::1']);
  const singleCandidates = [process.env.APP_URL, process.env.APP_ORIGIN, process.env.AUTH_URL];
  for (const candidate of singleCandidates) {
    if (!candidate) {
      continue;
    }
    const host = parseDevOriginHost(candidate);
    if (host) {
      origins.add(host);
    }
  }

  const listCandidates = [process.env.ALLOWED_DEV_ORIGINS, process.env.NG_ALLOWED_HOSTS];
  for (const rawList of listCandidates) {
    if (!rawList) {
      continue;
    }
    for (const entry of rawList.split(',')) {
      const host = parseDevOriginHost(entry);
      if (host) {
        origins.add(host);
      }
    }
  }

  return Array.from(origins);
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['mongoose'],
  transpilePackages: ['@quickcart/contracts'],
  allowedDevOrigins: resolveAllowedDevOrigins(),
};

export default nextConfig;
