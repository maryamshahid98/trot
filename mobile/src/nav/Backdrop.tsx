import { StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { color } from '../theme';

/** The soft background behind every screen: a gentle wash with two large colour glows, so the glass above it has something to blur. */
export function Backdrop() {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <LinearGradient colors={[color.bgA, color.bgB]} style={StyleSheet.absoluteFill} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} />
      <View style={{ position: 'absolute', top: -90, right: -80, width: 300, height: 300, borderRadius: 150, backgroundColor: color.orb }} />
      <View style={{ position: 'absolute', top: 360, left: -140, width: 320, height: 320, borderRadius: 160, backgroundColor: color.orb2 }} />
      <View style={{ position: 'absolute', bottom: -120, right: -60, width: 280, height: 280, borderRadius: 140, backgroundColor: color.orb }} />
      <View style={{ position: 'absolute', bottom: -70, left: -90, width: 260, height: 260, borderRadius: 130, backgroundColor: color.orb2 }} />
    </View>
  );
}
