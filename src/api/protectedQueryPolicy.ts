import { isAuthorizationError } from './errors';

type QueryWithError = { state: { error: unknown } };
type RetryPolicy = (failureCount: number, error: unknown) => boolean;

// Disabled observers skip automatic mount, reconnect and interval fetches.
// Explicit refetch remains available to recheck permissions.
export const protectedEnabled = (prerequisite = true) =>
  (query: QueryWithError): boolean => prerequisite && !isAuthorizationError(query.state.error);

export const protectedRetry = (retry: RetryPolicy = (failureCount) => failureCount < 1): RetryPolicy =>
  (failureCount, error) => !isAuthorizationError(error) && retry(failureCount, error);
