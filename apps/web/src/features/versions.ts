import { useQuery } from '@tanstack/react-query';
import { api, pages, workspaceResource } from '../lib/api';

export function useVersions(
  workspaceId: string,
  workflowId: string,
  enabled = true,
) {
  return useQuery({
    queryKey: ['workspace', workspaceId, 'versions', workflowId],
    enabled,
    queryFn: async ({ signal }) => {
      const versions = await pages((offset) =>
        api('/api/v1/workflows/{workflowId}/versions', 'get', {
          params: { workflowId },
          signal,
          query: { limit: 100, offset },
        }),
      );
      return versions.map((version) => workspaceResource(workspaceId, version));
    },
  });
}
