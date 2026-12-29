import { LoginView } from '@/components/identity/LoginView';
import { sanitizeSameOriginReturnTo } from '@/lib/server/identity-context';
import { isGoogleOAuthConfigured } from '@/lib/server/session';

type SearchParamValue = string | string[] | undefined;

function firstParam(value: SearchParamValue): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const params = await searchParams;
  const rawReturnTo = firstParam(params['returnTo']);
  const safeReturnTo = sanitizeSameOriginReturnTo(rawReturnTo, '/');
  const initialError = firstParam(params['error']);
  const initialReason = firstParam(params['reason']);

  return (
    <LoginView
      googleEnabled={isGoogleOAuthConfigured()}
      initialReturnTo={safeReturnTo}
      {...(initialError ? { initialError } : {})}
      {...(initialReason ? { initialReason } : {})}
    />
  );
}
