import { isAxiosError } from 'axios';
import { useQuery } from '@tanstack/react-query';
import { axiosSec } from './client';
import { getProfileSession } from './profile';
import { queryClient } from './queryClient';

export interface ProfileApiKey {
  id: string;
  name: string;
  description: string;
  expiresOn: number;
  lastUse: number;
}

interface ApiKeyResponse extends ProfileApiKey {
  userUuid: string;
  apiKey?: string;
}

const keyQuery = (id: string) => ['profile-api-keys', id] as const;
const keyPath = (id: string) => `apiKey/${encodeURIComponent(id)}`;

function isCurrentSession(session: ReturnType<typeof getProfileSession>) {
  const current = getProfileSession();
  return current.token === session.token && current.id === session.id;
}

async function readKeys(session: ReturnType<typeof getProfileSession>, signal?: AbortSignal) {
  try {
    const { data } = await axiosSec.get<{ apiKeys: ApiKeyResponse[] }>(keyPath(session.id), { signal });
    if (!isCurrentSession(session)) throw new Error('Your session changed. Open My Profile again.');
    return (data.apiKeys ?? []).filter((key) => key.userUuid === session.id);
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return [];
    throw error;
  }
}

export function useProfileApiKeys(userId: string) {
  return useQuery({
    queryKey: keyQuery(userId),
    queryFn: async ({ signal }) => {
      const session = getProfileSession();
      if (session.id !== userId) throw new Error('Your session changed. Open My Profile again.');
      const keys = await readKeys(session, signal);
      // Only metadata goes into React Query. Read the credential when requested.
      return keys.map(({ id, name, description, expiresOn, lastUse }) => ({ id, name, description, expiresOn, lastUse }));
    },
    retry: false,
  });
}

export async function getOwnApiKeyValue(keyId: string, signal?: AbortSignal) {
  const keys = await readKeys(getProfileSession(), signal);
  const value = keys.find((key) => key.id === keyId)?.apiKey;
  if (!value) throw new Error('OWSEC did not return a value for this API key.');
  return value;
}

export async function createOwnApiKey({ name, description, expiresOn }: {
  name: string;
  description: string;
  expiresOn: number;
}) {
  const session = getProfileSession();
  const { data } = await axiosSec.post<ApiKeyResponse>(keyPath(session.id), {
    userUuid: session.id, name, description, expiresOn,
  });
  if (!isCurrentSession(session)) throw new Error('Your session changed. Open My Profile again.');
  await queryClient.invalidateQueries({ queryKey: keyQuery(session.id) });
  if (!isCurrentSession(session)) throw new Error('Your session changed. Open My Profile again.');
  return { name: data.name, value: data.apiKey };
}

export async function updateOwnApiKey(keyId: string, description: string) {
  const session = getProfileSession();
  await axiosSec.put(keyPath(session.id), { id: keyId, userUuid: session.id, description }, { params: { keyUuid: keyId } });
  await queryClient.invalidateQueries({ queryKey: keyQuery(session.id) });
}

export async function revokeOwnApiKey(keyId: string) {
  const session = getProfileSession();
  await axiosSec.delete(keyPath(session.id), { params: { keyUuid: keyId } });
  await queryClient.invalidateQueries({ queryKey: keyQuery(session.id) });
}
