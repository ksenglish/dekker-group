import { useAuth } from '../context/AuthContext';
import { isSuperAdmin } from './permissions';

// Whether the signed-in person may delete things. The server decides; this
// only keeps delete buttons off the screen for everybody else.
export function useSuperAdmin() {
  const { user } = useAuth();
  return isSuperAdmin(user);
}
