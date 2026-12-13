import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import "reflect-metadata";
import { AuthController } from "../platform/auth/auth.controller";
import { EngineeringController } from "../engineering/engineering.controller";
import { PlanningController } from "../engineering/planning.controller";
import { MeetingsController } from "../meetings/meetings.controller";
import { SummaryController } from "../meetings/summary.controller";
import { NotificationsController } from "../notifications/notifications.controller";
import { OrganizationController } from "../platform/organization/organization.controller";
import { UsersController } from "../platform/users/users.controller";
import { InsightsController } from "../reporting/insights.controller";
import { ReportingController } from "../reporting/reporting.controller";
import { WorkspaceController } from "../workspace/workspace.controller";
import { IS_PUBLIC, PERMISSION_KEY } from "../platform/access/auth.decorators";

/**
 * Controllers that expose data must declare a permission or be marked public.
 * Routes about the caller's own session may omit a permission on purpose; list them here.
 */
const OWN_DATA = new Set([
  "AuthController.me",
  "AuthController.logout",
  "AuthController.logoutAll",
  "AuthController.logoutEverywhere",
  "AuthController.changePassword",
  "AuthController.listSessions",
  "AuthController.endSession",
  "AuthController.endOtherSessions",
  "AuthController.endOthers",
  "AuthController.extend",
]);

const CONTROLLERS = [
  AuthController,
  UsersController,
  OrganizationController,
  EngineeringController,
  PlanningController,
  MeetingsController,
  SummaryController,
  NotificationsController,
  InsightsController,
  ReportingController,
  WorkspaceController,
];

describe("route permissions", () => {
  it("declares a permission or public flag on every data route", () => {
    const missing: string[] = [];
    for (const Controller of CONTROLLERS) {
      const controllerPublic = Reflect.getMetadata(IS_PUBLIC, Controller) === true;
      const methods = Object.getOwnPropertyNames(Controller.prototype).filter((name) => name !== "constructor");
      for (const name of methods) {
        const handler = (Controller.prototype as unknown as Record<string, unknown>)[name];
        if (typeof handler !== "function") continue;
        const path = Reflect.getMetadata(PATH_METADATA, handler);
        const method = Reflect.getMetadata(METHOD_METADATA, handler);
        if (path === undefined && method === undefined) continue;
        const id = `${Controller.name}.${name}`;
        if (OWN_DATA.has(id) || controllerPublic) continue;
        const isPublic = Reflect.getMetadata(IS_PUBLIC, handler) === true;
        const permission = Reflect.getMetadata(PERMISSION_KEY, handler);
        if (!isPublic && !permission) missing.push(id);
      }
    }
    expect(missing).toEqual([]);
  });
});
