import "express-session";

declare module "express-session" {
  interface SessionData {
    csrfToken?: string;
    userId?: string;
    /** Milliseconds since the epoch. When the user signed in. */
    startedAt?: number;
    /** Milliseconds since the epoch. Last request, saved at most every 30 seconds. */
    lastSeenAt?: number;
    userAgent?: string;
    ip?: string;
  }
}

export interface CurrentUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: string;
  timezone: string;
}

declare global {
  namespace Express {
    interface Request {
      currentUser?: CurrentUser;
    }
  }
}
