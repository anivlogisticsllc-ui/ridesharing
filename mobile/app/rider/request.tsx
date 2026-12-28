// mobile/app/rider/request.tsx

import * as Location from "expo-location";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../../components/DisplaySize";

import DateField from "../../components/DateField";
import { apiRequest } from "../../services/api";
import { getAuthToken } from "../../services/auth";

type DepartureMode = "ASAP" | "SCHEDULED";
type PaymentType = "CARD" | "CASH";

type AddressSuggestion = {
  venue?:string; detail?:string; preview?:boolean;
  id: string;
  label: string;
  streetNumber: string;
  streetName: string;
  city: string;
  state: string;
  zip: string;
  lat: number | null;
  lng: number | null;
};

type SuggestResponse =
  | {
      ok: true;
      suggestions: AddressSuggestion[];
    }
  | {
      ok: false;
      error: string;
    };

type EstimateResponse =
  | {
      cancellationPolicy?: Policy;
      ok: true;
      seconds:number; baseCents:number; miles: number;
      origin: {
        lat: number;
        lng: number;
      };
      destination: {
        lat: number;
        lng: number;
      };
    }
  | {
      ok: false;
      error: string;
    };

type PaymentMethodResponse =
  | {
      ok: true;
      hasPaymentMethod: boolean;
      card: {
        brand: string | null;
        last4: string | null;
        expMonth: number | null;
        expYear: number | null;
      } | null;
    }
  | {
      ok: false;
      error: string;
    };

type RideRequestResponse =
  | {
      ok: true;
      ride: {
        id: string;
      };
      booking?: {
        id: string;
      } | null;
    }
  | {
      ok: false;
      error: string;
    };

type EstimatedTrip = {
  policy: Policy | null;
  seconds:number; baseCents:number; miles: number;
  origin: {
    lat: number;
    lng: number;
  };
  destination: {
    lat: number;
    lng: number;
  };
};

function safeRequestId() {
  if (
    typeof globalThis.crypto !== "undefined" &&
    "randomUUID" in globalThis.crypto
  ) {
    return globalThis.crypto.randomUUID();
  }

  return `req_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function buildAddress(parts: {
  streetNumber: string;
  streetName: string;
  city: string;
  state: string;
  zip: string;
}) {
  const street = [parts.streetNumber.trim(), parts.streetName.trim()]
    .filter(Boolean)
    .join(" ");

  const cityState = [parts.city.trim(), parts.state.trim().toUpperCase()]
    .filter(Boolean)
    .join(", ");

  const zip = parts.zip.trim();

  if (!street || !cityState || !zip) {
    return "";
  }

  return `${street}, ${cityState} ${zip}`;
}

function formatFare(cents: number, paymentType: PaymentType) {
  const base = cents/100;
  const final = paymentType === "CASH" ? (cents-Math.round(cents*0.1))/100 : base;

  return {
    base,
    final,
  };
}

type Policy = { enabled: false } |
  { enabled: true; paymentType: "ANY"; version: string; feeCents: 300 };

function validPolicy(p?: Policy): Policy | null {
  if (p && (p.enabled === false ||
      (p.enabled === true && p.paymentType === "ANY" && p.feeCents === 300 &&
       typeof p.version === "string" && p.version.trim()))) return p;
  return null;
}

// Compatibility with a server that predates policy-bearing quotes.
// Never infer that a failed lookup means cancellation fees are disabled.
async function legacyPolicy(): Promise<Policy | null> {
  for (const path of ["/api/mobile/rider/cancellation-policy", "/api/rider/cancellation-policy"]) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 4000);
    try {
      const data = await apiRequest<{ok:boolean; policy?:Policy}>(path, {signal:controller.signal});
      if (data?.ok === true) return validPolicy(data.policy);
    } catch {
      // The older web endpoint may only be readable by a native client.
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function consentFor(policy: Policy, paymentType: PaymentType) {
  return policy.enabled
    ? { accepted: true, version: policy.version, feeCents: policy.feeCents, paymentType }
    : undefined;
}

export default function RiderRequestScreen() {
  const router = useRouter();

  const [paymentType, setPaymentType] = useState<PaymentType>("CASH");
  const [departureMode, setDepartureMode] =
    useState<DepartureMode>("ASAP");

  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");

  const [searching,setSearching]=useState<string|null>(null);
  const [fromPin,setFromPin]=useState<AddressSuggestion|null>(null);
  const [toPin,setToPin]=useState<AddressSuggestion|null>(null);
  const quoteRevision=useRef(0);
  const [originQuery, setOriginQuery] = useState("");
  const [destinationQuery, setDestinationQuery] = useState("");

  const [originSuggestions, setOriginSuggestions] =
    useState<AddressSuggestion[]>([]);
  const [destinationSuggestions, setDestinationSuggestions] =
    useState<AddressSuggestion[]>([]);

  const [originStreetNumber, setOriginStreetNumber] = useState("");
  const [originStreetName, setOriginStreetName] = useState("");
  const [originCity, setOriginCity] = useState("");
  const [originState, setOriginState] = useState("");
  const [originZip, setOriginZip] = useState("");

  const [destinationStreetNumber, setDestinationStreetNumber] =
    useState("");
  const [destinationStreetName, setDestinationStreetName] =
    useState("");
  const [destinationCity, setDestinationCity] = useState("");
  const [destinationState, setDestinationState] = useState("");
  const [destinationZip, setDestinationZip] = useState("");

  const [passengerCount, setPassengerCount] = useState("1");

  const [estimatedTrip, setEstimatedTrip] =
    useState<EstimatedTrip | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkingCard, setCheckingCard] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const policy = estimatedTrip?.policy;
  const [attempt,retryPolicy] = useState(0);
  const submittingRef = useRef(false);
  const formRevision = useRef(0);

  const [clientRequestId, setClientRequestId] =
    useState(() => safeRequestId());

  function pin(s: AddressSuggestion|null, address:string){
    if(!s?.venue || s.preview || s.lat==null || s.lng==null || buildAddress(s)!==address) return undefined;
    return {lat:s.lat,lng:s.lng};
  }
  const originAddress = useMemo(
    () =>
      buildAddress({
        streetNumber: originStreetNumber,
        streetName: originStreetName,
        city: originCity,
        state: originState,
        zip: originZip,
      }),
    [
      originStreetNumber,
      originStreetName,
      originCity,
      originState,
      originZip,
    ]
  );

  const destinationAddress = useMemo(
    () =>
      buildAddress({
        streetNumber: destinationStreetNumber,
        streetName: destinationStreetName,
        city: destinationCity,
        state: destinationState,
        zip: destinationZip,
      }),
    [
      destinationStreetNumber,
      destinationStreetName,
      destinationCity,
      destinationState,
      destinationZip,
    ]
  );

  const fare = useMemo(
    () =>
      estimatedTrip
        ? formatFare(estimatedTrip.baseCents, paymentType)
        : null,
    [estimatedTrip, paymentType]
  );

  useEffect(()=>{
    formRevision.current++;
    setError(null);
  },[originAddress,destinationAddress,originQuery,destinationQuery,fromPin,toPin,
    paymentType,passengerCount,departureMode,scheduledDate,scheduledTime]);

  const seq=useRef({ORIGIN:0,DESTINATION:0});
  async function loadSuggestions(
    query: string,
    target: "ORIGIN" | "DESTINATION",
    streetOnly = false
  ) {
    const id=++seq.current[target];
    (target==="ORIGIN"?setOriginSuggestions:setDestinationSuggestions)([]);
    const trimmed = query.trim();

    if (trimmed.length < 3) {
      if (target === "ORIGIN") {
        setOriginSuggestions([]);
      } else {
        setDestinationSuggestions([]);
      }
      return;
    }

    try {
      await new Promise(resolve=>setTimeout(resolve,350));
      if(id!==seq.current[target]) return;
      let near="";
      try {
        if((await Location.getForegroundPermissionsAsync()).granted){
          const loc=await Location.getLastKnownPositionAsync({maxAge:300000});
          if(loc) near="&nearLat="+loc.coords.latitude.toFixed(2)+"&nearLng="+loc.coords.longitude.toFixed(2);
        }
      }catch{}
      if(id!==seq.current[target]) return;
      const data = await apiRequest<SuggestResponse>(
        `/api/mobile/geo/suggest?places=${streetOnly ? "0" : "1"}&q=${encodeURIComponent(trimmed)}${near}`
      );

      if (id!==seq.current[target] || !data.ok) {
        return;
      }

      const results = streetOnly ? data.suggestions.filter(row =>
        !row.preview && row.streetName && row.city && row.state && /^\d{5}$/.test(row.zip) &&
        (row.streetNumber || /terminal|garage/i.test(row.streetName))
      ) : data.suggestions;
      if (target === "ORIGIN") {
        setOriginSuggestions(results);
      } else {
        setDestinationSuggestions(results);
      }
    } catch {
      // Suggestions are optional. Manual entry remains available.
    }
  }

  function applySuggestion(
    suggestion: AddressSuggestion,
    target: "ORIGIN" | "DESTINATION"
  ) {
    if(suggestion.preview) return;
    seq.current[target]++;
    (target==="ORIGIN"?setFromPin:setToPin)(suggestion);
    setError(null);

    if (target === "ORIGIN") {
      setOriginQuery(suggestion.label);
      setOriginStreetNumber(suggestion.streetNumber);
      setOriginStreetName(suggestion.streetName);
      setOriginCity(suggestion.city);
      setOriginState(suggestion.state);
      setOriginZip(suggestion.zip);
      setOriginSuggestions([]);
      return;
    }

    setDestinationQuery(suggestion.label);
    setDestinationStreetNumber(suggestion.streetNumber);
    setDestinationStreetName(suggestion.streetName);
    setDestinationCity(suggestion.city);
    setDestinationState(suggestion.state);
    setDestinationZip(suggestion.zip);
    setDestinationSuggestions([]);
  }

  async function estimateDistance(
    origin: string,
    destination: string
  ): Promise<EstimatedTrip | null> {
    const revision=quoteRevision.current;
    try {
      setEstimating(true);

      const data = await apiRequest<EstimateResponse>(
        "/api/mobile/geo/estimate-distance",
        {
          method: "POST",
          body: {
            originPoint:pin(fromPin,origin), destinationPoint:pin(toPin,destination),
            originAddress: origin,
            destinationAddress: destination,
          },
        }
      );

      if(revision!==quoteRevision.current) return null;
      if (!data.ok) {
        setEstimatedTrip(null);
        setError(data.error || "Could not estimate distance.");
        return null;
      }

      if (!Number.isSafeInteger(data.baseCents) || !data.seconds) {
        setError("This server does not support route pricing yet.");
        return null;
      }
      const quotePolicy = data.cancellationPolicy === undefined
        ? await legacyPolicy() : validPolicy(data.cancellationPolicy);
      if (revision !== quoteRevision.current) return null;
      const trip: EstimatedTrip = {
        policy: quotePolicy,
        seconds:data.seconds,baseCents:data.baseCents,miles: data.miles,
        origin: data.origin,
        destination: data.destination,
      };

      setEstimatedTrip(trip);
      setError(null);

      return trip;
    } catch (err) {
      if (revision!==quoteRevision.current) return null;
      setEstimatedTrip(null);
      setError(
        err instanceof Error
          ? err.message
          : "Could not estimate distance."
      );
      return null;
    } finally {
      if (revision===quoteRevision.current) setEstimating(false);
    }
  }

  useEffect(() => {
    quoteRevision.current++;
    setEstimating(false);
    setEstimatedTrip(null);

    if (!originAddress || !destinationAddress) {
      return;
    }

    const timer = setTimeout(() => {
      void estimateDistance(originAddress, destinationAddress);
    }, 500);

    return () => clearTimeout(timer);
  }, [originAddress, destinationAddress,fromPin,toPin,attempt]);

  async function checkCardOnFile() {
    try {
      setCheckingCard(true);

      const token = await getAuthToken();

      const data = await apiRequest<PaymentMethodResponse>(
        "/api/mobile/rider/payment-method-status",
        {
          token,
        }
      );

      if (!data.ok) {
        return {
          ok: false,
          error: data.error,
        };
      }

      if (!data.hasPaymentMethod) {
        return {
          ok: false,
          error: "A card is required before requesting a ride.",
        };
      }

      return {
        ok: true,
      };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Could not verify card on file.",
      };
    } finally {
      setCheckingCard(false);
    }
  }

  function buildDepartureTime() {
    if (departureMode === "ASAP") {
      return new Date().toISOString();
    }

    if (!scheduledDate || !scheduledTime) {
      return null;
    }

    const local = new Date(`${scheduledDate}T${scheduledTime}:00`);

    if (Number.isNaN(local.getTime())) {
      return null;
    }

    return local.toISOString();
  }

  async function submitRide() {
    if (submittingRef.current || requestDisabled || !policy) return;
    submittingRef.current = true;
    const revision = formRevision.current;
    setSubmitting(true);
    try {
      setError(null);

      if (!originAddress || !destinationAddress) {
        setError("Please complete both addresses.");
        return;
      }

      if (
        !/^\d{5}$/.test(originZip.trim()) ||
        !/^\d{5}$/.test(destinationZip.trim())
      ) {
        setError("ZIP codes must be 5 digits.");
        return;
      }

      const passengers = Number(passengerCount);

      if (
        !Number.isFinite(passengers) ||
        passengers < 1 ||
        passengers > 6
      ) {
        setError("Passenger count must be between 1 and 6.");
        return;
      }

      const departureTime = buildDepartureTime();

      if (!departureTime) {
        setError("Please select a valid departure date and time.");
        return;
      }

      const trip = estimatedTrip;
      if (!trip) return;

      const cardCheck = await checkCardOnFile();
      if (revision !== formRevision.current) return;

      if (!cardCheck.ok) {
        setError(
          cardCheck.error ??
            "A card is required before requesting a ride."
        );
        return;
      }

      const token = await getAuthToken();
      if (revision !== formRevision.current) return;

      const data = await apiRequest<RideRequestResponse>(
        "/api/mobile/rider/request-ride",
        {
          method: "POST",
          token,
          body: {
            clientRequestId,
            cancellationConsent: consentFor(policy, paymentType),
            originCity: pin(fromPin,originAddress) ? fromPin!.label : originAddress,
            originLat: trip.origin.lat,
            originLng: trip.origin.lng,
            destinationCity: pin(toPin,destinationAddress) ? toPin!.label : destinationAddress,
            destinationLat: trip.destination.lat,
            destinationLng: trip.destination.lng,
            departureTime,
            passengerCount: passengers,
            distanceMiles: trip.miles,
            paymentType,
          },
        }
      );

      if (!data.ok) {
        if (revision !== formRevision.current) return;
        setError(data.error || "Failed to request ride.");
        return;
      }

      const rideId = data.ride?.id;

      if (!rideId) {
        setError("Ride was created but no ride ID was returned.");
        return;
      }

      setClientRequestId(safeRequestId());

      router.replace(`/rider/trip/${encodeURIComponent(rideId)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to request this ride.";
      if (/cancellation policy has changed or has not been accepted/i.test(message)) {
        setEstimatedTrip(null);
        retryPolicy(n=>n+1);
        if (revision === formRevision.current)
          setError("The policy changed. Review the updated terms before requesting again.");
      } else if (revision === formRevision.current) setError(message);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const requestDisabled =
    !policy ||
    submitting ||
    estimating ||
    checkingCard ||
    !originAddress ||
    !destinationAddress ||
    !estimatedTrip;

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        padding: 18,
        paddingBottom: 30,
        backgroundColor: "#f9fafb",
      }}
    >
      <Pressable
        onPress={() => router.canGoBack() ? router.back() : router.replace("/rider/bookings")}
        style={{
          alignSelf: "flex-start",
          marginBottom: 14,
        }}
      >
        <Text
          style={{
            color: "#2563eb",
            fontWeight: "600",
          }}
        >
          ← Back
        </Text>
      </Pressable>

      <Text
        style={{
          fontSize: 28,
          fontWeight: "600",
        }}
      >
        Request a ride
      </Text>

      <Text
        style={{
          marginTop: 5,
          color: "#6b7280",
          marginBottom: 16,
        }}
      >
        Enter your trip details and choose how you want to pay.
      </Text>

      <View
        style={{
          borderWidth: 1,
          borderColor: "#fde68a",
          backgroundColor: "#fffbeb",
          borderRadius: 14,
          padding: 12,
          marginBottom: 16,
        }}
      >
        <Text
          style={{
            fontWeight: "600",
            color: "#92400e",
          }}
        >
          Cash rides
        </Text>

        <Text
          style={{
            color: "#92400e",
            marginTop: 3,
            lineHeight: 19,
          }}
        >
          Get 10% off when cash is paid in person. A card on file is
          still required.
        </Text>
      </View>

      <Section title="Payment">
        <SegmentedControl
          options={[
            {
              label: "Cash · 10% off",
              selected: paymentType === "CASH",
              onPress: () => setPaymentType("CASH"),
            },
            {
              label: "Card",
              selected: paymentType === "CARD",
              onPress: () => setPaymentType("CARD"),
            },
          ]}
        />
      </Section>

      <AddressSection
        title="From"
        active={searching==="From"}
        setActive={open=>setSearching(open ? "From" : null)}
        query={originQuery}
        setQuery={(value,streetOnly) => {
          setFromPin(null); setOriginStreetNumber("");setOriginStreetName("");setOriginCity("");setOriginState("");setOriginZip("");
          setOriginQuery(value);
          void loadSuggestions(value, "ORIGIN",streetOnly);
        }}
        suggestions={originSuggestions}
        applySuggestion={(s) => applySuggestion(s, "ORIGIN")}
        streetNumber={originStreetNumber}
        setStreetNumber={setOriginStreetNumber}
        streetName={originStreetName}
        setStreetName={setOriginStreetName}
        city={originCity}
        setCity={setOriginCity}
        state={originState}
        setState={setOriginState}
        zip={originZip}
        setZip={setOriginZip}
      />

      <AddressSection
        title="To"
        active={searching==="To"}
        setActive={open=>setSearching(open ? "To" : null)}
        query={destinationQuery}
        setQuery={(value,streetOnly) => {
          setToPin(null); setDestinationStreetNumber("");setDestinationStreetName("");setDestinationCity("");setDestinationState("");setDestinationZip("");
          setDestinationQuery(value);
          void loadSuggestions(value, "DESTINATION",streetOnly);
        }}
        suggestions={destinationSuggestions}
        applySuggestion={(s) => applySuggestion(s, "DESTINATION")}
        streetNumber={destinationStreetNumber}
        setStreetNumber={setDestinationStreetNumber}
        streetName={destinationStreetName}
        setStreetName={setDestinationStreetName}
        city={destinationCity}
        setCity={setDestinationCity}
        state={destinationState}
        setState={setDestinationState}
        zip={destinationZip}
        setZip={setDestinationZip}
      />

      <Section title="Departure">
        <SegmentedControl
          options={[
            {
              label: "ASAP",
              selected: departureMode === "ASAP",
              onPress: () => setDepartureMode("ASAP"),
            },
            {
              label: "Schedule",
              selected: departureMode === "SCHEDULED",
              onPress: () => setDepartureMode("SCHEDULED"),
            },
          ]}
        />

        {departureMode === "SCHEDULED" ? (
          <View
            style={{
              marginTop: 10,
              gap: 8,
            }}
          >
            <DateField
              label="Date"
              value={scheduledDate}
              onChange={setScheduledDate}
            />

            <TextInput
              value={scheduledTime}
              onChangeText={setScheduledTime}
              placeholder="Time, e.g. 14:30"
              keyboardType="numbers-and-punctuation"
              style={inputStyle}
            />

            <Text
              style={{
                color: "#6b7280",
                fontSize: 12,
              }}
            >
              Time is currently entered in 24-hour format.
            </Text>
          </View>
        ) : null}
      </Section>

      <Section title="Passengers">
        <TextInput
          value={passengerCount}
          onChangeText={setPassengerCount}
          placeholder="1"
          keyboardType="number-pad"
          style={inputStyle}
        />
      </Section>

      <TripSummary
        estimating={estimating}
        estimatedTrip={estimatedTrip}
        fare={fare}
        paymentType={paymentType}
      />

      {estimatedTrip && !policy ? (
        <View style={{marginBottom:14}}>
          <Pressable accessibilityRole="button" onPress={()=>retryPolicy(n=>n+1)}
            style={{padding:12,backgroundColor:"#eef2ff",borderRadius:10}}>
            <Text style={{color:"#3730a3"}}>The estimate server did not provide a valid cancellation policy. Check the API connection and tap to refresh the estimate.</Text>
          </Pressable>
        </View>
      ) : policy?.enabled ? (
        <Text style={{color:"#475569",fontSize:13,lineHeight:19,marginBottom:14}}>
          A ${(policy.feeCents/100).toFixed(2)} cancellation fee applies after driver acceptance and before trip start, subject to applicable exceptions. The fee is charged to your card. By tapping Request ride you accept this policy.
        </Text>
      ) : null}

      {error ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: "#fecaca",
            backgroundColor: "#fef2f2",
            borderRadius: 12,
            padding: 12,
            marginBottom: 14,
          }}
        >
          <Text
            style={{
              color: "#b91c1c",
            }}
          >
            {error}
          </Text>
        </View>
      ) : null}

      <Pressable
        onPress={() => void submitRide()}
        disabled={requestDisabled}
        style={({ pressed }) => ({
          minHeight: 50,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: requestDisabled ? "#9ca3af" : "#111827",
          borderRadius: 16,
          paddingHorizontal: 18,
          opacity: pressed && !requestDisabled ? 0.88 : 1,
        })}
      >
        {submitting || checkingCard ? (
          <ActivityIndicator color="#ffffff" />
        ) : (
          <Text
            style={{
              color: "#ffffff",
              fontWeight: "600",
              fontSize: 16,
            }}
          >
            Request ride
          </Text>
        )}
      </Pressable>
    </ScrollView>
  );
}

const inputStyle = {
  borderWidth: 1,
  borderColor: "#d1d5db",
  borderRadius: 12,
  paddingVertical: 10,
  paddingHorizontal: 12,
  backgroundColor: "#ffffff",
} as const;

function Section(props: {
  title: string;
  children: ReactNode;
}) {
  return (
    <View
      style={{
        marginBottom: 15,
      }}
    >
      <Text
        style={{
          fontSize: 15,
          fontWeight: "600",
          marginBottom: 7,
          color: "#111827",
        }}
      >
        {props.title}
      </Text>

      {props.children}
    </View>
  );
}

function SegmentedControl(props: {
  options: Array<{
    label: string;
    selected: boolean;
    onPress: () => void;
  }>;
}) {
  return (
    <View
      style={{
        alignSelf: "flex-start",
        flexDirection: "row",
        backgroundColor: "#e5e7eb",
        borderRadius: 12,
        padding: 3,
        gap: 3,
      }}
    >
      {props.options.map((option) => (
        <Pressable
          key={option.label}
          onPress={option.onPress}
          style={({ pressed }) => ({
            paddingVertical: 8,
            paddingHorizontal: 14,
            borderRadius: 10,
            backgroundColor: option.selected ? "#111827" : "transparent",
            opacity: pressed ? 0.82 : 1,
          })}
        >
          <Text
            style={{
              color: option.selected ? "#ffffff" : "#374151",
              fontWeight: option.selected ? "600" : "500",
              fontSize: 13,
            }}
          >
            {option.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function TripSummary(props: {
  estimating: boolean;
  estimatedTrip: EstimatedTrip | null;
  fare: {
    base: number;
    final: number;
  } | null;
  paymentType: PaymentType;
}) {
  if (props.estimating) {
    return (
      <View
        style={{
          borderWidth: 1,
          borderColor: "#e5e7eb",
          borderRadius: 16,
          padding: 14,
          backgroundColor: "#ffffff",
          marginBottom: 15,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
        }}
      >
        <ActivityIndicator />

        <Text
          style={{
            color: "#6b7280",
          }}
        >
          Calculating route and fare...
        </Text>
      </View>
    );
  }

  if (!props.estimatedTrip || !props.fare) {
    return (
      <View
        style={{
          borderWidth: 1,
          borderColor: "#e5e7eb",
          borderRadius: 16,
          padding: 14,
          backgroundColor: "#ffffff",
          marginBottom: 15,
        }}
      >
        <Text
          style={{
            color: "#6b7280",
          }}
        >
          Select complete From and To addresses to see the estimated
          distance and fare.
        </Text>
      </View>
    );
  }

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: "#d1d5db",
        borderRadius: 16,
        padding: 14,
        backgroundColor: "#ffffff",
        marginBottom: 15,
      }}
    >
      <Text
        style={{
          fontSize: 15,
          fontWeight: "600",
          color: "#111827",
        }}
      >
        Trip estimate
      </Text>

      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          marginTop: 10,
          gap: 8,
        }}
      >
        <EstimateItem
          label="Estimated route"
          value={`${props.estimatedTrip.miles.toFixed(2)} mi · ${Math.ceil(props.estimatedTrip.seconds/60)} min`}
        />

        <EstimateItem
          label="Standard"
          value={`$${props.fare.base.toFixed(2)}`}
        />

        <EstimateItem
          label={
            props.paymentType === "CASH"
              ? "Cash total"
              : "Estimated total"
          }
          value={`$${props.fare.final.toFixed(2)}`}
          strong
        />
      </View>
    </View>
  );
}

function EstimateItem(props: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <View
      style={{
        minWidth: 105,
        borderRadius: 12,
        backgroundColor: "#f9fafb",
        paddingVertical: 9,
        paddingHorizontal: 11,
      }}
    >
      <Text
        style={{
          color: "#6b7280",
          fontSize: 11,
        }}
      >
        {props.label}
      </Text>

      <Text
        style={{
          marginTop: 2,
          color: "#111827",
          fontWeight: props.strong ? "700" : "600",
          fontSize: 15,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

function AddressSection(props: {
  active:boolean;
  setActive:(open:boolean)=>void;
  title: string;

  query: string;
  setQuery: (value: string, streetOnly?: boolean) => void;

  suggestions: AddressSuggestion[];
  applySuggestion: (s: AddressSuggestion) => void;

  streetNumber: string;
  setStreetNumber: (value: string) => void;

  streetName: string;
  setStreetName: (value: string) => void;

  city: string;
  setCity: (value: string) => void;

  state: string;
  setState: (value: string) => void;

  zip: string;
  setZip: (value: string) => void;
}) {
  const [highlight,setHighlight] = useState(0);
  const input=useRef<TextInput>(null);
  const options=props.suggestions;
  const [hint,setHint] = useState("");
  const selected = options.length ? Math.min(highlight,options.length-1) : -1;
  function choose(item?:AddressSuggestion) {
    if (!item) return;
    if (item.preview) {
      const street = item.streetNumber && item.streetName
        ? [item.streetNumber+" "+item.streetName,item.city,item.state,item.zip].filter(Boolean).join(", ")
        : "";
      setHighlight(0);
      const airport = /\b(SFO|San Francisco International Airport)\b/i.test(item.venue || item.label);
      const search = street || (airport ? (item.venue || "San Francisco International Airport") : "");
      props.setQuery(search,true);
      props.setActive(true);
      setHint(street
        ? "Place preview. Select the matching street address below or enter it manually."
        : airport ? "Confirm the exact terminal or meeting point. If no matching address appears, enter its street address."
        : "This place has no bookable street address. Enter the exact meeting point street address.");
      input.current?.focus();
      return;
    }
    setHint("");
    props.applySuggestion(item);
    props.setActive(false);
    input.current?.blur();
  }
  function move(direction:number) {
    if (options.length) setHighlight((selected+direction+options.length)%options.length);
  }
  return (
    <Section title={`${props.title} address`}>
      <TextInput
        ref={input}
        accessibilityLabel={props.title+" address"}
        onFocus={()=>{props.setActive(true);setHighlight(0);}}
        onPressIn={()=>props.setActive(true)}
        value={props.query}
        onChangeText={text=>{setHint("");setHighlight(0);props.setActive(true);props.setQuery(text);}}
        submitBehavior="submit"
        returnKeyType="done"
        onSubmitEditing={()=>{if(props.active && selected>=0) choose(options[selected]);}}
        onKeyPress={event=>{
          const key=event.nativeEvent.key;
          if (key==="Escape") {props.setActive(false);return;}
          if (key==="ArrowDown" || key==="ArrowUp") {
            event.preventDefault();
            props.setActive(true);
            move(key==="ArrowDown"?1:-1);
          }
        }}
        placeholder="Address, airport, business or landmark"
        autoCapitalize="words"
        style={inputStyle}
      />

      {!!hint && props.active && <Text accessibilityLiveRegion="polite" style={{color:"#92400e",marginTop:6}}>{hint}</Text>}
      {props.active && props.suggestions.length > 0 ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: "#e5e7eb",
            borderRadius: 12,
            backgroundColor: "#ffffff",
            marginTop: 4,
            overflow: "hidden",
          }}
        >
          {props.suggestions.map((suggestion,index) => (
            <Pressable
              key={suggestion.id+"-"+index}
              accessibilityRole="button"
              accessibilityState={{selected:index===selected}}
              onHoverIn={()=>{setHighlight(index);}}
              onFocus={()=>setHighlight(index)}
              onPress={() => choose(suggestion)}
              style={({ pressed }) => ({
                paddingVertical: 10,
                paddingHorizontal: 11,
                borderBottomWidth: 1,
                borderBottomColor: "#f3f4f6",
                borderLeftWidth:4,
                borderLeftColor:index===selected ? "#4f46e5" : "transparent",
                backgroundColor: pressed ? "#c7d2fe" : index===selected ? "#eef2ff" : "#ffffff",
              })}
            >
              <Text
                style={{
                  color:index===selected ? "#312e81" : "#374151",
                  fontWeight:index===selected ? "700" : "400",
                }}
              >
                {suggestion.venue ? <Text style={{fontWeight:"700"}}>{suggestion.venue}{"\n"}</Text>:null}
                {suggestion.detail || suggestion.label}
              </Text>
              {suggestion.preview && <Text style={{alignSelf:"flex-start",fontSize:11,color:"#78350f",backgroundColor:"#fef3c7",borderRadius:10,paddingHorizontal:8,paddingVertical:2,marginTop:4}}>{suggestion.streetNumber && suggestion.streetName ? "Preview · Find street address" : "Preview · Street address required"}</Text>}
            </Pressable>
          ))}
        </View>
      ) : null}

      <View
        style={{
          flexDirection: "row",
          gap: 8,
          marginTop: 8,
        }}
      >
        <TextInput
          onFocus={()=>props.setActive(false)} value={props.streetNumber}
          onChangeText={props.setStreetNumber}
          placeholder="No."
          keyboardType="number-pad"
          style={[
            inputStyle,
            {
              width: 82,
            },
          ]}
        />

        <TextInput
          onFocus={()=>props.setActive(false)} value={props.streetName}
          onChangeText={props.setStreetName}
          placeholder="Street"
          style={[
            inputStyle,
            {
              flex: 1,
            },
          ]}
        />
      </View>

      <TextInput
        onFocus={()=>props.setActive(false)} value={props.city}
        onChangeText={props.setCity}
        placeholder="City"
        style={[
          inputStyle,
          {
            marginTop: 8,
          },
        ]}
      />

      <View
        style={{
          flexDirection: "row",
          gap: 8,
          marginTop: 8,
        }}
      >
        <TextInput
          onFocus={()=>props.setActive(false)} value={props.state}
          onChangeText={(value) =>
            props.setState(value.toUpperCase().slice(0, 2))
          }
          placeholder="State"
          autoCapitalize="characters"
          maxLength={2}
          style={[
            inputStyle,
            {
              width: 82,
            },
          ]}
        />

        <TextInput
          onFocus={()=>props.setActive(false)} value={props.zip}
          onChangeText={props.setZip}
          placeholder="ZIP"
          keyboardType="number-pad"
          maxLength={5}
          style={[
            inputStyle,
            {
              flex: 1,
            },
          ]}
        />
      </View>
    </Section>
  );
}