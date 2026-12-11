/** 250 gives "2.5", 10 gives "0.1", 200 gives "2". */
export function percent(bps: number): string {
  return String(bps / 100);
}

