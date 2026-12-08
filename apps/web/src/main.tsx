import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, Navigate, Outlet, RouterProvider, ScrollRestoration, useRouteError } from 'react-router';
import { ConsoleShell, PageLoading } from './components/Shell.tsx';
import { applyAppearance, ChainTickProvider } from './lib/hooks.tsx';
import { SessionProvider } from './lib/session.tsx';
import { WalletProvider } from './lib/wallet.tsx';
import './styles/index.css';

const Home = lazy(() => import('./pages/Home.tsx'));
const SignIn = lazy(() => import('./pages/SignIn.tsx'));
const Events = lazy(() => import('./pages/Events.tsx'));
const CreateEvent = lazy(() => import('./pages/CreateEvent.tsx'));
const ManageEvent = lazy(() => import('./pages/ManageEvent.tsx'));
const Door = lazy(() => import('./pages/Door.tsx'));

applyAppearance();

function lazyPage(node: ReactNode) {
  return <Suspense fallback={<PageLoading />}>{node}</Suspense>;
}

function RouteError({ missing = false }: { missing?: boolean }) {
  const error = useRouteError() as { status?: number; statusText?: string; message?: string } | undefined;
  const notFound = missing || error?.status === 404;
  return (
    <ConsoleShell>
      <div className="mx-auto max-w-md pt-10 text-center">
        <p className="font-mono text-sm text-[var(--t-muted)]">{notFound ? '404' : 'Error'}</p>
        <h1 className="display mt-2 text-3xl">{notFound ? 'No such page' : 'Something broke'}</h1>
        <p className="mt-3 text-[var(--t-muted)]">{notFound ? 'That address is not part of the Zylo console.' : (error?.message ?? error?.statusText ?? 'Unexpected error.')}</p>
        <Link to="/" className="btn btn-primary mt-6 no-underline">
          Back to the console
        </Link>
      </div>
    </ConsoleShell>
  );
}

function Root() {
  return (
    <>
      <ScrollRestoration />
      <Outlet />
    </>
  );
}

const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: <RouteError />,
    children: [
      { path: '/', element: lazyPage(<Home />) },
      { path: '/signin', element: lazyPage(<SignIn />) },
      { path: '/events', element: lazyPage(<Events />) },
      { path: '/events/:eventId', element: lazyPage(<ManageEvent />) },
      { path: '/create', element: lazyPage(<CreateEvent />) },
      { path: '/door', element: lazyPage(<Door />) },
      // Old paths from the guest-facing prototype.
      { path: '/venue', element: <Navigate to="/door" replace /> },
      { path: '/organizer', element: <Navigate to="/events" replace /> },
      { path: '*', element: <RouteError missing /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WalletProvider>
      <ChainTickProvider>
        <SessionProvider>
          <RouterProvider router={router} />
        </SessionProvider>
      </ChainTickProvider>
    </WalletProvider>
  </StrictMode>,
);
