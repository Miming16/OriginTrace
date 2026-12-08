import { createContext, useContext, useState, useCallback, useEffect } from 'react';
import api, { AUTH_TOKEN_STORAGE_KEY, setAuthToken } from '../api/axios';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [restoreError, setRestoreError] = useState('');

  useEffect(() => {
    let token;
    try {
      token = sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    } catch {
      setRestoreError('Unable to access session storage. Enable browser storage and refresh the page.');
      setLoading(false);
      return undefined;
    }

    if (!token) {
      setLoading(false);
      return undefined;
    }

    try {
      setAuthToken(token);
    } catch {
      setRestoreError('Unable to access session storage. Enable browser storage and refresh the page.');
      setLoading(false);
      return undefined;
    }

    let active = true;

    api.get('/me')
      .then((response) => {
        if (active) setUser(response.data.user);
      })
      .catch((error) => {
        if (active && error.response?.status !== 401) {
          setRestoreError('Unable to restore your session. Check your connection and refresh the page.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (idNumber, password) => {
    setLoading(true);
    setRestoreError('');
    try {
      const response = await api.post('/auth/login', { idNumber, password });
      const { token, user: userData } = response.data;

      setUser(userData);
      setAuthToken(token);

      return userData;
    } finally {
      setLoading(false);
    }
  }, []);

  const logout = useCallback(() => {
    setUser(null);
    setAuthToken(null);
    setRestoreError('');
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, restoreError, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
