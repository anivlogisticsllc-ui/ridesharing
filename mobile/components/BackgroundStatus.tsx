import {getAuthToken} from "../services/auth";
import {useEffect,useRef,useState} from "react";
import {AppState,Linking,Platform,Pressable,View} from "react-native";
import {Text} from "./DisplaySize";
import {enableBackground,stopBackground} from "../services/vehicleBackground";
import {vehiclePublisherId} from "../services/liveLocation";

export function BackgroundStatus({rideId}:{rideId:string}) {
  const [message,setMessage]=useState("Checking background GPS…");
  const start=useRef<()=>void>(()=>{});
  useEffect(()=>{
    if (Platform.OS!=="ios") return;
    let mounted=true, requesting=false;
    const check=async(ask=false)=>{
      if (requesting || !mounted) return;
      requesting=true;
      try { await enableBackground(rideId,vehiclePublisherId,ask,()=>mounted,setMessage,getAuthToken); }
      finally { requesting=false; }
    };
    start.current=()=>void check(true);
    void check();
    const sub=AppState.addEventListener("change",state=>{ if (state==="active") void check(); });
    return ()=>{ mounted=false; sub.remove(); stopBackground(rideId); };
  },[rideId]);
  if (Platform.OS!=="ios" || message==="Background GPS enabled") return null;
  const settings=message.includes("settings");
  return <View style={{backgroundColor:"#fffbeb",padding:10}}>
    <Text style={{color:"#854d0e",fontSize:13}}>{message} Share vehicle location during this trip when locked or using other apps.</Text>
    <Pressable accessibilityRole="button" style={{minHeight:44,justifyContent:"center"}}
      onPress={()=>settings ? void Linking.openSettings().catch(()=>{}) : start.current()}>
      <Text style={{color:"#3730a3",fontWeight:"700"}}>{settings?"Location settings":"Enable background GPS"}</Text>
    </Pressable>
  </View>;
}
