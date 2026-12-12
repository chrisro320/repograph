import { Scale } from 'lucide-react';

export function ClassificationIcon({ size = 14 }: { size?: 14 | 16 | 24 }) {
  return <Scale size={size} aria-hidden="true" />;
}
