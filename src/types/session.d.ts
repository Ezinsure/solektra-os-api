import "express-session";

declare module "express-session" {
  interface SessionData {
    csrfToken?: string;
    userId?: string;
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
