import { axiosSec } from './client';
import { queryClient } from './queryClient';
import { useAuthStore } from '@/stores/authStore';

export function getProfileSession() {
  const { user, token, isAuthenticated } = useAuthStore.getState();
  if (!isAuthenticated || !user?.id || !token) {
    throw new Error('Sign in again to update your profile.');
  }
  return { id: user.id, token };
}

export async function addOwnProfileNote(note: string) {
  const session = getProfileSession();
  await axiosSec.put(`user/${encodeURIComponent(session.id)}`, { notes: [{ note, created: 0 }] });
  return refreshProfile(session);
}

export async function refreshProfile(session: ReturnType<typeof getProfileSession>, avatarChanged = false) {
  const current = useAuthStore.getState();
  if (current.token !== session.token || current.user?.id !== session.id) return null;

  const user = await current.fetchProfile();
  if (avatarChanged && useAuthStore.getState().token === session.token) {
    await queryClient.invalidateQueries({ queryKey: ['avatar', session.id] });
  }
  return user;
}

export async function updateOwnProfile({ name, description }: { name: string; description: string }) {
  const session = getProfileSession();
  await axiosSec.put(`user/${encodeURIComponent(session.id)}`, { name, description });
  return refreshProfile(session);
}

export async function changeOwnPassword(newPassword: string) {
  const session = getProfileSession();
  // OWSEC's user-update payload uses currentPassword for the replacement password.
  await axiosSec.put(`user/${encodeURIComponent(session.id)}`, { currentPassword: newPassword });
  return refreshProfile(session);
}

export async function uploadOwnAvatar(file: File) {
  const session = getProfileSession();
  const form = new FormData();
  form.append('file', file);
  const { data } = await axiosSec.post<{ errorCode?: number; errorText?: string }>(
    `avatar/${encodeURIComponent(session.id)}`,
    form,
    { headers: { 'Content-Type': undefined } },
  );
  if (data?.errorCode !== 0) {
    throw new Error(data?.errorText || 'The profile picture could not be uploaded.');
  }
  return refreshProfile(session, true);
}

export async function removeOwnAvatar() {
  const session = getProfileSession();
  await axiosSec.delete(`avatar/${encodeURIComponent(session.id)}`);
  return refreshProfile(session, true);
}
