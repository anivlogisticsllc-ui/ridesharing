import RecordFilters,{useFilters} from "./RecordFilters";
import {filterRows,pages,sums,type Fields} from "./recordFilter";
import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text } from "./DisplaySize";
import { useFocusEffect, useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { getAuthToken } from "../services/auth";
import { apiRequest } from "../services/api";

type Row=Fields & {key?:string;title:string;lines:string[];currency?:string;net?:number|null;tip?:number|null;refund?:number|null};
type Summary={title:string;rows:Row[];more?:boolean};
const driverAbout:Summary={title:"About HDRIVEN",rows:[
  {title:"Driving with HDRIVEN",lines:["Find available rides, navigate to pickup and review completed trips and earnings."]},
  {title:"Cash payments",lines:["If a rider did not pay, open the completed trip and report the missing cash within 10 minutes of the ride ending."]}
]};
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
  const list=["billing","payments","membership"].includes(view);
  const model=useFilters((driver?"driver.":"rider.")+(list?view:"account"));
  const [result,setResult]=useState<{view:string;data:Summary}|null>(null);
  const [error,setError]=useState("");
  const [version,setVersion]=useState(0);
  useFocusEffect(useCallback(()=>{
    let current=true;
    setResult(null);
    setError("");
    async function load(){
      if(view==="about")return driver ? driverAbout : about;
      const token=await getAuthToken();
      if(!token)throw new Error("Please sign in again.");
      const url="/api/mobile/account-summary?view="+encodeURIComponent(view);
      if(!list)return apiRequest<Summary>(url,{token});
      let title="";
      const rows=await pages<Summary,Row>(async page=>{
        const part=await apiRequest<Summary>(url+"&filterPage="+page,{token});
        title=part.title;
        return part;
      },part=>part.rows,r=>r.key,()=>current);
      return {title,rows:rows.sort((a,b)=>(b.at??Infinity)-(a.at??Infinity))};
    }
    void load().then(data=>{if(current)setResult({view,data});})
      .catch(e=>{if(current)setError(e instanceof Error?e.message:"Could not load account.");});
    return ()=>{current=false;};
  },[view,version,driver,list]));
  const data=result?.view===view?result.data:null;
  const entries=data?.rows.filter(r=>r.at!=null)??[];
  const matching=filterRows(entries,model.value,r=>({...r,search:r.title+" "+r.lines.join(" ")}),model.today);
  const rows=list?[...(data?.rows.filter(r=>r.at==null)??[]),...matching]:data?.rows??[];
  const totals=sums<Row>(matching,r=>r.currency??"USD",{
    [driver?"Ride gross":"Recorded ride amount"]:r=>r.kind==="Ride"?r.value:null,
    "Ride net":r=>r.kind==="Ride"?r.net:null,
    "Tips":r=>r.tip||null,
    "Cancellation fees":r=>r.kind==="Cancellation"?r.value:null,
    "Cancellation net":r=>r.kind==="Cancellation"?r.net:null,
    "Refunds":r=>r.refund||null,
    "Charges":r=>r.kind==="Charge"?r.value:null
  });
  return <ScrollView key={view} keyboardShouldPersistTaps="handled" style={{flex:1,backgroundColor:"#f8fafc"}} contentContainerStyle={{padding:16,gap:14,paddingBottom:60}}>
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
      {list&&<RecordFilters key={model.scope} model={model} count={matching.length} total={entries.length}
        methods={view!=="membership"} statuses={entries.map(r=>r.state)}
        kinds={view==="membership"?["Plan","Charge"]:["Ride","Cancellation"]}
        summary={totals} note={view==="membership"?"Plan start or charge date.":"Amount uses gross or recorded value before refunds."}/>}
      {list&&!!totals&&<Text style={{color:"#475569",fontSize:12}}>Totals include all matching statuses. Refunds appear separately.</Text>}
      {!(list?matching:rows).length && <Text>No matching records.</Text>}
      {rows.map((row,index)=><View key={index} style={{backgroundColor:"white",padding:16,gap:6,
        borderColor:"#dbe3ee",borderRadius:14,borderWidth:1}}>
        <Text style={{fontWeight:"700",fontSize:16,color:"#162443"}}>{row.title}</Text>
        {driver&&!!row.method&&<Text style={{color:"#4338ca",fontWeight:"600"}}>{row.method}</Text>}
        {row.lines.map((line,i)=><Text key={i} style={{color:"#334155",lineHeight:21}}>{line}</Text>)}
      </View>)}
    </>}
  </ScrollView>;
}
