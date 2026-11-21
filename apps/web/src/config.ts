export const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(
    /\/$/,
    "",
  ) || "/api";
export const GOOGLE_LOGIN_URL = `${API_BASE_URL}/auth/google`;
