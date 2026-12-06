import '@fontsource-variable/inter';
import '@fontsource/jetbrains-mono/400.css';
import './styles.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense, lazy, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Link,
  Navigate,
  Outlet,
  RouterProvider,
  createBrowserRouter,
} from 'react-router';
import { WorkspaceEntry, WorkspaceLayout } from './app/workspace';
import { Empty, Loading, Page } from './components/ui';
import { ApiError, auth } from './lib/api';

const Landing = lazy(() => import('./app/public'));
const SignIn = lazy(() => import('./app/auth'));
const Analytics = lazy(() => import('./features/analytics'));
const Overview = lazy(() =>
  import('./features/analytics').then((module) => ({
    default: module.Overview,
  })),
);
const Workflows = lazy(() => import('./features/workflows'));
const Editor = lazy(() => import('./features/editor'));
const Runs = lazy(() => import('./features/runs'));
const RunDetails = lazy(() =>
  import('./features/runs').then((module) => ({ default: module.RunDetails })),
);
const Approvals = lazy(() => import('./features/approvals'));
const Credentials = lazy(() => import('./features/credentials'));
const Knowledge = lazy(() => import('./features/knowledge'));
const KnowledgeDetails = lazy(() =>
  import('./features/knowledge').then((module) => ({
    default: module.KnowledgeDetails,
  })),
);
const Integrations = lazy(() => import('./features/integrations'));
const Templates = lazy(() => import('./features/templates'));
const Settings = lazy(() => import('./features/settings'));

const cache = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (count, error) =>
        count < 1 &&
        (!(error instanceof ApiError) ||
          error.status === 0 ||
          error.status >= 500),
    },
  },
});
auth.subscribe(() => {
  if (!auth.signedIn()) {
    void cache.cancelQueries();
    cache.clear();
  }
});

function Protected() {
  const signedIn = useSyncExternalStore(auth.subscribe, auth.signedIn);
  return signedIn ? <Outlet /> : <Navigate to="/login" replace />;
}
function Missing({ failure = false }: { failure?: boolean }) {
  return (
    <Page
      title={failure ? 'This page could not load' : 'Page not found'}
      description={
        failure
          ? 'Return to your workspace or sign in again.'
          : 'Check the address or open your workspace.'
      }
    >
      <Empty title={failure ? 'Something went wrong' : 'Unknown route'}>
        <Link className="button" to="/app">
          Open workspace
        </Link>
      </Empty>
    </Page>
  );
}

const router = createBrowserRouter([
  {
    element: (
      <Suspense fallback={<Loading />}>
        <Outlet />
      </Suspense>
    ),
    errorElement: <Missing failure />,
    children: [
      { path: '/', element: <Landing /> },
      { path: '/login', element: <SignIn key="login" /> },
      { path: '/register', element: <SignIn key="register" register /> },
      {
        element: <Protected />,
        children: [
          { path: '/app', element: <WorkspaceEntry /> },
          {
            path: '/w/:workspaceId',
            element: <WorkspaceLayout />,
            children: [
              { index: true, element: <Overview /> },
              { path: 'workflows', element: <Workflows /> },
              { path: 'workflows/:workflowId', element: <Editor /> },
              { path: 'runs', element: <Runs /> },
              { path: 'runs/:runId', element: <RunDetails /> },
              { path: 'approvals', element: <Approvals /> },
              { path: 'credentials', element: <Credentials /> },
              { path: 'knowledge', element: <Knowledge /> },
              { path: 'knowledge/:baseId', element: <KnowledgeDetails /> },
              { path: 'integrations', element: <Integrations /> },
              { path: 'analytics', element: <Analytics /> },
              { path: 'templates', element: <Templates /> },
              { path: 'settings', element: <Settings /> },
            ],
          },
        ],
      },
      { path: '*', element: <Missing /> },
    ],
  },
]);

document.documentElement.dataset.theme =
  localStorage.getItem('agentflow-theme') === 'light' ? 'light' : 'dark';
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={cache}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
