import { View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { APP_NAME } from './config';
import { color, font } from './theme';
import { Text } from './ui';

/** The Saddlio mark from the website: four rounded squares in a diagonal pattern. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Rect x="2" y="2" width="28" height="28" rx="9" fill={color.accent} />
      <Rect x="34" y="2" width="28" height="28" rx="9" fill={color.ink} />
      <Rect x="2" y="34" width="28" height="28" rx="9" fill={color.ink} />
      <Rect x="34" y="34" width="28" height="28" rx="9" fill={color.accent} />
    </Svg>
  );
}
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <LogoMark size={size} />
      <Text style={{ fontFamily: font.displayBold, fontSize: Math.round(size * 0.8), letterSpacing: -1 }}>{APP_NAME.toLowerCase()}<Text style={{ color: color.accent, fontFamily: font.displayBold, fontSize: Math.round(size * 0.8) }}>.</Text></Text>
    </View>
  );
}
