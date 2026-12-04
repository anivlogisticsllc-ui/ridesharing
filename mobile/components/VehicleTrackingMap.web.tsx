
import { useEffect, useRef, useState } from "react";
import { View, Text } from "react-native";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";

type Location = { latitude: number; longitude: number };
type Props = { location: Location | null; height?: number };

const token = process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN ?? "";

export default function VehicleTrackingMap({ location, height = 280 }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markerRef = useRef<mapboxgl.Marker | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    if (!containerRef.current || !token) return;
    mapboxgl.accessToken = token;

    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: "mapbox://styles/mapbox/streets-v12",
      center: [-98.5795, 39.8283],
      zoom: 3,
    });

    mapRef.current = map;
    map.addControl(new mapboxgl.NavigationControl(), "top-right");

    if (location) {
    const coordinates: [number, number] = [
        location.longitude,
        location.latitude,
    ];

    markerRef.current = new mapboxgl.Marker({
        color: "#2563eb",
    })
        .setLngLat(coordinates)
        .addTo(map);

    map.jumpTo({
        center: coordinates,
        zoom: 15,
    });
    }

    map.on("error", (event) => {
      console.warn("[VehicleTrackingMap] Mapbox error", event.error);
      setMapError("Map tiles could not be loaded. Check the Mapbox token and network.");
    });

    return () => {
      markerRef.current?.remove();
      markerRef.current = null;
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!location) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }

    const coordinates: [number, number] = [
      location.longitude,
      location.latitude,
    ];

    if (!markerRef.current) {
      markerRef.current = new mapboxgl.Marker({ color: "#2563eb" })
        .setLngLat(coordinates)
        .addTo(map);
      map.jumpTo({ center: coordinates, zoom: 15 });
    } else {
      markerRef.current.setLngLat(coordinates);
      map.easeTo({ center: coordinates, duration: 600 });
    }
  }, [location]);

  if (!token) {
    return (
      <View style={{ height, justifyContent: "center", padding: 16, backgroundColor: "#e5e7eb" }}>
        <Text>Mapbox public token is not configured.</Text>
      </View>
    );
  }

  return (
    <View style={{ height, borderRadius: 14, overflow: "hidden", backgroundColor: "#e5e7eb" }}>
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      {mapError ? (
        <Text style={{ color: "#b91c1c", padding: 4 }}>{mapError}</Text>
      ) : null}
    </View>
  );
}
