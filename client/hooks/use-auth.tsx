import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
  const requestEpochRef = useRef(0);

  const refreshUser = useCallback(async () => {
    const epoch = ++requestEpochRef.current;
    try {
      const data = await apiFetch<AuthUserResponse>("/api/auth/me/");
      if (requestEpochRef.current === epoch) setUser(data.user);
      return data.user;
    } catch {
      if (requestEpochRef.current === epoch) setUser(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const epoch = requestEpochRef.current;
    (async () => {
      try {
        const data = await apiFetch<AuthUserResponse>("/api/auth/me/");
        if (!cancelled && requestEpochRef.current === epoch) setUser(data.user);
      } catch {
        if (!cancelled && requestEpochRef.current === epoch) setUser(null);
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
    requestEpochRef.current += 1;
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
    requestEpochRef.current += 1;
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    await apiFetch<LogoutResponse>("/api/auth/logout/", { method: "POST" });
    requestEpochRef.current += 1;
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
