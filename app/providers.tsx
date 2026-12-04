"use client";

import { SessionProvider } from "next-auth/react";
import React from "react";
import RiderActiveTripRedirect from "@/components/rider/RiderActiveTripRedirect";
import DriverActiveTripRedirect from "@/components/driver/DriverActiveTripRedirect";

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <RiderActiveTripRedirect />
      <DriverActiveTripRedirect />
      {children}
    </SessionProvider>
  );
}
