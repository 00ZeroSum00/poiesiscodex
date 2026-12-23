// Reports, honestly, that a test suite does not exist yet. Exits 0 so `pnpm verify`
// can run end to end, but the message is explicit so nobody mistakes it for a pass.
const [suite = "unknown", reason = ""] = process.argv.slice(2);
console.log(`NO ${suite.toUpperCase()} TESTS EXIST YET — nothing was run. ${reason}`.trim());
