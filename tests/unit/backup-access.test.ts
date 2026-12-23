import { describe, expect, it } from "vitest";
import { backupAccessWarning, broadReadersFromIcacls } from "../../scripts/lib/backup-access.ts";

// icacls output as printed on this PC (P16-07): a folder on D: inheriting the drive's
// defaults, and the same folder limited to the owner.
const inherited = `D:\\PoiesisCodexBackups BUILTIN\\Administrators:(I)(F)
                       BUILTIN\\Administrators:(I)(OI)(CI)(IO)(F)
                       NT AUTHORITY\\SYSTEM:(I)(F)
                       NT AUTHORITY\\SYSTEM:(I)(OI)(CI)(IO)(F)
                       NT AUTHORITY\\Authenticated Users:(I)(M)
                       NT AUTHORITY\\Authenticated Users:(I)(OI)(CI)(IO)(M)
                       BUILTIN\\Users:(I)(RX)
                       BUILTIN\\Users:(I)(OI)(CI)(IO)(GR,GE)

Successfully processed 1 files; Failed processing 0 files
`;
const limited = `D:\\PoiesisCodexBackups DESKTOP-1\\author:(OI)(CI)(F)
                       NT AUTHORITY\\SYSTEM:(OI)(CI)(F)
                       BUILTIN\\Administrators:(OI)(CI)(F)

Successfully processed 1 files; Failed processing 0 files
`;

describe("backup folder access (P16-07)", () => {
  it("names the groups that let any account on the PC read the backups", () => {
    expect(broadReadersFromIcacls(inherited, "D:\\PoiesisCodexBackups")).toEqual([
      "Authenticated Users",
      "Users",
    ]);
  });

  it("is quiet when only the owner, the system and administrators have access", () => {
    expect(broadReadersFromIcacls(limited, "D:\\PoiesisCodexBackups")).toEqual([]);
  });

  it("counts Everyone and SIDs, ignores deny entries and rights that don't read", () => {
    const out = `C:\\b Everyone:(OI)(CI)(R)
    *S-1-5-11:(DENY)(R)
    BUILTIN\\Users:(WD)
    *S-1-5-4:(OI)(CI)(RX)`;
    expect(broadReadersFromIcacls(out, "C:\\b")).toEqual(["Everyone", "Interactive"]);
  });

  it("explains the risk and where the fix is, without changing anything", () => {
    expect(backupAccessWarning("D:\\B", [])).toBeUndefined();
    const text = backupAccessWarning("D:\\B", ["Users"]) ?? "";
    expect(text).toContain("other accounts on this computer can open the backup folder D:\\B");
    expect(text).toContain("Backup folder access");
  });
});
