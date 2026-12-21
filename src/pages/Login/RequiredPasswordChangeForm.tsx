import { useState, type FormEvent } from 'react';
import { Button, Field, Input, Text, VStack } from '@chakra-ui/react';
import {
  getPasswordRequirementsDescription,
  testPasswordPattern,
  useApiRequirements,
} from '@/api/users';

interface RequiredPasswordChangeFormProps {
  isSubmitting: boolean;
  onSubmit: (newPassword: string) => Promise<void>;
  onCancel: () => void;
}

export function RequiredPasswordChangeForm({
  isSubmitting,
  onSubmit,
  onCancel,
}: RequiredPasswordChangeFormProps) {
  const { passwordPattern, passwordPolicyLink, isLoading } = useApiRequirements();
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isLoading || isSubmitting) return;

    if (!testPasswordPattern(newPassword, passwordPattern)) {
      setError('Choose a password that meets the password policy.');
      return;
    }
    if (newPassword !== confirmation) {
      setError('Passwords must match.');
      return;
    }

    setError(null);
    await onSubmit(newPassword);
  };

  return (
    <form onSubmit={handleSubmit}>
      <VStack gap={4} align="stretch">
        <Field.Root required>
          <Field.Label>New password</Field.Label>
          <Input
            type="password"
            autoComplete="new-password"
            autoFocus
            value={newPassword}
            disabled={isSubmitting}
            onChange={(event) => {
              setNewPassword(event.target.value);
              setError(null);
            }}
          />
          <Field.HelperText>
            {isLoading ? 'Loading password policy…' : getPasswordRequirementsDescription(passwordPattern)}
            {' · '}
            <a href={passwordPolicyLink} target="_blank" rel="noopener noreferrer">Password policy</a>
          </Field.HelperText>
        </Field.Root>
        <Field.Root required>
          <Field.Label>Confirm new password</Field.Label>
          <Input
            type="password"
            autoComplete="new-password"
            value={confirmation}
            disabled={isSubmitting}
            onChange={(event) => {
              setConfirmation(event.target.value);
              setError(null);
            }}
          />
        </Field.Root>
        {error && <Text role="alert" color="fg.error" fontSize="sm">{error}</Text>}
        <Button type="submit" loading={isSubmitting} disabled={isLoading || isSubmitting}>
          Change password
        </Button>
        <Button type="button" variant="ghost" disabled={isSubmitting} onClick={onCancel}>
          Back to sign in
        </Button>
      </VStack>
    </form>
  );
}
