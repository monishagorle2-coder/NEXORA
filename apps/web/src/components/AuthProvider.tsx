'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { CartView, SafeUserView } from '@/lib/api-types';

export interface AuthContextValue {
  user: SafeUserView | null;
  loading: boolean;
  cart: CartView | null;
  cartLoading: boolean;
  refreshAuth: () => Promise<SafeUserView | null>;
  refreshCart: () => Promise<CartView | null>;
  setCart: (cart: CartView | null) => void;
  login: (input: { email: string; password: string }) => Promise<SafeUserView>;
  register: (input: { name: string; email: string; password: string }) => Promise<SafeUserView>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export interface AuthProviderProps {
  children: ReactNode;
  initialUser?: SafeUserView | null;
  initialCart?: CartView | null;
  initialLoading?: boolean;
}

export function AuthProvider({
  children,
  initialUser = null,
  initialCart = null,
  initialLoading = true,
}: AuthProviderProps) {
  const [user, setUser] = useState<SafeUserView | null>(initialUser);
  const [loading, setLoading] = useState<boolean>(initialLoading);
  const [cart, setCart] = useState<CartView | null>(initialCart);
  const [cartLoading, setCartLoading] = useState<boolean>(false);

  const refreshCart = useCallback(async (): Promise<CartView | null> => {
    setCartLoading(true);
    try {
      const nextCart = await apiClient.cart.get();
      setCart(nextCart);
      return nextCart;
    } catch (err) {
      if (err instanceof ApiClientError && err.statusCode === 401) {
        setCart(null);
        return null;
      }
      return null;
    } finally {
      setCartLoading(false);
    }
  }, []);

  const refreshAuth = useCallback(async (): Promise<SafeUserView | null> => {
    setLoading(true);
    try {
      const { user: currentUser } = await apiClient.auth.me();
      setUser(currentUser);
      await refreshCart();
      return currentUser;
    } catch (err) {
      if (err instanceof ApiClientError && (err.statusCode === 401 || err.statusCode === 403)) {
        setUser(null);
        setCart(null);
        return null;
      }
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [refreshCart]);

  useEffect(() => {
    if (!initialLoading) {
      return;
    }
    let cancelled = false;
    apiClient.auth
      .me()
      .then(async ({ user: currentUser }) => {
        if (cancelled) return;
        setUser(currentUser);
        try {
          const nextCart = await apiClient.cart.get();
          if (!cancelled) setCart(nextCart);
        } catch {
          if (!cancelled) setCart(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setUser(null);
          setCart(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialLoading]);

  const login = useCallback(
    async (input: { email: string; password: string }): Promise<SafeUserView> => {
      const { user: loggedInUser } = await apiClient.auth.login(input);
      setUser(loggedInUser);
      await refreshCart();
      return loggedInUser;
    },
    [refreshCart]
  );

  const register = useCallback(
    async (input: { name: string; email: string; password: string }): Promise<SafeUserView> => {
      const { user: registeredUser } = await apiClient.auth.register(input);
      setUser(registeredUser);
      await refreshCart();
      return registeredUser;
    },
    [refreshCart]
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await apiClient.auth.logout();
    } finally {
      setUser(null);
      setCart(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      cart,
      cartLoading,
      refreshAuth,
      refreshCart,
      setCart,
      login,
      register,
      logout,
    }),
    [user, loading, cart, cartLoading, refreshAuth, refreshCart, login, register, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
