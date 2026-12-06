// app/api/debug/env/route.ts

import { NextResponse } from "next/server";

export async function GET() {
  // Restrict this endpoint to local development.
  if (process.env.NODE_ENV !== "development") {
    return NextResponse.json(
      { error: "Not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL),
    hasDirectDatabaseUrl: Boolean(process.env.DIRECT_DATABASE_URL),
    nodeEnv: process.env.NODE_ENV,
  });
}