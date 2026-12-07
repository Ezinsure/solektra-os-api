import { loadEnv } from "./env";

describe("loadEnv", () => {
  const base = {
    NODE_ENV: "development",
    DATABASE_URL: "postgresql://solektra:solektra@localhost:5432/solektra",
    SESSION_SECRET: "development-session-secret-32-characters",
  };

  it("applies Solektra defaults", () => {
    const env = loadEnv(base as NodeJS.ProcessEnv);
    expect(env.DEFAULT_TIMEZONE).toBe("Africa/Kigali");
    expect(env.ORGANIZATION_NAME).toBe("Solektra Rwanda");
    expect(env.PORT).toBe(3000);
  });

  it("rejects the placeholder session secret in production", () => {
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: "production",
        SESSION_SECRET: "replace-with-a-random-string-at-least-32-characters",
      } as NodeJS.ProcessEnv),
    ).toThrow(/SESSION_SECRET/);
  });
});
