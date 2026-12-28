import { ActivityIndicator, Pressable } from "react-native";
import { Text, useDisplaySize } from "./DisplaySize";

type Props = {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "start" | "complete";
  disabled?: boolean;
  loading?: boolean;
  compact?: boolean;
};

export default function DriverActionButton({
  title, onPress, variant = "primary", disabled = false,
  loading = false, compact = false,
}: Props) {
  const large = useDisplaySize() === "Large";
  const blocked = disabled || loading;
  const outlined = variant === "secondary";
  const color = variant === "start" ? "#15803d"
    : variant === "complete" ? "#1d4ed8" : "#4f46e5";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: blocked, busy: loading }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => ({
        maxWidth: "100%",
        minHeight: large ? 54 : compact ? 44 : 48,
        paddingHorizontal: compact ? 14 : 18,
        paddingVertical: compact ? 9 : 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: outlined ? "#cbd5e1" : color,
        backgroundColor: outlined ? (pressed ? "#e2e8f0" : "#ffffff") : color,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 9,
        alignSelf: compact ? "flex-start" : "stretch",
        opacity: blocked ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      {loading ? <ActivityIndicator size="small" color={outlined ? "#334155" : "#ffffff"} /> : null}
      <Text style={{ flexShrink: 1, fontSize: compact ? 14 : 16, fontWeight: "700", color: outlined ? "#334155" : "#ffffff", textAlign: "center" }}>
        {title}
      </Text>
    </Pressable>
  );
}
