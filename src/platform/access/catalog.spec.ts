import { grantAllows, visibleDepartmentIds } from "./catalog";

describe("permission grants", () => {
  const global = [{ permission: "users.view", departmentId: null, teamId: null }];
  const engineering = [{ permission: "users.view", departmentId: "eng", teamId: null }];

  it("lets a global grant reach any department", () => {
    expect(grantAllows(global, "users.view", { departmentId: "eng" })).toBe(true);
    expect(visibleDepartmentIds(global, "users.view")).toBe("all");
  });

  it("keeps a department grant inside that department", () => {
    expect(grantAllows(engineering, "users.view", { departmentId: "eng" })).toBe(true);
    expect(grantAllows(engineering, "users.view", { departmentId: "finance" })).toBe(false);
    expect(grantAllows(engineering, "users.view")).toBe(false);
    expect(visibleDepartmentIds(engineering, "users.view")).toEqual(["eng"]);
  });
});
