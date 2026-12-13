import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const RATE_LIMIT_KEY = "rateLimit";

export interface RateLimitOptions {
  /** Name of the counter. Requests under the same bucket and caller share one limit. */
  bucket: string;
  limit: number;
  windowMs: number;
  /** Count only requests that carry this query parameter, for example `search`. */
  whenQuery?: string;
}

/** Limits how often one caller (the signed-in user, or the address for public routes) may call a route. */
export const RateLimit = (options: RateLimitOptions) => SetMetadata(RATE_LIMIT_KEY, options);

export const PERMISSION_KEY = "requiredPermission";
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION_KEY, permission);
