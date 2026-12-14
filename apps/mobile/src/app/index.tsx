import { Redirect } from 'expo-router';
import { useSession } from '@/lib/session';

export default function Index() {
  const token = useSession((s) => s.token);
  return <Redirect href={token ? '/channels' : '/sign-in'} />;
}
