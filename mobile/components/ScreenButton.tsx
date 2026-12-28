import { Pressable, type ViewStyle } from "react-native";
import { Text } from "./DisplaySize";

export function ScreenButton({ onPress, label = "Back", style }: {
  onPress: () => void;
  label?: string;
  style?: ViewStyle;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [style, {
        backgroundColor: "#eef2ff", opacity: pressed ? 0.55 : 1,
        alignSelf: "flex-start", minHeight: 44, justifyContent: "center",
        paddingHorizontal: 14, borderRadius: 12,
      }]}>
      <Text style={{ fontWeight: "700", color: "#3730a3" }}>{label}</Text>
    </Pressable>
  );
}
