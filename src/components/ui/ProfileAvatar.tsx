import { Avatar } from '@chakra-ui/react';
import { useGetUserAvatar } from '@/api/users';
import type { User } from '@/types/auth';
import { themeColors } from '@/theme';

export function ProfileAvatar({ user, size = 'xs' }: {
  user: Pick<User, 'id' | 'avatar' | 'name' | 'email'> | null;
  size?: 'xs' | 'xl';
}) {
  const { data: avatarUrl } = useGetUserAvatar(user?.id, user?.avatar);
  const name = user?.name || user?.email;

  return (
    <Avatar.Root size={size} flexShrink={0} bg={themeColors.avatar.blue} color={themeColors.text.inverse}>
      <Avatar.Fallback name={name} />
      {avatarUrl && <Avatar.Image src={avatarUrl} alt="" />}
    </Avatar.Root>
  );
}
