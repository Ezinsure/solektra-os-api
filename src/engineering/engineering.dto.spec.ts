import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateProjectDto, CreateWorkDto, UpdateWorkDto, WorkListQueryDto } from "./engineering.dto";

async function errorsFor<T extends object>(type: new () => T, value: object) {
  const instance = plainToInstance(type, value);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((error) => error.property).sort();
}

const uuid = "8d6a6a5e-5b1e-4f5a-9c3b-1f2e3d4c5b6a";

describe("engineering request validation", () => {
  it("caps the page size at 100", async () => {
    expect(await errorsFor(WorkListQueryDto, { limit: "100" })).toEqual([]);
    expect(await errorsFor(WorkListQueryDto, { limit: "101" })).toEqual(["limit"]);
    expect(await errorsFor(WorkListQueryDto, { page: "0" })).toEqual(["page"]);
  });

  it("allows only known sort columns and filters", async () => {
    expect(await errorsFor(WorkListQueryDto, { sort: "dueDate", order: "desc" })).toEqual([]);
    expect(await errorsFor(WorkListQueryDto, { sort: "password" })).toEqual(["sort"]);
    expect(await errorsFor(WorkListQueryDto, { status: "DELETED" })).toEqual(["status"]);
    expect(await errorsFor(WorkListQueryDto, { unknown: "x" })).toEqual(["unknown"]);
  });

  it("requires a version to update a ticket", async () => {
    expect(await errorsFor(UpdateWorkDto, { status: "TODO" })).toEqual(["version"]);
    expect(await errorsFor(UpdateWorkDto, { version: 3, status: "TODO" })).toEqual([]);
  });

  it("accepts null to clear the assignee and due date, but not malformed values", async () => {
    expect(await errorsFor(UpdateWorkDto, { version: 1, assigneeId: null, dueDate: null })).toEqual([]);
    expect(await errorsFor(UpdateWorkDto, { version: 1, assigneeId: "someone" })).toEqual(["assigneeId"]);
    expect(await errorsFor(UpdateWorkDto, { version: 1, dueDate: "2026-02-30" })).toEqual(["dueDate"]);
    expect(await errorsFor(UpdateWorkDto, { version: 1, dueDate: "20/12/2026" })).toEqual(["dueDate"]);
  });

  it("bounds titles and complexity when creating work", async () => {
    const base = { projectId: uuid, kind: "TASK", title: "A real title" };
    expect(await errorsFor(CreateWorkDto, base)).toEqual([]);
    expect(await errorsFor(CreateWorkDto, { ...base, title: "x".repeat(201) })).toEqual(["title"]);
    expect(await errorsFor(CreateWorkDto, { ...base, title: "   " })).toEqual(["title"]);
    expect(await errorsFor(CreateWorkDto, { ...base, complexity: 40 })).toEqual(["complexity"]);
    expect(await errorsFor(CreateWorkDto, { ...base, kind: "EPIC" })).toEqual(["kind"]);
  });

  it("checks project keys and rejects unexpected fields", async () => {
    const base = { departmentId: uuid, key: "ENG1", name: "Platform", ownerId: uuid };
    expect(await errorsFor(CreateProjectDto, base)).toEqual([]);
    expect(await errorsFor(CreateProjectDto, { ...base, key: "1AB" })).toEqual(["key"]);
    expect(await errorsFor(CreateProjectDto, { ...base, key: "A" })).toEqual(["key"]);
    expect(await errorsFor(CreateProjectDto, { ...base, nextNumber: 99 })).toEqual(["nextNumber"]);
  });
});
