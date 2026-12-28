import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text } from "./DisplaySize";
import { useFocusEffect, useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { getAuthToken } from "../services/auth";
import { apiRequest } from "../services/api";

type Summary={title:string;rows:{title:string;lines:string[]}[]};
const about:Summary={title:"About HDRIVEN",rows:[
  {title:"HDRIVEN",lines:["Request rides, follow the vehicle on the map and review your trip receipts."]},
  {title:"Cash payments",lines:["Drivers can report missing cash within 10 minutes after a ride ends.",
    "If your backup card was charged, open the trip to review the report and any dispute."]}
]};
export default function AccountScreen(){
  const router=useRouter();
  const driver=usePathname().startsWith("/driver/");
  const params=useLocalSearchParams<{view?:string}>();
  const view=typeof params.view==="string"?params.view:"account";
  const [result,setResult]=useState<{view:string;data:Summary}|null>(null);
  const [error,setError]=useState("");
  const [version,setVersion]=useState(0);
  useFocusEffect(useCallback(()=>{
    let current=true;
    setResult(null);
    setError("");
    async function load(){
      if(view==="about")return about;
      const token=await getAuthToken();
      if(!token)throw new Error("Please sign in again.");
      return apiRequest<Summary>("/api/mobile/account-summary?view="+encodeURIComponent(view),{token});
    }
    void load().then(data=>{if(current)setResult({view,data});})
      .catch(e=>{if(current)setError(e instanceof Error?e.message:"Could not load account.");});
    return ()=>{current=false;};
  },[view,version]));
  const data=result?.view===view?result.data:null;
  return <ScrollView key={view} style={{flex:1,backgroundColor:"#f8fafc"}} contentContainerStyle={{padding:16,gap:14,paddingBottom:60}}>
    <View style={{flexDirection:"row",justifyContent:"space-between"}}>
      <Pressable accessibilityRole="button" style={{paddingVertical:12}}
        onPress={()=>router.canGoBack()?router.back():router.replace(driver?"/driver":"/rider")}>
        <Text style={{color:"#4338ca"}}>← Back</Text>
      </Pressable>
      {view!=="about" && <Pressable accessibilityRole="button" style={{paddingVertical:12}} onPress={()=>setVersion(v=>v+1)}>
        <Text style={{color:"#4338ca"}}>Refresh</Text>
      </Pressable>}
    </View>
    {!!error && <Text accessibilityRole="alert" style={{color:"#be123c"}}>{error}</Text>}
    {!error && !data && <Text>Loading…</Text>}
    {data && <>
      <Text style={{fontSize:25,fontWeight:"700",color:"#162443"}}>{data.title}</Text>
      {["billing","membership","payments"].includes(view) && <Text>Recent records · Dates in Pacific time</Text>}
      {!data.rows.length && <Text>No records found.</Text>}
      {data.rows.map((row,index)=><View key={index} style={{backgroundColor:"white",padding:16,gap:6,
        borderColor:"#dbe3ee",borderRadius:14,borderWidth:1}}>
        <Text style={{fontWeight:"700",fontSize:16,color:"#162443"}}>{row.title}</Text>
        {row.lines.map((line,i)=><Text key={i} style={{color:"#334155",lineHeight:21}}>{line}</Text>)}
      </View>)}
    </>}
  </ScrollView>;
}
