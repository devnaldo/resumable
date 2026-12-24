import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import type { User, Workspace } from '../api/types';

interface AuthContextValue {
  user: User | undefined;
  workspaces: Workspace[];
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | undefined>(undefined);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const me = await api.me();
      setUser(me.user);
      setWorkspaces(me.workspaces);
    } catch {
      setUser(undefined);
      setWorkspaces([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onUnauthorized = () => {
      setUser(undefined);
      setWorkspaces([]);
    };
    const onAuthorizationRevoked = () => {
      void refresh();
    };
    window.addEventListener('resumable:unauthorized', onUnauthorized);
    window.addEventListener('resumable:authorization-revoked', onAuthorizationRevoked);
    return () => {
      window.removeEventListener('resumable:unauthorized', onUnauthorized);
      window.removeEventListener('resumable:authorization-revoked', onAuthorizationRevoked);
    };
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      await api.login({ email, password });
      await refresh();
    },
    [refresh],
  );

  const register = useCallback(
    async (email: string, password: string, displayName: string) => {
      await api.register({ email, password, displayName });
      await refresh();
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setUser(undefined);
      setWorkspaces([]);
    }
  }, []);

  return (
    <AuthContext.Provider value={{ user, workspaces, loading, login, register, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
