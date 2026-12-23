import { useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api } from '../api/api';
import { useAppDispatch } from '../store';

const COOKIE_BLOCKED =
  'Your browser blocked the sign-in cookie. Use Chrome or Firefox in a normal window.';

/** Only paths on this site: "//host" and "/\host" would leave it. */
function safeNext(next: string | null): string {
  return next && /^\/(?![/\\])/.test(next) ? next : '/dashboard';
}

/**
 * Call after a successful login or registration. Opens the page the host wanted, or returns a
 * message when the browser did not keep the session cookie.
 */
export function useStartSession(): () => Promise<string | null> {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  return useCallback(async () => {
    dispatch(api.util.resetApiState());
    const user = await dispatch(
      api.endpoints.getMe.initiate(undefined, { forceRefetch: true, subscribe: false }),
    ).unwrap();
    if (!user) return COOKIE_BLOCKED;
    await navigate(next, { replace: true });
    return null;
  }, [dispatch, navigate, next]);
}
