import { Link } from 'react-router';
import { useWorkspace } from '../app/workspace';
import { Status } from '../components/ui';
import type { Schema } from '../lib/api';
import { date, duration } from '../lib/format';

export function RunTable({
  entries,
  workflows,
}: {
  entries: Schema<'Run'>[];
  workflows?: Schema<'WorkflowEntity'>[];
}) {
  const { id } = useWorkspace();
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Run ID</th>
            <th>Status</th>
            <th>Workflow</th>
            <th>Created</th>
            <th>Elapsed</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((run) => (
            <tr key={run.id}>
              <td>
                <Link to={`/w/${id}/runs/${run.id}`}>
                  <code title={run.id}>{run.id?.slice(0, 12)}</code>
                </Link>
              </td>
              <td>
                <Status value={run.status} />
              </td>
              <td>
                <Link to={`/w/${id}/workflows/${run.workflow_id}`}>
                  {workflows?.find(
                    (workflow) => workflow.id === run.workflow_id,
                  )?.name ?? (
                    <code title={run.workflow_id}>
                      {run.workflow_id?.slice(0, 12)}
                    </code>
                  )}
                </Link>
              </td>
              <td>{date(run.created_at)}</td>
              <td
                title={
                  run.finished_at
                    ? `Finished ${date(run.finished_at)}`
                    : undefined
                }
              >
                {duration(
                  Date.parse(run.finished_at ?? '') -
                    Date.parse(run.created_at ?? ''),
                  '—',
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
