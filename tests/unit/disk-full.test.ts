// A full disk while storing a file is reported as such (P16-05), not as a server fault.
import { describe, expect, it } from "vitest";
import { diskFull, isDiskFull } from "@/server/http/errors.ts";

describe("full disk", () => {
  it("recognises ENOSPC and EDQUOT, also when wrapped", () => {
    expect(isDiskFull(Object.assign(new Error("no space"), { code: "ENOSPC" }))).toBe(true);
    expect(isDiskFull(Object.assign(new Error("quota"), { code: "EDQUOT" }))).toBe(true);
    expect(
      isDiskFull(new Error("outer", { cause: Object.assign(new Error(), { code: "ENOSPC" }) })),
    ).toBe(true);
    expect(isDiskFull(Object.assign(new Error("denied"), { code: "EACCES" }))).toBe(false);
    expect(isDiskFull("ENOSPC")).toBe(false);
    expect(isDiskFull(null)).toBe(false);
  });

  it("answers 507 with a plain reason and no path", () => {
    const error = diskFull();
    expect(error.status).toBe(507);
    expect(error.code).toBe("insufficient_storage");
    expect(error.details).toEqual({ reason: "disk_full" });
    expect(error.message).not.toMatch(/[\\/]/);
  });
});
