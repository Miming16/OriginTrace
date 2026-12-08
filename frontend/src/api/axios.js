import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api',
});

export const analysisApi = axios.create({
  baseURL: import.meta.env.VITE_ANALYSIS_API_BASE_URL || 'http://localhost:8100/api',
});

export const AUTH_TOKEN_STORAGE_KEY = 'origintrace_auth_token';

// Keep the token out of React state while preserving the session across page refreshes.
let authToken = null;

export function setAuthToken(token) {
  authToken = token;
  if (token) {
    sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
  } else {
    sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  }
}

api.interceptors.request.use((config) => {
  if (authToken) {
    config.headers.Authorization = `Bearer ${authToken}`;
  }
  return config;
});

analysisApi.interceptors.request.use((config) => {
  if (authToken) {
    config.headers.Authorization = `Bearer ${authToken}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      setAuthToken(null);
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

analysisApi.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      setAuthToken(null);
      window.location.href = '/login';
    }
    return Promise.reject(error);
  },
);

export default api;
