import { useState } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { api, useGetMeQuery, useLogoutMutation } from '../api/api';
import { errorMessage } from '../api/baseQuery';
import { forgetSaves, settleSaves } from '../editor/saveQueue';
import { useAppDispatch } from '../store';
import { Button } from './Button';

/**
 * Layout for every host page: shows it to logged-in hosts and sends others to the login page.
 * `bare` leaves out the site header, for the big screen.
 */
export function RequireAuth({ bare = false }: { bare?: boolean }) {
  const location = useLocation();
  const dispatch = useAppDispatch();
  const [loggedOut, setLoggedOut] = useState(false);
  const {
    data: user,
    isError,
    error,
    isFetching,
    refetch,
  } = useGetMeQuery(undefined, {
    skip: loggedOut,
  });
  const [logout, { isError: logoutFailed }] = useLogoutMutation();
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  async function handleLogout() {
    setIsLoggingOut(true);
    // Before the cookies are gone, because afterwards the server refuses to save.
    const saved = await settleSaves();
    const proceed =
      saved || window.confirm('Your latest changes could not be saved. Log out anyway?');
    const { error: failure } = proceed ? await logout() : { error: 'cancelled' };
    setIsLoggingOut(false);
    if (failure) return;
    forgetSaves();
    setLoggedOut(true);
    // The next host on this browser must not see this one's quizzes.
    dispatch(api.util.resetApiState());
  }

  if (loggedOut) return <Navigate to="/" replace />;
  if (user === null) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (user && bare) return <Outlet />;
  if (user) {
    return (
      <>
        <header className="border-b border-line bg-white">
          <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-2">
            <Link to="/dashboard" className="text-lg font-extrabold">
              QuizArena
            </Link>
            <span className="ml-auto truncate text-ink-soft">
              {logoutFailed ? "Couldn't log out. Try again." : user.name}
            </span>
            <Button tone="secondary" disabled={isLoggingOut} onClick={() => void handleLogout()}>
              Log out
            </Button>
          </div>
        </header>
        <Outlet />
      </>
    );
  }
  if (isError) {
    return (
      <main className="mx-auto grid min-h-dvh max-w-md place-content-center gap-4 p-6 text-center">
        <p role="alert">{errorMessage(error)}</p>
        <Button disabled={isFetching} onClick={() => void refetch()}>
          Try again
        </Button>
      </main>
    );
  }
  return <PageSkeleton />;
}

export function PageSkeleton() {
  return (
    <main className="mx-auto grid max-w-6xl gap-4 p-4 pt-8" role="status" aria-label="Loading">
      <div className="h-9 w-56 rounded-lg bg-line/60 motion-safe:animate-pulse" />
      <div className="h-40 rounded-lg bg-line/40 motion-safe:animate-pulse" />
    </main>
  );
}
