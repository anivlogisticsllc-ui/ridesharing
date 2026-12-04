import { ActivityIndicator, Pressable, Text } from "react-native";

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
        minHeight: 46,
        paddingHorizontal: 20,
        paddingVertical: 12,
        borderRadius: 14,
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
      <Text style={{ fontSize: 15, lineHeight: 20, fontWeight: "700", color: outlined ? "#334155" : "#ffffff", textAlign: "center" }}>
        {title}
      </Text>
    </Pressable>
  );
}
