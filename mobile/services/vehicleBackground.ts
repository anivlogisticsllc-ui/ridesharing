import * as Location from "expo-location";
import * as Tasks from "expo-task-manager";
import { AppState, Platform } from "react-native";
import { apiRequest } from "./api";


const TASK = "hdriven-vehicle-16i";
type Run = {
  rideId: string; publisher: string; token: string;
  last: number; request?: AbortController;
  notice: (message: string) => void;
};
// No auth token copied to disk. A terminated process cannot restart a ride.
let run: Run | undefined;
let epoch = 0;
let queue = Promise.resolve();
const serialize = (work: () => Promise<void>) => {
  const next = queue.then(work);
  queue = next.catch(() => {});
  return next;
};
async function unregister() {
  if (await Location.hasStartedLocationUpdatesAsync(TASK)) {
    await Location.stopLocationUpdatesAsync(TASK);
  }
}
export function stopBackground(rideId?: string) {
  if (Platform.OS !== "ios" || (rideId && run && run.rideId !== rideId)) return;
  epoch++;
  run?.request?.abort();
  run = undefined;
  void serialize(unregister).catch(() => console.warn("Could not unregister vehicle GPS"));
}

if (Platform.OS === "ios" && !Tasks.isTaskDefined(TASK)) {
  Tasks.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({data,error}) => {
    const session = run;
    if (!session) {
      await serialize(async () => { if (!run) await unregister(); }).catch(()=>{});
      return;
    }
    if (error) { session.notice("Background GPS interrupted. Check location settings."); return; }
    if (AppState.currentState !== "background" || session.request) return;
    const point = data?.locations?.slice().sort((a,b)=>b.timestamp-a.timestamp)[0];
    if (!point || !Number.isFinite(point.timestamp) || point.timestamp < session.last + 4000 ||
        Math.abs(Date.now()-point.timestamp)>15000) return;
    const {latitude,longitude,accuracy,speed,heading} = point.coords;
    if (accuracy == null || !(accuracy >= 0 && accuracy <= 100)) return;
    const controller = new AbortController();
    session.request = controller;
    const timeout = setTimeout(()=>controller.abort(),12000);
    try {
      const result = await apiRequest<{ok:boolean; ignored?:boolean}>("/api/mobile/location/update",{
        method:"POST", token:session.token, signal:controller.signal,
        body:{rideId:session.rideId,source:"VEHICLE",nativeGps:true,
          publisher:session.publisher,fixAt:point.timestamp,latitude,longitude,
          accuracyMeters:accuracy, speedMetersSec:speed != null && speed>=0 ? speed : null,
          headingDegrees:heading != null && heading>=0 ? heading : null}
      });
      if (run===session && result.ok && !result.ignored) session.last=point.timestamp;
    } catch (e) {
      if (run!==session) return;
      const status = (e as {status?:number})?.status;
      if (status && [401,403,404,409].includes(status)) {
        session.notice("Background sharing stopped. Check your trip.");
        stopBackground(session.rideId);
      }
    } finally { clearTimeout(timeout); session.request=undefined; }
  });
}

export async function enableBackground(rideId:string,publisher:string,ask:boolean,
  live:()=>boolean,notice:(message:string)=>void,getToken:()=>Promise<string | null>) {
  if (Platform.OS!=="ios" || !live()) return;
  const version=++epoch;
  const valid=()=>live() && version===epoch;
  try {
    if (!await Tasks.isAvailableAsync()) throw Error();
    const fg=await Location.getForegroundPermissionsAsync();
    if (!valid()) return;
    if (!fg.granted) { stopBackground(rideId); notice("Allow location in iPhone settings first."); return; }
    let permission=await Location.getBackgroundPermissionsAsync();
    if (!valid()) return;
    if (!permission.granted && ask && permission.canAskAgain) {
      permission=await Location.requestBackgroundPermissionsAsync();
    }
    if (!valid()) return;
    if (!permission.granted) {
      if (run?.rideId===rideId) stopBackground(rideId);
      notice(ask ? "Choose Always in iPhone location settings for locked-screen GPS." : "GPS only while HDRIVEN is open.");
      return;
    }
    const token=await getToken();
    if (!valid()) return;
    if (!token) { stopBackground(rideId); notice("Sign in again to enable background GPS."); return; }
    await serialize(async()=>{
      if (!valid()) return;
      if (run?.rideId===rideId && run.token===token && await Location.hasStartedLocationUpdatesAsync(TASK)) {
        if (valid()) notice("Background GPS enabled");
        return;
      }
      await unregister();
      if (!valid()) return;
      run={rideId,publisher,token,last:Date.now()-4000,notice};
      await Location.startLocationUpdatesAsync(TASK,{
        accuracy:Location.Accuracy.High, distanceInterval:0,
        activityType:Location.ActivityType.AutomotiveNavigation,
        pausesUpdatesAutomatically:false, showsBackgroundLocationIndicator:true,
        deferredUpdatesInterval:0, deferredUpdatesDistance:0,
      });
      if (valid()) notice("Background GPS enabled");
    });
  } catch {
    if (valid()) { stopBackground(rideId); notice("Background GPS unavailable. Keep HDRIVEN open."); }
  }
}
