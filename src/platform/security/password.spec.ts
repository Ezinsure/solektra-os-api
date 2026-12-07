import { passwordErrors, hashPassword, verifyPassword } from "./password";

describe("password security", () => {
  it("rejects weak passwords", () => {
    expect(passwordErrors("short")).toEqual(
      expect.arrayContaining([expect.stringContaining("10 characters")]),
    );
  });

  it("verifies a hashed password and rejects a different one", async () => {
    const stored = await hashPassword("CorrectHorse1");
    expect(await verifyPassword("CorrectHorse1", stored)).toBe(true);
    expect(await verifyPassword("CorrectHorse2", stored)).toBe(false);
    expect(stored.startsWith("scrypt$")).toBe(true);
  });
});
