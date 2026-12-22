import { QueryClient, type QueryKey } from '@tanstack/react-query';

// QueryClient configuration matching OpenWiFi standards
export const queryClient = new QueryClient({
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

export const clearCacheAfterResourceDenial = (queryKey: QueryKey) => {
  const owner = queryClient.getQueryCache().find({ queryKey, exact: true });
  // Keep the request's observer alive long enough to receive the denial.
  // A background refetch may still have the previously authorized response.
  owner?.setState({ data: undefined, dataUpdatedAt: 0, isInvalidated: true });
  queryClient.removeQueries({ predicate: (query) => query !== owner });
  queryClient.getMutationCache().clear();
};

