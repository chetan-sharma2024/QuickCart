import { VerifyEmailView } from '@/components/identity/VerifyEmailView';

export const dynamic = 'force-dynamic';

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

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const params = await searchParams;
  const initialToken = firstParam(params['token']);
  const initialEmail = firstParam(params['email']);

  return (
    <VerifyEmailView
      {...(initialToken ? { initialToken } : {})}
      {...(initialEmail ? { initialEmail } : {})}
    />
  );
}
