import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../integrations/supabaseClient';
import { fetchBackendAuthMe, signOutUser, type BackendAuthMe } from '../services/authService';

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: BackendAuthMe['profile'];
  loading: boolean;
  signingOut: boolean;
  isConfigured: boolean;
  authError: string | null;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<BackendAuthMe['profile']>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [signingOut, setSigningOut] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const configured = isSupabaseConfigured();

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    let active = true;

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setAuthError(error.message);
        }
        setSession(data.session);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setAuthError(err instanceof Error ? err.message : 'Failed to restore session');
        setLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      if (!nextSession) {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const token = session?.access_token;
    if (!token) {
      setProfile(null);
      return;
    }

    let cancelled = false;
    fetchBackendAuthMe(token)
      .then((res) => {
        if (!cancelled) {
          setProfile(res.profile);
        }
      })
      .catch(() => {
        // Keep Supabase client session active even if backend profile fetch is unavailable.
      });

    return () => {
      cancelled = true;
    };
  }, [session?.access_token]);

  const signOut = useCallback(async () => {
    setSigningOut(true);
    setAuthError(null);
    try {
      await signOutUser();
      setSession(null);
      setProfile(null);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Failed to sign out');
    } finally {
      setSigningOut(false);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        profile,
        loading,
        signingOut,
        isConfigured: configured,
        authError,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
