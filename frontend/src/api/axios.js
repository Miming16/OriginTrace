import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api',
  withCredentials: true,
});

export const analysisApi = axios.create({
  baseURL: import.meta.env.VITE_ANALYSIS_API_BASE_URL || 'http://localhost:8100/api',
  withCredentials: true,
});

function redirectOnUnauthorized(error) {
  const url = error.config?.url || '';
  const isLoginRequest = url.endsWith('/auth/login');
  const isSessionRestoreRequest = url.endsWith('/me');

  if (error.response?.status === 401 && !isLoginRequest && !isSessionRestoreRequest) {
    window.location.href = '/login';
  }

  return Promise.reject(error);
}

api.interceptors.response.use(
  (response) => response,
  redirectOnUnauthorized,
);

analysisApi.interceptors.response.use(
  (response) => response,
  redirectOnUnauthorized,
);

export default api;
