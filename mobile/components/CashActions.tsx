import RecordFilters,{useFilters} from "./RecordFilters";
import {filterRows,pages,sums} from "./recordFilter";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "./DisplaySize";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { apiRequest } from "../services/api";
import { getAuthToken } from "../services/auth";

type Trip = {originCity:string;destinationCity:string};
type Charge = {deadline:number;cashNotPaidNote:string|null;id:string;ride:Trip;cashNotPaidReason:string|null;finalAmountCents:number|null;currency:string|null;fallbackCardChargedAt:string};
type Case = {id:string;bookingId:string;status:string;reason:string;riderStatement?:string;createdAt:string;ride:Trip;
  booking:{currency:string|null;finalAmountCents:number|null};resolvedAt:string|null;
  adminDecision:string|null;refundIssued:boolean;refundAmountCents:number|null};
type Payout = {id:string;amountCents:number;currency:string;createdAt:string;executedAt:string|null;status:string;payoutWeekKey:string|null};
type Records = {ok:true;more?:boolean;charges?:Charge[];disputes?:Case[];payouts?:Payout[]};
const frame={padding:14,backgroundColor:"white",borderColor:"#dbe3ee",borderWidth:1,borderRadius:14,marginBottom:12,gap:8};
const label={fontSize:16,fontWeight:"700" as const,color:"#162443"};
const money=(cents:number|null,currency:string)=>cents===null?"Amount unavailable":currency+" "+(cents/100).toFixed(2);
const date=(value:string)=>new Date(value).toLocaleString("en-US",{timeZone:"America/Los_Angeles"})+" PT";
function message(e:unknown){return e instanceof Error?e.message:"Unable to complete this action.";}
async function request<T>(url:string,body?:object){
  const token=await getAuthToken();
  if(!token) throw new Error("Please sign in again.");
  return apiRequest<T>(url,{token,method:body?"POST":"GET",body});
}
function Action({title,run,disabled=false,quiet=false}:{title:string;run:()=>void;disabled?:boolean;quiet?:boolean}){
  return <Pressable accessibilityRole="button" onPress={run} disabled={disabled}
    style={({pressed})=>({backgroundColor:quiet?"#eef2ff":"#4338ca",opacity:disabled||pressed?0.55:1,
      alignSelf:"flex-start",minHeight:44,justifyContent:"center",paddingHorizontal:14,borderRadius:12})}>
    <Text style={{fontWeight:"700",color:quiet?"#3730a3":"white"}}>{title}</Text>
  </Pressable>;
}

const driverReasons=[["RIDER_NO_CASH","Rider had no cash"],["RIDER_REFUSED_CASH","Rider refused to pay"],["OTHER","Other"]];
const riderReasons=[["CASH_ALREADY_PAID","I already paid cash"],["UNAUTHORIZED_FALLBACK_CHARGE","I did not authorize this charge"],["OTHER","Other"]];
function Statement({role,id,done,expired=false}:{role:"driver"|"rider";id:string;done:()=>void;expired?:boolean}){
  const driver=role==="driver";
  const [open,setOpen]=useState(false);
  const [reason,setReason]=useState("");
  const [text,setText]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [sent,setSent]=useState(false);
  const pending=useRef(false);
  const remaining=Math.max(0,10-text.trim().length);
  const ready=!!reason && (driver || remaining===0) && !expired;
  async function send(){
    if(!ready || pending.current || sent) return;
    pending.current=true;
    setBusy(true);
    setError("");
    try {
      const response=driver
        ? await request<{ok:boolean}>("/api/driver/report-unpaid",{rideId:id,reason,note:text.trim()})
        : await request<{ok:boolean}>("/api/rider/disputes/create",{bookingId:id,reason,riderStatement:text.trim()});
      if(!response.ok)throw new Error("Check the trip status before trying again.");
      setSent(true);
      done();
    } catch(e){setError(message(e));}
    finally{setBusy(false);pending.current=false;}
  }
  if(sent)return <Text accessibilityLiveRegion="polite">{driver?"Report submitted.":"Dispute submitted."}</Text>;
  if(expired)return <Text>Report window expired.</Text>;
  if(!open)return <Action title={driver?"Report unpaid cash":"Dispute this charge"} run={()=>setOpen(true)}/>;
  return <View style={{gap:8}}>
    <Text style={label}>{driver?"Why was cash not received?":"Why are you disputing the charge?"}</Text>
    {(driver?driverReasons:riderReasons).map(([key,title])=>
      <Action key={key} title={(reason===key?"✓ ":"")+title} quiet={reason!==key} disabled={busy} run={()=>setReason(key)}/>)}
    <TextInput multiline editable={!busy} maxLength={driver?500:3000}
      placeholder={driver?"Additional details (optional)":"Explain what happened (at least 10 characters)"}
      style={{minHeight:80,borderWidth:1,borderColor:"#cbd5e1",borderRadius:10,padding:10}}
      value={text} onChangeText={setText}/>
    {!driver && <View accessibilityLiveRegion="polite" style={{gap:4}}>
      <Text style={{color:remaining?"#854d0e":"#166534"}}>
        {remaining ? "Minimum 10 characters · "+remaining+" more "+(remaining===1?"character":"characters")+" needed"
          : "Statement length met · "+text.trim().length+" / 3000"}
      </Text>
      {!reason && <Text style={{color:"#854d0e"}}>Select a reason above to submit.</Text>}
    </View>}
    {driver && <Text style={{color:"#92400e"}}>Only confirm if you did not receive cash. This can remove the discount and charge the rider’s saved card.</Text>}
    {!!error && <Text accessibilityRole="alert" style={{color:"#be123c"}}>{error}</Text>}
    <Action disabled={!ready||busy} title={busy?"Submitting…":driver?"Confirm unpaid cash report":"Submit dispute"} run={()=>void send()}/>
    <Action quiet disabled={busy} title="Cancel" run={()=>{setOpen(false);setError("");}}/>
  </View>;
}

export function ReportCash({rideId,completed,done}:{rideId:string;completed?:string|null;done:()=>void}){
  const [now,setNow]=useState(Date.now);
  const start=Date.parse(completed||"");
  const seconds=Math.ceil((start+600000-now)/1000);
  const active=Number.isFinite(start)&&start<=now&&seconds>0;
  useEffect(()=>{
    if(!active)return;
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[active]);
  return <View style={{gap:8,marginVertical:10}}>
    {active && <Text>Report window · {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")} left</Text>}
    <Statement role="driver" id={rideId} done={done} expired={!active}/>
  </View>;
}

export function RideRecords({role}:{role:"driver"|"rider"}){
  const router=useRouter();
  const params=useLocalSearchParams<{bookingId?:string;view?:string}>();
  const payouts=role==="driver" && params.view==="payouts";
  const bookingId=typeof params.bookingId==="string"?params.bookingId:"";
  const url="/api/mobile/ride-account?view="+(payouts?"payouts":"disputes")+
    (!payouts && bookingId?"&bookingId="+encodeURIComponent(bookingId):"");
  const [result,setResult]=useState<{url:string;data:Records}|null>(null);
  const [error,setError]=useState("");
  const [refresh,setRefresh]=useState(0);
  const reload=()=>setRefresh(v=>v+1);
  const data=result?.url===url?result.data:null;
  const model=useFilters(role+(payouts?".payouts":".disputes"));
  const [now,setNow]=useState(Date.now);
  useFocusEffect(useCallback(()=>{
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),5000);
    return ()=>clearInterval(timer);
  },[]));
  useFocusEffect(useCallback(()=>{
    let active=true;
    setResult(null);
    setError("");
    let loading=false;
    async function load(){
      if(loading)return;
      loading=true;
      try{
        const data:Records=payouts?{ok:true,payouts:await pages<Records,Payout>(
          page=>request<Records>(url+"&filterPage="+page),part=>part.payouts??[],row=>row.id,()=>active
        )}:await request<Records>(url);
        if(active){setResult({url,data});setError("");}
      }catch(e){if(active)setError(message(e));}
      finally{loading=false;}
    }
    void load();
    const timer=setInterval(load,payouts?120000:30000);
    return ()=>{active=false;clearInterval(timer);};
  },[url,refresh]));
  const allCases=data?.disputes||[];
  const pay=data?.payouts??[];
  const shown=filterRows(pay,model.value,p=>({state:p.status,value:p.amountCents,
    at:Date.parse(p.executedAt||p.createdAt),search:p.payoutWeekKey||p.status}),model.today);
  const eligible=(data?.charges||[]).filter(c=>!allCases.some(d=>d.bookingId===c.id));
  const cases=bookingId?allCases:filterRows(allCases,model.value,d=>({
    state:d.status==="OPEN"?"Open":d.status==="UNDER_REVIEW"?"Under review":d.status==="CLOSED"?"Closed":"Resolved",
    value:d.booking.finalAmountCents,at:Date.parse(d.createdAt),search:d.ride.originCity+" "+d.ride.destinationCity}),model.today);
  const charges=bookingId?eligible:filterRows(eligible,model.value,c=>({
    state:c.deadline>now?"Ready to dispute":"Expired",value:c.finalAmountCents,
    at:Date.parse(c.fallbackCardChargedAt),search:c.ride.originCity+" "+c.ride.destinationCity}),model.today);
  const payoutTotals=Array.from(new Set(shown.map(p=>p.status))).map(status=>
    sums(shown.filter(p=>p.status===status),p=>p.currency,{[status]:p=>p.amountCents})).join(" · ");
  return <ScrollView keyboardShouldPersistTaps="handled" style={{flex:1,backgroundColor:"#f8fafc"}}
    contentContainerStyle={{padding:16,paddingBottom:60,gap:10}}>
    <View style={{flexDirection:"row",justifyContent:"space-between"}}>
      <Action quiet title="Back" run={()=>router.canGoBack()?router.back():router.replace(role==="driver"?"/driver":"/rider")}/>
      <Action quiet title="Refresh" run={reload}/>
    </View>
    <Text style={{...label,fontSize:24}}>{payouts?"Driver payouts":bookingId?"Charge review":"Disputes"}</Text>
    {!!error && <Text accessibilityRole="alert" style={{color:"#be123c"}}>{error}</Text>}
    {!data && !error && <Text>Loading…</Text>}
    {data && payouts && <>
      <RecordFilters key={model.scope} model={model} count={shown.length} total={pay.length}
        summary={payoutTotals} statuses={pay.map(p=>p.status)} placeholder="Search payout week"
        note="Executed date, or created date if pending."/>
      {!shown.length && <Text>No matching payouts.</Text>}
      {shown.map(p=><View key={p.id} style={frame}>
        <Text style={label}>{money(p.amountCents,p.currency)} · {p.status}</Text>
        {!!p.payoutWeekKey && <Text>Week {p.payoutWeekKey}</Text>}
        <Text>{p.executedAt?"Executed":"Created"} {date(p.executedAt||p.createdAt)}</Text>
      </View>)}
    </>}
    {data && !payouts && <>
      {!bookingId&&<RecordFilters key={model.scope} model={model} count={cases.length+charges.length}
        total={allCases.length+eligible.length} placeholder="Search pickup or destination"
        statuses={[...(role==="rider"?["Ready to dispute","Expired"]:[]),"Open","Under review","Resolved","Closed"]}
        note="Filed date or backup card charge date. Ready charges appear first."/>}
      {!bookingId&&eligible.some(c=>c.deadline>now&&!charges.includes(c))&&
        <Pressable accessibilityRole="button" onPress={()=>model.update(model.defaults)} style={{padding:12,backgroundColor:"#fef3c7"}}>
          <Text>Filters hide a charge with an open dispute window. Show all</Text>
        </Pressable>}
      {!cases.length && !charges.length && <Text>No matching charges or cases.</Text>}
      {charges.filter(c=>c.deadline>now).map(c=><View key={c.id} style={{...frame,backgroundColor:"#fffbeb",borderColor:"#facc15"}}>
        <Text style={{color:"#854d0e",fontWeight:"700"}}>Ready to dispute · File by {date(new Date(c.deadline).toISOString())}</Text>
        <Text style={label}>{c.ride.originCity} → {c.ride.destinationCity}</Text>
        <Text>Backup card · {money(c.finalAmountCents,c.currency||"USD")} · {date(c.fallbackCardChargedAt)}</Text>
        <Text>Driver report · {(c.cashNotPaidReason||"Cash not received").replace(/_/g," ")}</Text>
        {!!c.cashNotPaidNote && <Text>Driver note · {c.cashNotPaidNote}</Text>}
        <Statement role="rider" id={c.id} done={reload}/>
      </View>)}
      {cases.map(d=><View key={d.id} style={[frame,
        (d.status==="OPEN" || d.status==="UNDER_REVIEW") && {backgroundColor:"#fffbeb",borderColor:"#facc15"}]}>
        <Text style={label}>{d.ride.originCity} → {d.ride.destinationCity}</Text>
        <Text style={{fontWeight:"700",color:d.resolvedAt?"#166534":"#3730a3"}}>{d.status==="RESOLVED_RIDER"?"Resolved in rider’s favor":
          d.status==="RESOLVED_DRIVER"?"Resolved in driver’s favor":d.status.replace(/_/g," ")}</Text>
        <Text>Filed · {date(d.createdAt)}</Text>
        {!!d.resolvedAt && <Text>Resolved · {date(d.resolvedAt)}</Text>}
        <Text>Charge · {money(d.booking.finalAmountCents,d.booking.currency||"USD")}</Text>
        <Text>{d.reason.replace(/_/g," ")}</Text>
        {d.status==="CLOSED" && !!d.adminDecision && <Text>Decision · {d.adminDecision.replace(/_/g," ")}</Text>}
        {d.refundIssued && <Text>Refund issued · {money(d.refundAmountCents,d.booking.currency||"USD")}</Text>}
        {!!d.riderStatement && <Text>{d.riderStatement}</Text>}
      </View>)}
      {charges.filter(c=>c.deadline<=now).map(c=><View key={c.id} style={frame}>
        <Text style={{color:"#475569",fontWeight:"700"}}>Filing expired · No dispute filed</Text>
        <Text style={label}>{c.ride.originCity} → {c.ride.destinationCity}</Text>
        <Text>{money(c.finalAmountCents,c.currency||"USD")} · {date(c.fallbackCardChargedAt)}</Text>
      </View>)}
    </>}
  </ScrollView>;
}
