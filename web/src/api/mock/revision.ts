let serial = 1;
let current = serial.toString(16).padStart(16, '0');

export const revision = () => current;
export const changed = () => {
  serial++;
  current = serial.toString(16).padStart(16, '0');
  return current;
};
export const restoreRevision = (rev: string) => {
  current = rev;
  return current;
};
