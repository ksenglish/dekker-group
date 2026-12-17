import { useAuth } from '../context/AuthContext';
import { mayDelete } from './permissions';

// Whether the signed-in person may delete things (admins). The server decides;
// this only keeps delete buttons off the screen for everybody else.
export function useMayDelete() {
  const { user } = useAuth();
  return mayDelete(user);
}
