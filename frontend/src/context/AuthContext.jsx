import { createContext, useContext, useState, useCallback, useEffect } from 'react';
import api from '../api/axios';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    let active = true;

    api.get('/me')
      .then(({ data }) => {
        if (active) setUser(data.user);
      })
      .catch((error) => {
        if (!active) return;
        if (error.response?.status !== 401 && error.response?.status !== 404) {
          setAuthError('Unable to verify your session. Check your connection and refresh.');
        }
      })
      .finally(() => {
        if (active) setInitializing(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (idNumber, password) => {
    setLoading(true);
    setAuthError('');
    try {
      const response = await api.post('/auth/login', { idNumber, password });
      const { user: userData } = response.data;

      setUser(userData);

      return userData;
    } finally {
      setLoading(false);
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
      setUser(null);
      setAuthError('');
    } catch {
      setAuthError('Unable to log out. Check your connection and try again.');
    }
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, initializing, authError, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
