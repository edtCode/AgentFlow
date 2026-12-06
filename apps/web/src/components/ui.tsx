import * as Dialog from '@radix-ui/react-dialog';
import { cva, type VariantProps } from 'class-variance-authority';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Clock3,
  FastForward,
  Inbox,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { label } from '../lib/format';

const button = cva('button', {
  variants: {
    variant: {
      primary: 'button-primary',
      secondary: '',
      danger: 'button-danger',
      ghost: 'button-ghost',
    },
  },
  defaultVariants: { variant: 'secondary' },
});
export function Button({
  variant,
  className,
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>) {
  return (
    <button
      type={type}
      className={cn(button({ variant }), className)}
      {...props}
    />
  );
}

export function Modal({
  title,
  description,
  onClose,
  children,
  locked = false,
}: {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
  locked?: boolean;
}) {
  const previousFocus = useRef(document.activeElement);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !locked) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog"
          onCloseAutoFocus={(event) => {
            const previous = previousFocus.current;
            if (
              previous instanceof HTMLElement &&
              previous.isConnected &&
              previous !== document.body
            ) {
              event.preventDefault();
              previous.focus();
            }
          }}
        >
          <Dialog.Title className="dialog-title">{title}</Dialog.Title>
          <Dialog.Description>{description}</Dialog.Description>
          <Dialog.Close asChild>
            <Button
              variant="ghost"
              className="dialog-close"
              aria-label="Close dialog"
              disabled={locked}
            >
              <X size={17} />
            </Button>
          </Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · AgentFlow`;
  }, [title]);
  return (
    <section className="page">
      <header className="page-heading">
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const info = error instanceof ApiError ? error : undefined;
  const message =
    info?.message ??
    (error instanceof Error && error.name === 'FormError'
      ? error.message
      : 'Something went wrong. Try again.');
  return (
    <div className="problem" role="alert">
      <AlertCircle size={17} />
      <div>
        {message}
        {info?.fields.length ? (
          <div>Fields: {info.fields.join(', ')}</div>
        ) : null}
        {info?.code || info?.requestId ? (
          <small>
            {[info.code, info.requestId && `Request ${info.requestId}`]
              .filter(Boolean)
              .join(' · ')}
          </small>
        ) : null}
      </div>
    </div>
  );
}

export function formError(message: string) {
  return Object.assign(new Error(message), { name: 'FormError' });
}

export function Loading({ label: text = 'Loading' }: { label?: string }) {
  return (
    <div className="loading" role="status" aria-label={text}>
      <div />
      <div />
      <div />
    </div>
  );
}

export function Empty({
  title,
  children,
  icon: Icon = Inbox,
  actions,
}: {
  title: string;
  children: ReactNode;
  icon?: typeof Inbox;
  actions?: ReactNode;
}) {
  return (
    <section className="empty">
      <span className="empty-icon">
        <Icon size={21} aria-hidden />
      </span>
      <div>
        <h2>{title}</h2>
        <div className="empty-message">{children}</div>
      </div>
      {actions && <div className="actions empty-actions">{actions}</div>}
    </section>
  );
}

const statusIcons: Record<string, typeof Circle> = {
  SUCCEEDED: CheckCircle2,
  APPROVED: CheckCircle2,
  FAILED: AlertCircle,
  REJECTED: X,
  EXPIRED: Clock3,
  READY: Play,
  RUNNING: Play,
  WAITING: Pause,
  PENDING: Clock3,
  QUEUED: Clock3,
  SKIPPED: FastForward,
  CANCELLED: Square,
  RETRY_SCHEDULED: RotateCcw,
  APPROVAL: ShieldCheck,
  REQUIRES_RECONCILIATION: Search,
  LIVE: Wifi,
  RECONNECTING: RotateCcw,
  DISCONNECTED: WifiOff,
};
export function Status({ value }: { value?: string | null }) {
  const status = value ?? 'UNKNOWN';
  const Icon = statusIcons[status] ?? Circle;
  return (
    <span className={`status status-${status.toLowerCase()}`}>
      <Icon size={13} aria-hidden />
      {status === 'APPROVAL' ? 'Awaiting approval' : label(status)}
    </span>
  );
}

export function Json({ value }: { value: unknown }) {
  return value === undefined || value === null ? (
    <span className="muted">Unavailable</span>
  ) : (
    <pre>{JSON.stringify(value, null, 2)}</pre>
  );
}

export const PAGE_SIZE = 25;
export function Pagination({
  offset,
  count,
  change,
}: {
  offset: number;
  count: number;
  change: (offset: number) => void;
}) {
  return (
    <div className="pagination">
      <Button
        onClick={() => change(Math.max(0, offset - PAGE_SIZE))}
        disabled={offset === 0}
      >
        Previous
      </Button>
      <span>Page {Math.floor(offset / PAGE_SIZE) + 1}</span>
      <Button
        onClick={() => change(offset + PAGE_SIZE)}
        disabled={count < PAGE_SIZE || offset >= 100_000}
      >
        Next
      </Button>
    </div>
  );
}
