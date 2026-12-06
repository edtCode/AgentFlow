import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Activity,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  KeyRound,
  LayoutDashboard,
  Menu,
  Moon,
  PanelLeft,
  Plus,
  Sun,
  LogOut,
  Plug,
  Settings2,
  ShieldCheck,
  Workflow,
  ChartNoAxesCombined,
} from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router';
import { useForm } from 'react-hook-form';
import { api, auth, pages, type Schema } from '../lib/api';
import { Button, Empty, Loading, Modal, Page, Problem } from '../components/ui';

export type Role = NonNullable<Schema<'Membership'>['role']>;
const roles = ['VIEWER', 'MEMBER', 'ADMIN', 'OWNER'] as const;
export function permits(role: Role, minimum: Role) {
  return roles.indexOf(role) >= roles.indexOf(minimum);
}
type Workspace = {
  id: string;
  name: string;
  concurrency?: number;
  maxRuns?: number;
};
const WorkspaceContext = createContext<{
  workspace: Workspace;
  user: Schema<'User'>;
  role: Role;
} | null>(null);
export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('Workspace context is missing');
  return {
    ...context,
    id: context.workspace.id,
    can: (minimum: Role) => permits(context.role, minimum),
  };
}

export function Brand() {
  return (
    <Link className="brand" to="/" aria-label="AgentFlow home">
      <span>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden>
          <path
            d="M3 17h5l4-10h4m-5 10h5l3-7"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="19" cy="7" r="2" fill="currentColor" />
        </svg>
      </span>
      <strong>AgentFlow</strong>
    </Link>
  );
}
function readTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}
function subscribeTheme(notify: () => void) {
  window.addEventListener('agentflow-theme-change', notify);
  return () => window.removeEventListener('agentflow-theme-change', notify);
}
export function ThemeSelect({ label = 'Theme' }: { label?: string }) {
  const theme = useSyncExternalStore(subscribeTheme, readTheme);
  const Icon = theme === 'light' ? Sun : Moon;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button className="theme-trigger" aria-label={label} title={label}>
          <Icon size={16} aria-hidden />
          <ChevronDown size={12} aria-hidden />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-content"
          align="end"
          sideOffset={8}
        >
          <DropdownMenu.RadioGroup
            value={theme}
            onValueChange={(value) => {
              document.documentElement.dataset.theme = value;
              localStorage.setItem('agentflow-theme', value);
              window.dispatchEvent(new Event('agentflow-theme-change'));
            }}
          >
            <DropdownMenu.RadioItem value="dark" className="menu-item">
              <Moon size={15} /> Dark theme{' '}
              <DropdownMenu.ItemIndicator className="menu-check">
                <Check size={15} />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.RadioItem>
            <DropdownMenu.RadioItem value="light" className="menu-item">
              <Sun size={15} /> Light theme{' '}
              <DropdownMenu.ItemIndicator className="menu-check">
                <Check size={15} />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.RadioItem>
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function useWorkspaces() {
  return useQuery({
    queryKey: ['workspaces'],
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces', 'get', {
          signal,
          query: { offset, limit: 100 },
        }),
      ),
  });
}
export function useMembers(workspaceId: string) {
  return useQuery({
    queryKey: ['workspace', workspaceId, 'members'],
    queryFn: ({ signal }) =>
      pages((offset) =>
        api('/api/v1/workspaces/{workspaceId}/members', 'get', {
          params: { workspaceId },
          signal,
          query: { offset, limit: 100 },
        }),
      ),
  });
}
export function WorkspaceEntry() {
  const workspaces = useWorkspaces();
  const [creating, setCreating] = useState(false);
  const first = workspaces.data?.[0]?.id;
  if (workspaces.isPending) return <Loading />;
  if (first && !creating) return <Navigate to={`/w/${first}`} replace />;
  return (
    <>
      <header className="public-nav">
        <Brand />
        <ThemeSelect />
      </header>
      <Page
        title="Your workspaces"
        description="Create a workspace to organize workflows, executions and resources."
      >
        <Problem error={workspaces.error} />
        {workspaces.data && (
          <Empty
            title="Start with a workspace"
            icon={Boxes}
            actions={
              <Button variant="primary" onClick={() => setCreating(true)}>
                Create workspace
              </Button>
            }
          >
            A workspace keeps your workflow drafts, execution history, and
            shared resources together.
          </Empty>
        )}
        {creating && <CreateWorkspace close={() => setCreating(false)} />}
      </Page>
    </>
  );
}
function CreateWorkspace({ close }: { close: () => void }) {
  const form = useForm<{ name: string }>();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>();
  const submit = form.handleSubmit(async ({ name }) => {
    try {
      setError(null);
      const workspace = await api('/api/v1/workspaces', 'post', {
        body: { name: name.trim() },
      });
      await cache.invalidateQueries({ queryKey: ['workspaces'] });
      navigate(`/w/${workspace.id}`);
      close();
    } catch (cause) {
      setError(cause);
    }
  });
  return (
    <Modal
      title="Create workspace"
      description="You will be its owner."
      onClose={close}
      locked={form.formState.isSubmitting}
    >
      <form onSubmit={submit} className="form">
        <label>
          Workspace name
          <input
            required
            maxLength={200}
            autoFocus
            {...form.register('name')}
          />
        </label>
        <Problem error={error} />
        <Button
          type="submit"
          variant="primary"
          disabled={form.formState.isSubmitting}
        >
          Create workspace
        </Button>
      </form>
    </Modal>
  );
}

const sections = [
  {
    name: 'Workspace',
    links: [
      { to: '', title: 'Overview', icon: LayoutDashboard },
      { to: '/workflows', title: 'Workflows', icon: Workflow },
      { to: '/runs', title: 'Executions', icon: Activity },
      {
        to: '/approvals',
        title: 'Approvals',
        icon: ShieldCheck,
        role: 'ADMIN',
      },
    ],
  },
  {
    name: 'Resources',
    links: [
      { to: '/templates', title: 'Templates', icon: Boxes },
      { to: '/knowledge', title: 'Knowledge bases', icon: Database },
      {
        to: '/credentials',
        title: 'Credentials',
        icon: KeyRound,
        role: 'ADMIN',
      },
      { to: '/integrations', title: 'Integrations', icon: Plug },
    ],
  },
  {
    name: 'Manage',
    links: [
      { to: '/analytics', title: 'Analytics', icon: ChartNoAxesCombined },
      { to: '/settings', title: 'Settings', icon: Settings2 },
    ],
  },
] satisfies {
  name: string;
  links: { to: string; title: string; icon: typeof Workflow; role?: Role }[];
}[];

export function WorkspaceLayout() {
  const { workspaceId = '' } = useParams();
  return <WorkspaceShell key={workspaceId} workspaceId={workspaceId} />;
}

function WorkspaceShell({ workspaceId }: { workspaceId: string }) {
  const workspaces = useWorkspaces();
  const cache = useQueryClient();
  const profile = useQuery({
    queryKey: ['profile'],
    queryFn: ({ signal }) => api('/api/v1/auth/me', 'get', { signal }),
  });
  const workspace = useQuery({
    queryKey: ['workspace', workspaceId, 'profile'],
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}', 'get', {
        params: { workspaceId },
        signal,
      }),
  });
  const members = useMembers(workspaceId);
  const role = members.data?.find(
    (member) => member.user_id === profile.data?.id,
  )?.role;
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  useEffect(
    () => () => {
      void cache.cancelQueries({ queryKey: ['workspace', workspaceId] });
      cache.removeQueries({ queryKey: ['workspace', workspaceId] });
    },
    [cache, workspaceId],
  );
  async function logout() {
    setSigningOut(true);
    try {
      await api('/api/v1/auth/logout', 'post', {});
    } finally {
      auth.replace(null);
      navigate('/login', { replace: true });
    }
  }
  const error = workspace.error || profile.error || members.error;
  if (error)
    return (
      <Page
        title="Workspace unavailable"
        description="Select an accessible workspace."
      >
        <Problem error={error} />
        <Link className="button" to="/app">
          Back to workspaces
        </Link>
      </Page>
    );
  if (!workspace.data || !profile.data || !members.data) return <Loading />;
  if (!role)
    return (
      <Page
        title="Access unavailable"
        description="Your account has no membership in this workspace."
      >
        <Link to="/app">Back to workspaces</Link>
      </Page>
    );
  const data = workspace.data;
  const current: Workspace = {
    id: workspaceId,
    name: data.name ?? 'Workspace',
    concurrency: data.concurrency,
    maxRuns: data.maxRuns ?? data.max_runs,
  };
  const root = `/w/${workspaceId}`;
  const [, sectionPath, resource] = location.pathname
    .slice(root.length)
    .split('/');
  const section = sections
    .flatMap(({ links }) => links)
    .find(({ to }) => to === `/${sectionPath}`);
  const title = section?.title ?? 'Overview';
  const detail =
    resource &&
    (sectionPath === 'workflows'
      ? 'Editor'
      : sectionPath === 'runs'
        ? 'Run detail'
        : sectionPath === 'knowledge'
          ? 'Documents'
          : '');
  return (
    <WorkspaceContext.Provider
      value={{ workspace: current, role, user: profile.data }}
    >
      <a className="skip" href="#main">
        Skip navigation
      </a>
      <div
        className={`shell ${collapsed ? 'nav-collapsed' : ''} ${mobileOpen ? 'nav-mobile-open' : ''}`}
      >
        <aside
          className="sidebar"
          id="workspace-navigation"
          aria-label="Workspace navigation"
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' &&
              !event.defaultPrevented &&
              mobileOpen
            ) {
              setMobileOpen(false);
              document.getElementById('mobile-nav-toggle')?.focus();
            }
          }}
        >
          <Brand />
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <Button
                className="workspace-trigger"
                aria-label={`Switch workspace: ${current.name}`}
                title={current.name}
              >
                <span className="workspace-initial" aria-hidden>
                  {current.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="workspace-name">{current.name}</span>
                <ChevronDown size={14} aria-hidden />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="menu-content workspace-menu"
                align="start"
                sideOffset={7}
              >
                <DropdownMenu.Label className="menu-label">
                  Workspaces
                </DropdownMenu.Label>
                <DropdownMenu.RadioGroup
                  value={workspaceId}
                  onValueChange={(value) => navigate(`/w/${value}`)}
                >
                  <DropdownMenu.RadioItem
                    value={workspaceId}
                    className="menu-item"
                  >
                    {current.name}
                    <DropdownMenu.ItemIndicator className="menu-check">
                      <Check size={15} />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                  {workspaces.data
                    ?.filter((item) => item.id && item.id !== workspaceId)
                    .map((item) => (
                      <DropdownMenu.RadioItem
                        key={item.id}
                        value={item.id!}
                        className="menu-item"
                      >
                        {item.name}
                      </DropdownMenu.RadioItem>
                    ))}
                </DropdownMenu.RadioGroup>
                <DropdownMenu.Separator className="menu-separator" />
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => setCreating(true)}
                >
                  <Plus size={15} /> Create workspace
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <nav>
            {sections.map((section) => (
              <div className="nav-group" key={section.name}>
                <p>{section.name}</p>
                {section.links
                  .filter(
                    (item) =>
                      !('role' in item) || permits(role, item.role as Role),
                  )
                  .map(({ to, title, icon: Icon }) => (
                    <NavLink
                      key={to}
                      end={!to}
                      to={`${root}${to}`}
                      title={title}
                      onClick={() => {
                        if (!mobileOpen) return;
                        setMobileOpen(false);
                        requestAnimationFrame(() =>
                          document.getElementById('main')?.focus(),
                        );
                      }}
                    >
                      <Icon size={17} aria-hidden />
                      <span>{title}</span>
                    </NavLink>
                  ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-foot">
            <span className="workspace-dot" />
            <span>{role.toLowerCase()} access</span>
          </div>
        </aside>
        <div className="shell-body">
          <header className="topbar">
            <Button
              variant="ghost"
              className="desktop-nav-toggle"
              onClick={() => setCollapsed((value) => !value)}
              aria-label="Toggle navigation"
              aria-expanded={!collapsed}
              aria-controls="workspace-navigation"
            >
              <PanelLeft size={18} />
            </Button>
            <Button
              id="mobile-nav-toggle"
              variant="ghost"
              className="mobile-nav-toggle"
              onClick={() => {
                setMobileOpen(!mobileOpen);
                if (!mobileOpen)
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLButtonElement>('.workspace-trigger')
                      ?.focus(),
                  );
              }}
              aria-label="Toggle navigation"
              aria-expanded={mobileOpen}
              aria-controls="workspace-navigation"
            >
              <Menu size={18} />
            </Button>
            <nav className="crumb" aria-label="Breadcrumb">
              <Link to={root}>{current.name}</Link>
              <ChevronRight size={14} />
              {section && detail ? (
                <>
                  <Link className="crumb-section" to={`${root}${section.to}`}>
                    {title}
                  </Link>
                  <ChevronRight className="crumb-section-divider" size={14} />
                  <span aria-current="page">{detail}</span>
                </>
              ) : (
                <span aria-current="page">{title}</span>
              )}
            </nav>
            <span className="role-tag">{role.toLowerCase()}</span>
            <ThemeSelect />
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                className="account-trigger"
                aria-label="Account menu"
              >
                {(profile.data.email ?? 'A').slice(0, 2).toUpperCase()}
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="menu-content"
                  align="end"
                  sideOffset={8}
                >
                  <DropdownMenu.Label className="menu-label">
                    <strong>{profile.data.email}</strong>
                    <small>
                      {role.toLowerCase()} · {current.name}
                    </small>
                    <code>{profile.data.id}</code>
                  </DropdownMenu.Label>
                  <DropdownMenu.Separator className="menu-separator" />
                  <DropdownMenu.Item className="menu-item" asChild>
                    <Link to={`${root}/settings#account`}>
                      <Settings2 size={15} /> Account settings
                    </Link>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="menu-item"
                    disabled={signingOut}
                    onSelect={() => {
                      void logout().catch(() => undefined);
                    }}
                  >
                    <LogOut size={15} /> Sign out
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </header>
          <main id="main" tabIndex={-1}>
            <Outlet />
          </main>
        </div>
      </div>
      {creating && <CreateWorkspace close={() => setCreating(false)} />}
    </WorkspaceContext.Provider>
  );
}
