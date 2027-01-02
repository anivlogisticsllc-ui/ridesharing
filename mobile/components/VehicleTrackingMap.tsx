
import { View } from "react-native";
import { Text } from "./DisplaySize";

type MapPoint = { latitude: number; longitude: number };
type Props = {
  navigation?: { heading: number | null; near: boolean; highway: boolean; trace?: {path:MapPoint[];arrowAt:number}|null; junctionPoint?: {latitude:number; longitude:number; meters:number} };
  line?: MapPoint[];
  actualPickup?: MapPoint | null;
  target?: MapPoint | null;
  pickup?: boolean;
  riderOnly?: boolean;
  rider?: MapPoint | null;

  location: { latitude: number; longitude: number } | null;
  height?: number;
};

// Native placeholder. Web uses VehicleTrackingMap.web.tsx.
// A native map requires a separate Expo-compatible implementation.
export default function VehicleTrackingMap({ location, height = 280 }: Props) {
  return (
    <View
      style={{
        height,
        borderRadius: 14,
        backgroundColor: "#e5e7eb",
        padding: 16,
        justifyContent: "center",
      }}
    >
      <Text style={{ color: "#374151" }}>
        {location
          ? `Vehicle location: ${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`
          : "Waiting for vehicle location..."}
      </Text>
      <Text style={{ color: "#6b7280", marginTop: 8 }}>
        Native map view is not yet configured. Open the web app to view the map.
      </Text>
    </View>
  );
}
