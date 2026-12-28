// EAS pre-install runs before project dependencies are installed.
const fs = require("node:fs");
const path = require("node:path");
const env = process.env;
const token = (env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN || "").trim();
async function check() {
  if (!/^pk\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw Error("Set a public pk. token in EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN for this EAS environment.");
  }
  // Probe preview builds and explicit checks with fixed public coordinates.
  if (env.EAS_BUILD_PROFILE === "preview" || process.argv.includes("--probe")) {
    const url = new URL("https://api.mapbox.com/directions/v5/mapbox/driving-traffic/-122.418,37.776;-122.404,37.789");
    url.search = new URLSearchParams({steps:"true",voice_instructions:"true",voice_units:"imperial",language:"en",geometries:"geojson",overview:"full",annotations:"maxspeed",alternatives:"true",access_token:token}).toString();
    const res = await fetch(url, {signal:AbortSignal.timeout(12000),redirect:"error"})
      .catch(()=>{throw Error("Could not connect to Mapbox. Check network access.");});
    if (!res.ok) throw Error("Mapbox Directions HTTP "+res.status+". Check token access, URL restrictions or quota.");
    const data = await res.json().catch(()=>null);
    if (!data?.routes?.[0]?.legs?.[0]?.steps?.length) throw Error("No driving steps returned.");
    console.log("PASS Mapbox returned driving steps.");
  }
  console.log("PASS Mapbox public token format.");
}
async function main() {
  const profile = env.EAS_BUILD_PROFILE;
  if (!profile || profile==="preview" || profile==="production" || process.argv.includes("--probe")) await check();
  if (env.EAS_BUILD_ID && /^[a-f0-9-]{8,}$/i.test(env.EAS_BUILD_ID) && !process.argv.includes("--probe")) {
    const id = env.EAS_BUILD_ID.slice(0,8);
    fs.writeFileSync(path.join(__dirname,"../components/buildLabel.ts"),'export const buildLabel: string = "' + id + '";\n');
    console.log("HDRIVEN build "+id);
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
