const KIB = 1024;
const MIB = KIB * 1024;
const GIB = MIB * 1024;

// "21.3 GiB", "48 MiB", "12 KiB", or "512 B".
export const sizeText = (value: number | string) => {
  const n = Number(value);
  if (n >= GIB) {
    return `${(n / GIB).toFixed(1)} GiB`;
  }
  if (n >= MIB) {
    return `${String(Math.round(n / MIB))} MiB`;
  }
  return n >= KIB ? `${String(Math.round(n / KIB))} KiB` : `${String(n)} B`;
};
