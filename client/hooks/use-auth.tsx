import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type {
  AuthUser,
  AuthUserResponse,
  LogoutResponse,
  PublicSignupRole,
  SignupResponse,
} from "@shared/api";
import { apiFetch } from "@/lib/api";

export interface SignupPayload {
  name: string;
  email: string;
  password: string;
  role: PublicSignupRole;
}

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  refreshUser: () => Promise<AuthUser | null>;
  login: (email: string, password: string) => Promise<AuthUser>;
  signup: (payload: SignupPayload) => Promise<SignupResponse>;
  verifyOtp: (email: string, otp: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch<AuthUserResponse>("/api/auth/me/");
      setUser(data.user);
      return data.user;
    } catch {
      setUser(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<AuthUserResponse>("/api/auth/me/");
        if (!cancelled) setUser(data.user);
      } catch {
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const data = await apiFetch<AuthUserResponse>("/api/auth/login/", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    setUser(data.user);
    return data.user;
  }, []);

  const signup = useCallback(async (payload: SignupPayload) => {
    return apiFetch<SignupResponse>("/api/auth/signup/", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }, []);

  const verifyOtp = useCallback(async (email: string, otp: string) => {
    const data = await apiFetch<AuthUserResponse>("/api/auth/verify-otp/", {
      method: "POST",
      body: JSON.stringify({ email, otp }),
    });
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    await apiFetch<LogoutResponse>("/api/auth/logout/", { method: "POST" });
    setUser(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, isLoading, refreshUser, login, signup, verifyOtp, logout }),
    [user, isLoading, refreshUser, login, signup, verifyOtp, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
