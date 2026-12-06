import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { useCommand } from '../components/command';
import {
  Button,
  Empty,
  Json,
  Loading,
  Modal,
  PAGE_SIZE,
  Page,
  Pagination,
  Problem,
  Status,
} from '../components/ui';
import { ApiError, api, type Schema } from '../lib/api';
import { date } from '../lib/format';
import { object } from './schema';

export function decisionBody(
  digest: string,
  reason: string,
): Schema<'ApprovalDecision'> {
  return { digest, ...(reason.trim() ? { reason: reason.trim() } : {}) };
}
export default function Approvals() {
  const { id, can } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') === 'ALL' ? 'ALL' : 'PENDING';
  const runId = params.get('runId') ?? '';
  const selected = params.get('approval');
  const offset = Math.min(
    100_000,
    Math.max(0, Math.floor(Number(params.get('offset')) || 0)),
  );
  const query = useQuery({
    queryKey: ['workspace', id, 'approvals', status, runId, offset],
    enabled: can('ADMIN'),
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/approvals', 'get', {
        params: { workspaceId: id },
        query: { status, runId, offset, limit: PAGE_SIZE },
        signal,
      }),
  });
  function change(patch: Record<string, string>) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  }
  if (!can('ADMIN'))
    return (
      <Page
        title="Approvals"
        description="Workspace administrators can inspect and decide approval requests."
      >
        <Empty title="Administrator access required">
          Ask an administrator to review the proposed action.
        </Empty>
      </Page>
    );
  return (
    <Page
      title="Approvals"
      description="Review the exact action before it can continue. Decisions are final."
    >
      <div className="filters">
        <label>
          Inbox view
          <select
            value={status}
            onChange={(event) =>
              change({ status: event.target.value, offset: '' })
            }
          >
            <option value="PENDING">Pending</option>
            <option value="ALL">All decisions</option>
          </select>
        </label>
        <form
          className="actions"
          key={runId}
          onSubmit={(event) => {
            event.preventDefault();
            change({
              runId: String(
                new FormData(event.currentTarget).get('runId') ?? '',
              ).trim(),
              offset: '',
            });
          }}
        >
          <label>
            Run ID
            <input name="runId" defaultValue={runId} />
          </label>
          <Button type="submit">Filter</Button>
          {runId && (
            <Button onClick={() => change({ runId: '', offset: '' })}>
              Clear run filter
            </Button>
          )}
        </form>
      </div>
      <Problem error={query.error} />
      {query.isPending && <Loading />}
      {query.data?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Action</th>
                <th>Status</th>
                <th>Run</th>
                <th>Expires</th>
                <th>Decision</th>
              </tr>
            </thead>
            <tbody>
              {query.data.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Button
                      variant="ghost"
                      onClick={() => change({ approval: item.id ?? '' })}
                    >
                      {item.actionKey ?? 'Inspect action'}
                    </Button>
                  </td>
                  <td>
                    <Status value={item.status} />
                  </td>
                  <td>
                    <Link to={`/w/${id}/runs/${item.runId}`}>
                      <code>{item.runId?.slice(0, 12)}</code>
                    </Link>
                  </td>
                  <td>{date(item.expiresAt)}</td>
                  <td>{date(item.decidedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        query.data && (
          <Empty
            icon={ShieldCheck}
            title={
              runId || offset
                ? 'No approvals in this view'
                : status === 'ALL'
                  ? 'No approval requests yet'
                  : 'No pending approvals'
            }
          >
            {runId || offset
              ? 'Try clearing the run filter or opening the previous page.'
              : 'Requests appear here when a workflow or agent pauses for approval.'}
          </Empty>
        )
      )}
      {query.data && (offset > 0 || query.data.length >= PAGE_SIZE) && (
        <Pagination
          offset={offset}
          count={query.data.length}
          change={(value) => change({ offset: String(value) })}
        />
      )}
      {selected && (
        <ApprovalDetail
          key={selected}
          approvalId={selected}
          close={() => change({ approval: '' })}
        />
      )}
    </Page>
  );
}

function ApprovalDetail({
  approvalId,
  close,
}: {
  approvalId: string;
  close: () => void;
}) {
  const { id } = useWorkspace();
  const cache = useQueryClient();
  const params = { workspaceId: id, approvalId };
  const key = ['workspace', id, 'approval', approvalId];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api('/api/v1/workspaces/{workspaceId}/approvals/{approvalId}', 'get', {
        params,
        signal,
      }),
  });
  const [reason, setReason] = useState('');
  const command = useCommand<void>();
  const approval = query.data;
  const canDecide =
    approval?.status === 'PENDING' &&
    !!approval.digest &&
    (!approval.expiresAt || Date.parse(approval.expiresAt) > Date.now());
  function decide(action: 'approve' | 'reject') {
    if (!approval?.digest || !canDecide) return;
    const body = decisionBody(approval.digest, reason);
    void command.run(async () => {
      try {
        const result =
          action === 'approve'
            ? await api(
                '/api/v1/workspaces/{workspaceId}/approvals/{approvalId}/approve',
                'post',
                { params, body },
              )
            : await api(
                '/api/v1/workspaces/{workspaceId}/approvals/{approvalId}/reject',
                'post',
                { params, body },
              );
        cache.setQueryData(key, result);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409)
          await cache.invalidateQueries({ queryKey: key });
        throw error;
      } finally {
        await cache.invalidateQueries({
          queryKey: ['workspace', id, 'approvals'],
        });
      }
    });
  }
  const action = object(approval?.action) ? approval.action : {};
  return (
    <Modal
      title="Approval request"
      description="Review the immutable action and parameters before deciding."
      onClose={close}
      locked={command.pending}
    >
      <div className="stack">
        <Problem error={query.error || command.error} />
        {query.isPending && <Loading />}
        {approval && (
          <>
            <div className="approval-meta">
              <Status value={approval.status} />
              <span>
                <strong>Deadline</strong> · {date(approval.expiresAt)}
              </span>
            </div>
            <section className="approval-action">
              <h3>
                Proposed action
                {approval.actionKey ? ` · ${approval.actionKey}` : ''}
              </h3>
              <Json value={approval.action} />
            </section>
            {action.credential || action.credentialRef ? (
              <>
                <h3>Credential reference</h3>
                <Json value={action.credential ?? action.credentialRef} />
              </>
            ) : null}
            <details>
              <summary>Action digest</summary>
              <code className="breakable">{approval.digest}</code>
            </details>
            {approval.reason && <p>Decision reason: {approval.reason}</p>}
            {canDecide ? (
              <>
                <p className="muted">
                  Approval lets the workflow proceed with this action. Rejection
                  fails the waiting node.
                </p>
                <label>
                  Decision reason (optional)
                  <textarea
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <div className="actions">
                  <Button
                    variant="primary"
                    disabled={command.pending}
                    onClick={() => decide('approve')}
                  >
                    Approve action
                  </Button>
                  <Button
                    variant="danger"
                    disabled={command.pending}
                    onClick={() => decide('reject')}
                  >
                    Reject action
                  </Button>
                </div>
              </>
            ) : (
              <p className="muted">
                Decisions cannot be changed. Rejected and expired requests fail
                the waiting node.
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
