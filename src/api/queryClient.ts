import { QueryCache, QueryClient, notifyManager, type Query, type QueryKey } from '@tanstack/react-query';
import { isAxiosError, type AxiosRequestConfig } from 'axios';

export type ResourceRequestConfig = AxiosRequestConfig & { resourceQueryKey: QueryKey };

// QueryClient configuration matching OpenWiFi standards
export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError(error, owner) {
      if (isAxiosError(error) && error.response?.status === 403 &&
        (error.config as ResourceRequestConfig | undefined)?.resourceQueryKey) {
        clearCacheAfterResourceDenial(owner);
      }
    },
  }),
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30000, // 30 seconds
    },
  },
});

/**
 * Deterministically clears all cached queries and mutations across the application.
 * Called upon logout, session restoration failure, or authentication identity switch
 * to guarantee zero cache retention of permission-sensitive data.
 */
export const clearAuthenticatedQueryCache = (preserveDashboard = false): void => {
  if (preserveDashboard) {
    queryClient.removeQueries({ predicate: ({ queryKey: [family] }) =>
      family !== 'dashboard-summary' && family !== 'dashboard-property-tree',
    });
    queryClient.getMutationCache().clear();
  } else {
    queryClient.clear();
  }
};

function clearCacheAfterResourceDenial(owner: Query<unknown, unknown, unknown>) {
  const cache = queryClient.getQueryCache();
  if (cache.get(owner.queryHash) !== owner) return;

  notifyManager.batch(() => {
    // The query has already received its 403. Keep that error and discard any
    // previously authorized response from a background refetch.
    owner.setState({ data: undefined, dataUpdatedAt: 0, isInvalidated: true });
    const revalidate = new Set<Query>();

    for (const query of cache.getAll()) {
      if (query === owner) continue;
      const { data, fetchStatus } = query.state;
      if (!query.getObserversCount() && fetchStatus === 'idle') {
        cache.remove(query);
      } else if (data !== undefined) {
        // Cancel background fetches holding a pre-denial snapshot so cancellation
        // cannot restore it. Keep the observer and start from an empty cache.
        if (fetchStatus !== 'idle') void query.cancel({ silent: true });
        query.setState({
          data: undefined,
          dataUpdatedAt: 0,
          error: null,
          status: 'pending',
          fetchStatus: 'idle',
          isInvalidated: true,
        });
        if (query.isActive()) revalidate.add(query);
      }
      // Queries with no cached data can finish their own requests and deliver
      // their own result, including another authorization denial.
    }

    queryClient.getMutationCache().clear();
    if (revalidate.size) {
      void queryClient.refetchQueries({ type: 'active', predicate: (query) => revalidate.has(query) });
    }
  });
}

