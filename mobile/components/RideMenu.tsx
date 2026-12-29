import { foregroundPoll } from "../services/foregroundPoll";
import { buildLabel } from "./buildLabel";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Text, useDisplaySize, DisplayPicker } from "./DisplaySize";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { usePathname, useRouter } from "expo-router";
import { apiRequest } from "../services/api";
import { clearAuth, getAuthToken, readMenuUser, type MobileUser } from "../services/auth";
import { stopRiderLiveLocation, stopVehicleLiveLocation } from "../services/liveLocation";

type Role = "driver" | "rider";
type Tab = {label:string; selected:boolean; select:()=>void};
type Notice = {
  id:string; title:string; message:string; createdAt:string; type:string;
  rideId:string|null; bookingId:string|null;
};
type Inbox = {ok:true;notifications:Notice[];unreadCount:number};

function useInbox(path:string, open:boolean) {
  const [data,setData]=useState<Inbox|null>(null);
  const [failure,setFailure]=useState(false);
  const [saving,setSaving]=useState(false);
  const version=useRef(0);
  const writing=useRef(false);
  const refresh=useCallback(async (body?:{id:string}|{all:true})=>{
    if (writing.current) return false;
    const current=++version.current;
    if(body){writing.current=true;setSaving(true);}
    try {
      const token=await getAuthToken();
      if(!token){if(current===version.current)setData(null);throw new Error();}
      const result=await apiRequest<Inbox>("/api/mobile/notifications",{
        method:body?"POST":"GET",token,body,
      });
      if(current!==version.current) return false;
      if(!result?.ok || !Array.isArray(result.notifications) ||
         !Number.isSafeInteger(result.unreadCount)) throw new Error();
      setData(result);
      setFailure(false);
      return true;
    } catch {
      if(current===version.current) setFailure(true);
      return false;
    } finally {
      if(body){writing.current=false;setSaving(false);}
    }
  },[]);
  useEffect(()=>{
    const stop = foregroundPoll(() => refresh(), 30000);
    return ()=>{stop();version.current++;};
  },[path,refresh]);
  useEffect(()=>{if(open) void refresh();},[open,refresh]);
  return {data,failure,saving,refresh};
}

function accountLinks(role:Role): [string,string][] {
  const links:[string,string][] = [
    ["Account overview","/account"], ["Account billing","/account/billing"],
    ["Profile","/"+role+"/profile"], ["Membership billing","/billing/membership"],
  ];
  if (role==="driver") links.push(
    ["Driver dashboard","/driver/dashboard"], ["Driver portal","/driver/portal"],
    ["Driver payments","/driver/payments"], ["Driver payouts","/driver/payouts"],
    ["Driver disputes","/driver/disputes"]
  );
  else links.push(["Rider portal","/rider/portal"], ["Rider payments","/rider/payments"],
    ["Rider disputes","/rider/disputes"]);
  links.push(["About HDRIVEN","/about"]);
  return links;
}

export function RideMenu({items,role}: {items:Tab[];role:Role}) {
  const router = useRouter();
  const path = usePathname();
  const [user,setUser] = useState<MobileUser|null>(null);
  const [panel,setPanel] = useState<"account"|"alerts"|null>(null);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  useEffect(()=>{
    let current=true;
    setPanel(null);
    setUser(null);
    void readMenuUser().then(u=>{
      if (current && u?.role.toLowerCase()===role) setUser(u);
    }).catch(()=>{ if(current) setUser(null); });
    return ()=>{ current=false; };
  },[path,role]);

  const insets=useSafeAreaInsets();
  const {width,fontScale:system}=useWindowDimensions();
  const mode=useDisplaySize();
  const fontScale=mode==="System"?system:mode==="Large"?1.22:1;
  const showName=width>=480 && fontScale<=1.2;
  const narrow=width<365;
  const title=role==="driver"?"Driver":"Rider";
  const name=user?.name || user?.email || title;
  const initials=(name.split("@")[0] || title).split(/\s+/).slice(0,2).map(n=>n[0]).join("").toUpperCase();
  const {data,failure,saving,refresh}=useInbox(path,panel==="alerts");
  const unread=data?.unreadCount ?? 0;
  const notices=data?.notifications ?? [];
  type Reminder={bookingId:string;title:string;route:string;deadline:number|null};
  const [pinned,setPinned]=useState<Reminder[]>([]);
  const [pinError,setPinError]=useState(false);
  useEffect(()=>{
    if(panel!=="alerts")return;
    let live=true;
    setPinned([]);
    async function load(){
      try{
        const token=await getAuthToken();
        if(!token)throw new Error();
        const result=await apiRequest<{reminders:Reminder[]}>("/api/dispute-reminders",{token});
        if(live){setPinned(result.reminders);setPinError(false);}
      }catch{if(live)setPinError(true);}
    }
    const stop = foregroundPoll(load, 30000);
    return ()=>{live=false;stop();};
  },[panel,role]);
  const caseNotice=(n:Notice)=>n.type==="CASH_UNPAID_FALLBACK_CHARGED"||n.type.includes("DISPUTE");
  function close() { setPanel(null);setError(""); }
  function visit(target:string,bookingId?:string|null) {
    close();
    if(target==="/rider/portal")return router.navigate("/rider/bookings");
    if(target==="/driver/dashboard" || target==="/driver/portal"){
      router.navigate({pathname:"/driver",params:{
        section:target==="/driver/dashboard"?"Available":"Active",visit:String(Date.now())
      }});
      return;
    }
    if(target.endsWith("/disputes") || target==="/driver/payouts"){
      const params={bookingId:bookingId||"",view:target==="/driver/payouts"?"payouts":"disputes"};
      if(role==="driver")router.push({pathname:"/driver/records",params});
      else router.push({pathname:"/rider/records",params});
      return;
    }
    const params={view:target.split("/").pop()||"account"};
    if(role==="driver")router.push({pathname:"/driver/account",params});
    else router.push({pathname:"/rider/account",params});
  }
  async function signOut() {
    if (busy) return;
    setBusy(true);
    try {
      await clearAuth();
      stopVehicleLiveLocation();
      stopRiderLiveLocation();
      setUser(null);
      close();
      router.replace("/");
    } catch { setError("Could not sign out. Please try again."); }
    finally { setBusy(false); }
  }
  return <SafeAreaView edges={["top"]} style={s.bar}>
    <View style={s.head}>
      <Pressable accessibilityRole="button" accessibilityLabel={title+" home"}
        style={s.brand} onPress={items[0].select}>
        <View style={s.logo}><Text allowFontScaling={false} style={s.monogram}>H</Text></View>
        <View style={{flexShrink:1}}>
          <Text maxFontSizeMultiplier={1.15} numberOfLines={1} style={s.word}>HDRIVEN</Text>
          <Text maxFontSizeMultiplier={1.3} style={s.small}>{title} · 16J3A</Text>
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"Account menu for "+name+(unread>0?", "+unread+" unread notifications":"")}
        accessibilityState={{expanded:panel==="account"}} onPress={()=>setPanel("account")} style={s.account}>
        <View style={s.avatar}>
          <Text allowFontScaling={false} numberOfLines={1} style={s.initials}>{initials}</Text>
          {unread>0 && <Text maxFontSizeMultiplier={1.1} style={[s.badge,s.avatarBadge]}>{unread>99?"99+":unread}</Text>}
        </View>
        {showName && <Text style={s.name} numberOfLines={1}>{name}</Text>}
        <View style={s.chevron}/>
      </Pressable>
    </View>
    {(role !== "driver" || path.replace(/\/+$/, "") === "/driver") && <View style={s.tabs}>
      {items.map(({label,selected,select})=>
        <Pressable key={label} accessibilityRole="button" accessibilityState={{selected}}
          onPress={select} style={({pressed})=>[s.tab,mode==="Large"&&{minHeight:52},{flexGrow:label==="Available"?1.45:label==="Request a ride"?1.8:label==="My rides"?1.23:1},selected&&s.active,pressed&&s.pressed]}>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.82}
            maxFontSizeMultiplier={narrow?1.08:1.2} style={[s.tabText,narrow&&{fontSize:12},selected&&s.white]}>{label}</Text>
        </Pressable>)}
    </View>}
    <Modal visible={panel!==null} transparent animationType="fade" onRequestClose={close}>
      <View style={[s.overlay,{
        paddingTop:insets.top+8,paddingBottom:insets.bottom+8,
        paddingLeft:insets.left+10,paddingRight:insets.right+10,
      }]}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Close menu" onPress={close}/>
        <View style={s.sheet} accessibilityViewIsModal>
          <View style={s.head}>
            <View style={{flex:1}}>
              <Text style={s.word} numberOfLines={1}>{panel==="alerts"?"Notifications":name}</Text>
              <Text style={s.small} numberOfLines={1}>{panel==="alerts"?(data?unread+" unread":""):user?.email || title}</Text>
            </View>
            <Pressable onPress={close} accessibilityRole="button" style={s.mail}><Text style={s.label}>Close</Text></Pressable>
          </View>
          {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          <ScrollView style={{flexShrink:1}} keyboardShouldPersistTaps="handled">
            {panel==="alerts" ? <>
              {failure && <Pressable accessibilityRole="button" style={s.row} onPress={()=>void refresh()}>
                <Text style={s.error}>Notifications unavailable. Tap to retry.</Text>
              </Pressable>}
              {!failure && !data && <Text style={s.info}>Loading notifications…</Text>}
              {pinError && <Pressable style={s.row} onPress={()=>visit("/"+role+"/disputes")}>
                <Text style={s.label}>Reminders unavailable. Open disputes ›</Text></Pressable>}
              {pinned.filter(r=>!notices.some(n=>caseNotice(n)&&n.bookingId===r.bookingId)).map(r=>
                <Pressable key={r.bookingId} accessibilityRole="button" style={[s.notice,{backgroundColor:"#eef2ff"}]}
                  onPress={()=>visit("/"+role+"/disputes",r.bookingId)}>
                  <Text style={s.word}>{r.title} ›</Text>
                  <Text style={s.label}>{r.route}</Text>
                  {!!r.deadline && <Text style={s.small}>File by {new Date(r.deadline).toLocaleString()}</Text>}
                </Pressable>)}
              {!failure && data && !unread && !pinned.length && !pinError && <Text style={s.info}>No unread notifications.</Text>}
              {unread>0 && <Pressable accessibilityRole="button" disabled={saving}
                style={s.row} onPress={()=>void refresh({all:true})}>
                <Text style={{fontWeight:"700",color:"#4338ca"}}>{saving?"Updating…":"Mark all as read ("+unread+")"}</Text>
              </Pressable>}
              {unread>notices.length && <Text style={s.info}>Showing the latest {notices.length} of {unread}</Text>}
              {notices.map(n=><View key={n.id} style={s.notice}>
                <Pressable disabled={!caseNotice(n)} accessibilityRole={caseNotice(n)?"button":undefined}
                  onPress={()=>visit("/"+role+"/disputes",n.bookingId)}>
                <Text style={s.word}>{n.title}{caseNotice(n)?" ›":""}</Text>
                <Text style={s.label}>{n.message}</Text>
                <Text style={s.small}>{new Date(n.createdAt).toLocaleString()}</Text>
                </Pressable>
                <View style={{flexDirection:"row",flexWrap:"wrap",gap:16}}>
                  <Pressable disabled={saving} accessibilityRole="button" style={s.mail}
                    onPress={()=>void refresh({id:n.id})}>
                    <Text style={{color:"#4338ca",fontWeight:"600"}}>Mark as read</Text>
                  </Pressable>
                  {(n.type==="CASH_UNPAID_FALLBACK_CHARGED" || n.type.includes("DISPUTE")) &&
                    <Pressable accessibilityRole="button" style={s.mail}
                      onPress={()=>void visit("/"+role+"/disputes",n.bookingId)}>
                      <Text style={s.label}>{role==="rider" && n.type==="CASH_UNPAID_FALLBACK_CHARGED"
                        ?"View charge and case status":"View dispute"} ›</Text>
                    </Pressable>}
                  {n.rideId && <Pressable accessibilityRole="button" style={s.mail}
                    onPress={()=>{
                      const id=encodeURIComponent(n.rideId!);
                      close();
                      if(role==="driver") router.push(`/driver/trip/${id}`);
                      else router.push(`/rider/trip/${id}`);
                    }}>
                    <Text style={s.label}>View trip ›</Text>
                  </Pressable>}
                </View>
              </View>)}
            </> : <>
              <Text style={s.info}>HDRIVEN · Mobile UI 10D3.16J3A{buildLabel ? " · Build " + buildLabel : ""}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={"Notifications, "+unread+" unread"}
                onPress={()=>setPanel("alerts")} style={s.row}>
                <View accessible={false} style={s.envelope}><View style={s.flap}/></View>
                <Text style={[s.label,{flex:1}]}>Notifications</Text>
                {unread>0 && <Text maxFontSizeMultiplier={1.3} style={s.badge}>{unread>99?"99+":unread}</Text>}
                <Text style={s.small}>›</Text>
              </Pressable>
              <DisplayPicker />
              {accountLinks(role).map(([label,url])=><Pressable key={url} accessibilityRole="button"
                style={s.row} onPress={()=>void visit(url)}>
                <Text style={s.label}>{label}</Text><Text style={s.small}>›</Text>
              </Pressable>)}
            </>}
          </ScrollView>
          {panel==="account" && <Pressable disabled={busy} onPress={()=>void signOut()} accessibilityRole="button" style={s.row}>
            <Text style={{fontWeight:"700",color:"#be123c"}}>{busy?"Signing out…":"Sign out of app"}</Text>
          </Pressable>}
        </View>
      </View>
    </Modal>
  </SafeAreaView>;
}

export function DriverMenu(){
  const router=useRouter();
  return <RideMenu role="driver" items={["Available","Active","Today","History"].map(label=>({
    label,selected:false,select:()=>router.navigate({pathname:"/driver",params:{section:label,visit:String(Date.now())}})
  }))}/>;
}

export function RiderMenu() {
  const router=useRouter();
  const path=usePathname().replace(/\/+$/,"");
  const links=[["Home","/rider"],["Request a ride","/rider/request"],["My rides","/rider/bookings"]] as const;
  return <RideMenu role="rider" items={links.map(([label,url])=>({label,selected:path===url,
    select:()=>{ if(path!==url) router.navigate(url); }}))} />;
}

const s=StyleSheet.create({
  bar:{backgroundColor:"white",borderBottomColor:"#e2e8f0",borderBottomWidth:1},
  head:{flexDirection:"row",alignItems:"center",paddingHorizontal:16,paddingVertical:7,gap:8},
  brand:{flexDirection:"row",alignItems:"center",gap:9,minHeight:44,marginRight:"auto",flexShrink:1},
  logo:{width:36,height:36,borderRadius:12,backgroundColor:"#4f46e5",alignItems:"center",justifyContent:"center"},
  monogram:{fontSize:21,fontWeight:"800",color:"white"},
  word:{color:"#0f172a",fontWeight:"800",fontSize:16},
  small:{fontSize:12,color:"#475569"},
  mail:{minHeight:44,minWidth:44,alignItems:"center",justifyContent:"center"},
  envelope:{width:22,height:16,borderRadius:4,borderWidth:1.8,borderColor:"#334155",alignItems:"center",overflow:"hidden"},
  flap:{width:14,height:14,borderColor:"#334155",borderBottomWidth:1.8,borderRightWidth:1.8,transform:[{rotate:"45deg"}],marginTop:-9},
  avatarBadge:{position:"absolute",right:-6,top:-7},
  badge:{color:"white",fontWeight:"700",fontSize:11,minWidth:18,textAlign:"center",paddingVertical:2,paddingHorizontal:4,borderRadius:10,overflow:"hidden",backgroundColor:"#be123c"},
  account:{flexDirection:"row",alignItems:"center",gap:7,minHeight:44,paddingRight:3,maxWidth:"44%"},
  avatar:{width:36,height:36,borderRadius:18,alignItems:"center",justifyContent:"center",backgroundColor:"#eef2ff"},
  initials:{color:"#4338ca",fontSize:13,fontWeight:"800"},
  chevron:{width:7,height:7,borderRightWidth:1.6,borderBottomWidth:1.6,borderColor:"#64748b",transform:[{rotate:"45deg"}],marginBottom:4},
  name:{flexShrink:1,fontSize:14,fontWeight:"600",color:"#1e293b"},
  tabs:{flexDirection:"row",marginHorizontal:12,marginBottom:10,borderRadius:14,padding:3,backgroundColor:"#f1f5f9"},
  tab:{flexBasis:0,minWidth:0,borderRadius:11,alignItems:"center",justifyContent:"center",minHeight:44},
  tabText:{fontWeight:"600",color:"#475569",fontSize:13,textAlign:"center",maxWidth:"100%"},
  label:{fontWeight:"600",fontSize:14,color:"#334155",flexShrink:1},
  active:{backgroundColor:"#4f46e5"},pressed:{opacity:0.7},white:{color:"white"},
  overlay:{flex:1,alignItems:"flex-end",backgroundColor:"rgba(15,23,42,0.32)"},
  sheet:{width:"100%",maxWidth:360,maxHeight:"100%",flexShrink:1,backgroundColor:"white",borderRadius:18,overflow:"hidden"},
  row:{minHeight:48,gap:8,paddingHorizontal:16,paddingVertical:10,flexDirection:"row",justifyContent:"space-between",alignItems:"center",borderTopWidth:1,borderTopColor:"#f1f5f9"},
  notice:{paddingHorizontal:16,paddingTop:14,gap:5,borderTopWidth:1,borderTopColor:"#e2e8f0"},
  info:{padding:14,fontSize:13,lineHeight:19,color:"#475569",backgroundColor:"#f8fafc"},
  error:{padding:12,color:"#9f1239",backgroundColor:"#fff1f2"},
});
