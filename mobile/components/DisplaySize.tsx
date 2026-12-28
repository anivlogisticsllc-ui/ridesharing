import { forwardRef, useSyncExternalStore } from "react";
import { Platform, Pressable, StyleSheet, Text as NativeText, TextInput as NativeInput,
  View, type TextProps, type TextInputProps, type TextStyle, type StyleProp } from "react-native";
import * as SecureStore from "expo-secure-store";

const options = ["Standard", "Large", "System"] as const;
type Size = typeof options[number];
const key = "hdriven_display_size_v1";
const listeners = new Set<() => void>();
let state: {size: Size; warning: string} = {size:"Standard", warning:""};
let started = false;
let revision = 0;
let pending = Promise.resolve();

function publish(size: Size, warning = "") {
  state = {size, warning};
  listeners.forEach(listener => listener());
}
async function restore() {
  try {
    const stored = Platform.OS === "web" ? localStorage.getItem(key) : await SecureStore.getItemAsync(key);
    const valid = options.find(item => item === stored);
    if (!revision && valid) publish(valid);
  } catch {
    if (!revision) publish("Standard", "Could not load your preference. Choose a size to retry.");
  }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) { started = true; void restore(); }
  return () => { listeners.delete(listener); };
}
function select(size: Size) {
  const request = ++revision;
  publish(size);
  pending = pending.then(async () => {
    if (revision !== request) return;
    if (Platform.OS === "web") localStorage.setItem(key, size);
    else await SecureStore.setItemAsync(key, size);
  }).catch(() => {
    if (revision === request) publish(size, "Size changed for this session only. Tap again to save.");
  });
}
const snapshot = () => state;
const server = () => "Standard" as const;
export function useDisplaySize(): Size {
  return useSyncExternalStore(subscribe, () => state.size, server);
}

// Preserve native scaling in System and respect existing limits on compact labels.
function typography(size: Size, style: StyleProp<TextStyle>, allow?: boolean, cap?: number | null) {
  if (allow === false || size === "System") return {allowFontScaling:allow, style};
  if (size === "Standard") return {allowFontScaling:false, style};
  const base: TextStyle = StyleSheet.flatten(style) || {};
  const factor = Math.min(1.22, cap && cap >= 1 ? cap : 1.22);
  const larger: TextStyle = {fontSize: Math.round((base.fontSize ?? 14) * factor)};
  if (base.lineHeight) larger.lineHeight = Math.ceil(base.lineHeight * factor);
  return {allowFontScaling:false, style:[style, larger]};
}
export function Text(props: TextProps) {
  const size = useDisplaySize();
  return <NativeText {...props} {...typography(size, props.style, props.allowFontScaling, props.maxFontSizeMultiplier)} />;
}
export type TextInput = NativeInput;
export const TextInput = forwardRef<NativeInput, TextInputProps>((props, ref) => {
  const size = useDisplaySize();
  return <NativeInput {...props} ref={ref} {...typography(size, props.style, props.allowFontScaling, props.maxFontSizeMultiplier)} />;
});

export function DisplayPicker() {
  const {size, warning} = useSyncExternalStore(subscribe, snapshot, snapshot);
  return <View style={{paddingHorizontal:16,paddingVertical:12,gap:8,backgroundColor:"#f8fafc"}}>
    <Text style={{color:"#0f172a",fontSize:15,fontWeight:"700"}}>Display size</Text>
    <View accessibilityRole="radiogroup" style={{flexDirection:"row",flexWrap:"wrap",gap:5}}>
      {options.map(option => {
        const active = option === size;
        return <Pressable key={option} onPress={()=>select(option)} accessibilityRole="radio"
          accessibilityState={{checked:active}} style={{flexGrow:1,minHeight:size==="Large"?50:44,
            paddingHorizontal:8,paddingVertical:8,borderRadius:10,alignItems:"center",justifyContent:"center",
            backgroundColor:active?"#4f46e5":"#e2e8f0"}}>
          <Text maxFontSizeMultiplier={1.35} style={{fontSize:13,fontWeight:"700",color:active?"white":"#334155"}}>{option}</Text>
        </Pressable>;
      })}
    </View>
    <Text style={{color:"#475569",fontSize:13}}>{size==="System"?"Follows your device text size.":size==="Large"?"Larger text and controls.":"Compact text and controls."}</Text>
    {!!warning && <Text accessibilityRole="alert" style={{color:"#92400e"}}>{warning}</Text>}
  </View>;
}
