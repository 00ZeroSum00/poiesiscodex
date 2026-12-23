import "server-only";
import { BlockList, isIP } from "node:net";

// Address classes for outbound AI requests (ADR-081). "refused" is never contacted;
// "loopback" and "private" only for approved local endpoints; "public" only for cloud.

export type AddressClass = "refused" | "loopback" | "private" | "public";

const refused = new BlockList();
const loopback = new BlockList();
const privateNets = new BlockList();

for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network", unspecified
  ["169.254.0.0", 16], // link-local, incl. cloud metadata 169.254.169.254
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, incl. broadcast
] as const) {
  refused.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
  ["2001:db8::", 32], // documentation
  ["64:ff9b::", 96], // NAT64 (would hide an IPv4 target)
  ["100::", 64], // discard
] as const) {
  refused.addSubnet(net, prefix, "ipv6");
}
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
for (const [net, prefix] of [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["198.18.0.0", 15], // benchmarking
] as const) {
  privateNets.addSubnet(net, prefix, "ipv4");
}
privateNets.addSubnet("fc00::", 7, "ipv6"); // unique local

/** IPv4-mapped IPv6 (::ffff:a.b.c.d) is classified as the IPv4 address it carries. */
function unmap(address: string): string {
  const match = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return match?.[1] ?? address;
}

export function classifyAddress(raw: string): AddressClass {
  const address = unmap(raw);
  const family = isIP(address);
  if (family === 0) return "refused";
  const type = family === 4 ? "ipv4" : "ipv6";
  if (refused.check(address, type)) return "refused";
  if (loopback.check(address, type)) return "loopback";
  if (privateNets.check(address, type)) return "private";
  // Anything else IPv6 outside global unicast (2000::/3) is refused.
  if (type === "ipv6" && !/^[23]/i.test(address.replace(/^0+/, ""))) return "refused";
  return "public";
}
