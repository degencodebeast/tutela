/** The short form of an address for narrow places: the first six and last four characters ("0x1234...abcd"). */
export function shortAddress(address: string): string {
  return address.length <= 13 ? address : `${address.slice(0, 6)}...${address.slice(-4)}`;
}
