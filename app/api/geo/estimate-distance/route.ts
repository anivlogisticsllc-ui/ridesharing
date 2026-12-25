import { routeQuote } from "@/lib/meter/routeQuote";
import { NextRequest, NextResponse } from "next/server";

const MAPBOX_ACCESS_TOKEN = process.env.MAPBOX_ACCESS_TOKEN;

if (!MAPBOX_ACCESS_TOKEN) {
  console.warn("MAPBOX_ACCESS_TOKEN is not set.");
}

type Coord = { lat: number; lng: number };

type SuccessResponse = {
  ok: true;
  miles: number; seconds: number; baseCents: number; distanceMiles: number;
  origin: Coord;
  destination: Coord;
};

type ErrorResponse = {
  ok: false;
  error: string;
};

async function geocodeAddress(address: string): Promise<Coord | null> {
  const encoded = encodeURIComponent(address);
  const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encoded}.json?access_token=${MAPBOX_ACCESS_TOKEN}&limit=1&country=US`;

  const res = await fetch(url);
  if (!res.ok) {
    console.error("[geocodeAddress] Mapbox error:", await res.text());
    return null;
  }

  const data = await res.json();
  const feature = data.features?.[0];
  if (!feature || !feature.center) return null;

  const [lng, lat] = feature.center;
  if (typeof lat !== "number" || typeof lng !== "number") return null;

  return { lat, lng };
}

export async function POST(req: NextRequest) {
  if (!MAPBOX_ACCESS_TOKEN) {
    return NextResponse.json<ErrorResponse>(
      { ok: false, error: "Mapbox token not configured" },
      { status: 500 }
    );
  }

  try {
    const body = await req.json();
    if (body.pickupLat != null && body.dropoffLat != null) {
      const origin={lat:body.pickupLat,lng:body.pickupLng};
      const destination={lat:body.dropoffLat,lng:body.dropoffLng};
      const quote=await routeQuote(origin,destination);
      return quote ? NextResponse.json({ok:true,...quote,distanceMiles:quote.miles,origin,destination})
        : NextResponse.json({ok:false,error:"Driving route unavailable."},{status:502});
    }
    const originAddress = (body.originAddress || "").trim();
    const destinationAddress = (body.destinationAddress || "").trim();

    if (!originAddress || !destinationAddress) {
      return NextResponse.json<ErrorResponse>(
        { ok: false, error: "originAddress and destinationAddress are required" },
        { status: 400 }
      );
    }

    const [origin, destination] = await Promise.all([
      body.originPoint ?? geocodeAddress(originAddress),
      body.destinationPoint ?? geocodeAddress(destinationAddress),
    ]);

    if (!origin) {
      return NextResponse.json<ErrorResponse>({
        ok: false,
        error: "Could not geocode origin address",
      });
    }

    if (!destination) {
      return NextResponse.json<ErrorResponse>({
        ok: false,
        error: "Could not geocode destination address",
      });
    }

    const quote = await routeQuote(origin,destination);
    if (!quote) return NextResponse.json({ok:false,error:"Driving route unavailable. Check both addresses and retry."},{status:502});
    const payload = {ok:true as const,...quote,distanceMiles:quote.miles,origin,destination};
    return NextResponse.json<SuccessResponse>(payload);
  } catch (err) {
    console.error("[/api/geo/estimate-distance] error:", err);
    return NextResponse.json<ErrorResponse>(
      { ok: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
