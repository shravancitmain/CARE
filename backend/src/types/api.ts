export interface HealthResponse {
  status: 'ok';
  service: string;
  timestamp: string;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export interface AuthenticatedUser {
  id: string;
  email: string | null;
}

export interface UserProfile {
  id: string;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthMeResponse {
  user: AuthenticatedUser;
  profile: UserProfile | null;
}
