import { useState, type FormEvent } from 'react';
import { Box, Button, Field, Input, Link, VStack } from '@chakra-ui/react';
import {
  getPasswordRequirementsDescription,
  testPasswordPattern,
  useApiRequirements,
} from '@/api/users';
import { themeColors } from '@/theme';
import { loginStyles } from './loginStyles';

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
          <Field.Label {...loginStyles.label}>New password</Field.Label>
          <Input
            {...loginStyles.input}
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
          <Field.HelperText color={themeColors.text.secondary} fontSize="12px">
            {isLoading ? 'Loading password policy…' : getPasswordRequirementsDescription(passwordPattern)}
            {' · '}
            <Link
              href={passwordPolicyLink}
              target="_blank"
              rel="noopener noreferrer"
              color={themeColors.text.link}
              textDecoration="underline"
            >
              Password policy
            </Link>
          </Field.HelperText>
        </Field.Root>
        <Field.Root required>
          <Field.Label {...loginStyles.label}>Confirm new password</Field.Label>
          <Input
            {...loginStyles.input}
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
        {error && <Box role="alert" {...loginStyles.error}>{error}</Box>}
        <Button
          type="submit"
          {...loginStyles.primaryButton}
          loading={isSubmitting}
          loadingText="Changing password…"
          disabled={isLoading || isSubmitting}
          mt={3}
        >
          Change password
        </Button>
        <Button
          type="button"
          variant="outline"
          borderColor={themeColors.input.cancelBorder}
          bg={themeColors.input.cancelBg}
          _hover={{ bg: themeColors.canvas.bg }}
          color={themeColors.text.secondary}
          borderRadius="4px"
          fontSize="14px"
          disabled={isSubmitting}
          onClick={onCancel}
        >
          Back to sign in
        </Button>
      </VStack>
    </form>
  );
}
