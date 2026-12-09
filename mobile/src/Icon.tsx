import Svg, { Path } from 'react-native-svg';
import { color } from './theme';

/** The website's line icons (apps/web/src/constants.ts, ui/Icon.tsx), drawn the same way. */
export const ICON = {
  calendar: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M8 3v4M16 3v4',
  plus: 'M12 5v14M5 12h14',
  tag: 'M20 12l-8 8-9-9V4h7zM7.5 7.5h.01',
  user: 'M20 21a8 8 0 0 0-16 0M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  check: 'M9 12l2 2 4-4M5 4h14v16H5z',
  horse: 'M4 20V9l4-5 3 3h4l5 5v8',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6L4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
} as const;

export function Icon({ d, size = 22, tint }: { d: string; size?: number; tint?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={tint ?? color.ink} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <Path d={d} />
    </Svg>
  );
}
