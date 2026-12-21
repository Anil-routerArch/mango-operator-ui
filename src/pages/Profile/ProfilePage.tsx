import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Box, Button, Field, Grid, Heading, HStack, Input, Spinner, Stack, Text, Textarea } from '@chakra-ui/react';
import { getApiErrorMessage } from '@/api/errors';
import { updateOwnProfile } from '@/api/profile';
import { ProfileAvatar } from '@/components/ui/ProfileAvatar';
import { toaster } from '@/components/ui/toaster';
import { Header } from '@/layout/Header';
import { useAuthStore } from '@/stores/authStore';
import { themeColors } from '@/theme';
import type { User } from '@/types/auth';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { ProfilePictureDialog } from './ProfilePictureDialog';

function ProfileSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box as="section" border="1px solid" borderColor={themeColors.panel.border} borderRadius="8px" p={5}>
      <Heading as="h2" size="md" mb={4} color={themeColors.text.title}>{title}</Heading>
      {children}
    </Box>
  );
}

function Detail({ label, value }: { label: string; value?: string }) {
  return (
    <Box>
      <Text as="dt" fontSize="sm" color={themeColors.text.secondary}>{label}</Text>
      <Text as="dd" overflowWrap="anywhere">{value || 'Unavailable'}</Text>
    </Box>
  );
}

function formatDate(timestamp?: number) {
  if (!timestamp || timestamp <= 0) return undefined;
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleString();
}

function reportSaved(message: string, refreshed: boolean) {
  toaster.success({ title: message });
  if (!refreshed) {
    toaster.warning({ title: 'Could not refresh your profile. Refresh to see the latest information.' });
  }
}

function PersonalInformation({ user }: { user: User }) {
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    if (!name) {
      setError('Enter your name.');
      return;
    }

    setIsSaving(true);
    setError('');
    try {
      const profile = await updateOwnProfile({ name, description: String(form.get('description') ?? '') });
      reportSaved('Profile updated.', Boolean(profile));
      setIsEditing(false);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not save your profile.'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <ProfileSection title="Personal information">
      {isEditing ? (
        <form onSubmit={save}>
          <Stack gap={4}>
            <Field.Root required>
              <Field.Label>Name</Field.Label>
              <Input name="name" defaultValue={user.name} disabled={isSaving} autoComplete="name" />
            </Field.Root>
            <Box as="dl"><Detail label="Email" value={user.email} /></Box>
            <Field.Root>
              <Field.Label>Description</Field.Label>
              <Textarea name="description" defaultValue={user.description ?? ''} disabled={isSaving} />
            </Field.Root>
            {error && <Text role="alert" color={themeColors.status.error.text}>{error}</Text>}
            <HStack justify="flex-end">
              <Button variant="outline" type="button" disabled={isSaving} onClick={() => setIsEditing(false)}>Cancel</Button>
              <Button type="submit" loading={isSaving} bg={themeColors.brand.primary} color={themeColors.text.inverse}>Save</Button>
            </HStack>
          </Stack>
        </form>
      ) : (
        <Stack gap={4}>
          <Stack as="dl" gap={3}>
            <Detail label="Name" value={user.name} />
            <Detail label="Email" value={user.email} />
            <Detail label="Description" value={user.description || 'No description'} />
          </Stack>
          <Button
            alignSelf="start"
            variant="outline"
            size="sm"
            onClick={() => {
              setError('');
              setIsEditing(true);
            }}
          >
            Edit
          </Button>
        </Stack>
      )}
    </ProfileSection>
  );
}

function ProfileDetails({ user }: { user: User }) {
  const [dialog, setDialog] = useState<'picture' | 'password' | null>(null);
  const accountStatus = user.suspended === true ? 'Suspended' : user.suspended === false ? 'Active' : undefined;
  const verification = user.waitingForEmailCheck === true
    ? 'Pending verification'
    : user.validated === true ? 'Verified' : user.validated === false ? 'Unverified' : undefined;
  const mfa = user.userTypeProprietaryInfo?.mfa;
  const mfaStatus = mfa?.enabled === true ? 'Enabled' : mfa?.enabled === false ? 'Disabled' : undefined;
  const mfaMethods = { authenticator: 'Authenticator app', email: 'Email', sms: 'SMS' };
  const method = mfa?.method ? mfaMethods[mfa.method] : undefined;

  return (
    <>
      <Grid templateColumns={{ base: 'minmax(0, 1fr)', lg: 'repeat(2, minmax(0, 1fr))' }} gap={5}>
        <ProfileSection title="Profile summary">
          <Stack gap={4} align="start">
            <HStack gap={4} align="start">
              <ProfileAvatar user={user} size="xl" />
              <Stack gap={1}>
                <Text fontWeight="bold" overflowWrap="anywhere">{user.name || user.email}</Text>
                <Text color={themeColors.text.secondary} overflowWrap="anywhere">{user.email}</Text>
                <Text textTransform="capitalize">{user.userRole || 'Unavailable'}</Text>
                <Text>{accountStatus || 'Status unavailable'}</Text>
              </Stack>
            </HStack>
            <Button variant="outline" size="sm" onClick={() => setDialog('picture')}>Manage profile picture</Button>
          </Stack>
        </ProfileSection>
        <PersonalInformation user={user} />
        <ProfileSection title="Account details">
          <Stack as="dl" gap={3}>
            <Detail label="Email verification" value={verification} />
            <Detail label="Account created" value={formatDate(user.creationDate)} />
            <Detail label="Last sign-in" value={formatDate(user.lastLogin)} />
            <Detail label="Account status" value={accountStatus} />
          </Stack>
        </ProfileSection>
        <ProfileSection title="Account security">
          <Stack gap={4} align="start">
            <Stack as="dl" gap={3}>
              <Detail label="Multi-factor authentication" value={mfaStatus} />
              <Detail label="MFA method" value={method || (mfa?.enabled === false ? 'None' : undefined)} />
            </Stack>
            <Button variant="outline" size="sm" onClick={() => setDialog('password')}>Change password</Button>
          </Stack>
        </ProfileSection>
      </Grid>
      {dialog === 'picture' && <ProfilePictureDialog user={user} onClose={() => setDialog(null)} onSaved={reportSaved} />}
      {dialog === 'password' && <ChangePasswordDialog onClose={() => setDialog(null)} onSaved={reportSaved} />}
    </>
  );
}

export function ProfilePage() {
  const user = useAuthStore((state) => state.user);
  const fetchProfile = useAuthStore((state) => state.fetchProfile);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshFailed, setRefreshFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchProfile().then((profile) => {
      if (!active) return;
      setRefreshFailed(!profile);
      setIsLoading(false);
    });
    return () => { active = false; };
  }, [fetchProfile]);

  const refresh = async () => {
    setIsLoading(true);
    setRefreshFailed(!(await fetchProfile()));
    setIsLoading(false);
  };

  return (
    <>
      <Header title="My profile" subtitle="Manage your profile and account security." />
      {isLoading ? (
        <HStack role="status" gap={3}><Spinner size="sm" /> <Text>Loading profile…</Text></HStack>
      ) : (
        <>
          {refreshFailed && (
            <HStack role="alert" mb={4} color={themeColors.status.error.text}>
              <Text>Could not load your latest profile.</Text>
              <Button variant="outline" size="sm" onClick={() => void refresh()}>Retry</Button>
            </HStack>
          )}
          {user && <ProfileDetails key={user.id} user={user} />}
        </>
      )}
    </>
  );
}
