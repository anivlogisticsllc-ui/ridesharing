
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "./DisplaySize";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";

type Location = { latitude: number; longitude: number };
type MapPoint = { latitude: number; longitude: number };
type Props = {
  line?: MapPoint[];
  target?: MapPoint | null;
  pickup?: boolean;
  riderOnly?: boolean;
  rider?: MapPoint | null;
 location: Location | null; height?: number };

const token = process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN ?? "";

function movingPin(person=false) {
  const element=document.createElement("div");
  element.title=person?"Rider GPS":"Vehicle";
  element.textContent=person?"🚶":"🚙";
  element.style.cssText="border:3px solid "+(person?"#d97706":"#2563eb")+";border-radius:50%;font-size:23px;background:white;padding:3px;z-index:1";
  return new mapboxgl.Marker({element});
}

export default function VehicleTrackingMap({ location, height = 280, line, target, pickup, rider, riderOnly }: Props) {
  const follow = useRef(true);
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
    map.on("dragstart", () => { follow.current = false; });
    map.addControl(new mapboxgl.NavigationControl(), "top-right");

    if (location) {
    const coordinates: [number, number] = [
        location.longitude,
        location.latitude,
    ];

    markerRef.current = movingPin(riderOnly)
        .setLngLat(coordinates)
        .addTo(map);

    map.jumpTo({
        center: coordinates,
        zoom: 17,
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

    if (markerRef.current && markerRef.current.getElement().title !== (riderOnly?"Rider GPS":"Vehicle")) {
      markerRef.current.remove();
      markerRef.current=null;
    }
    if (!markerRef.current) {
      markerRef.current = movingPin(riderOnly)
        .setLngLat(coordinates)
        .addTo(map);
      map.jumpTo({ center: coordinates, zoom: 17 });
    } else {
      markerRef.current.setLngLat(coordinates);
      if (follow.current) map.easeTo({ center: coordinates, duration: 600 });
    }
  }, [location?.latitude, location?.longitude,riderOnly]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !line?.length) return;
    function draw() {
      if (!map || !line || map.getSource("trip-path")) return;
      map.addSource("trip-path", { type: "geojson", data: {
        type: "Feature", properties: {}, geometry: { type: "LineString",
          coordinates: line.map(p => [p.longitude, p.latitude]) }
      }});
      map.addLayer({ id: "trip-line", type: "line", source: "trip-path",
        paint: { "line-width": 5, "line-color": "#4f46e5" } });
    }
    if (map.isStyleLoaded()) draw();
    else map.once("idle", draw);
    return () => {
      map.off("idle", draw);
      if (mapRef.current !== map) return;
      if (map.getLayer("trip-line")) map.removeLayer("trip-line");
      if (map.getSource("trip-path")) map.removeSource("trip-path");
    };
  }, [line]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const pins: mapboxgl.Marker[] = [];
    if (target) pins.push(new mapboxgl.Marker({color: pickup ? "#059669" : "#dc2626"})
      .setLngLat([target.longitude,target.latitude]).addTo(map));
    if (rider) pins.push(movingPin(true)
      .setLngLat([rider.longitude,rider.latitude]).addTo(map));
    return () => { pins.forEach(pin => pin.remove()); };
  }, [target, pickup, rider]);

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
      {target && location ? <div style={{position:"absolute",top:10,left:10,display:"flex",gap:8}}>
        <button type="button" style={{background:"white",padding:10,borderRadius:8}} onClick={() => {
          follow.current = true;
          mapRef.current?.jumpTo({center:[location.longitude, location.latitude], zoom:17});
        }}>Center</button>
        {line?.length ? <button type="button" style={{background:"white",padding:10,borderRadius:8}} onClick={() => {
          follow.current = false;
          const bounds = new mapboxgl.LngLatBounds();
          line.forEach(p => bounds.extend([p.longitude,p.latitude]));
          mapRef.current?.fitBounds(bounds,{padding:55,maxZoom:16});
        }}>Overview</button> : null}
      </div> : null}
      {mapError ? (
        <Text style={{ color: "#b91c1c", padding: 4 }}>{mapError}</Text>
      ) : null}
    </View>
  );
}
