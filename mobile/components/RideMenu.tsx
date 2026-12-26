import { useEffect, useState } from "react";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { usePathname, useRouter } from "expo-router";
import { clearAuth, readMenuUser, type MobileUser } from "../services/auth";
import { stopRiderLiveLocation, stopVehicleLiveLocation } from "../services/liveLocation";

type Role = "driver" | "rider";
type Tab = {label:string; selected:boolean; select:()=>void};
export type RideAlert = {rideId:string; count:number; label:string};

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

function siteOrigin() {
  const base = process.env.EXPO_PUBLIC_WEB_URL?.trim() || process.env.EXPO_PUBLIC_API_URL?.trim();
  if (!base) return null;
  try {
    const url = new URL(base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    return url.origin;
  } catch { return null; }
}

export function RideMenu({items,role,alerts}: {items:Tab[];role:Role;alerts:RideAlert[]}) {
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

  const title=role==="driver"?"Driver":"Rider";
  const name=user?.name || user?.email || title;
  const initials=(name.split("@")[0] || title).split(/\s+/).slice(0,2).map(n=>n[0]).join("").toUpperCase();
  const unread=alerts.reduce((sum,item)=>sum+item.count,0);
  const site=siteOrigin();
  function close() { setPanel(null);setError(""); }
  async function visit(target:string) {
    if (!site) { setError("Set EXPO_PUBLIC_WEB_URL to your HDRIVEN website and restart Expo."); return; }
    try { await Linking.openURL(site+target); close(); }
    catch { setError("Unable to open the website. Check your connection and try again."); }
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
        <Text style={s.logo}>H</Text>
        <View><Text style={s.word}>HDRIVEN</Text><Text style={s.small}>{title}</Text></View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"Trip messages, "+unread+" unread"}
        onPress={()=>setPanel("alerts")} style={s.mail}>
        <Text style={{color:"#334155",fontSize:21}}>✉</Text>
        {unread>0 && <Text style={s.badge}>{unread>99?"99+":unread}</Text>}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"Account menu for "+name}
        accessibilityState={{expanded:panel==="account"}} onPress={()=>setPanel("account")} style={s.account}>
        <Text style={s.avatar}>{initials}</Text>
        <Text style={s.name} numberOfLines={1}>{name}</Text>
        <Text style={{color:"#475569"}}>▾</Text>
      </Pressable>
    </View>
    <View style={s.tabs}>
      {items.map(({label,selected,select})=>
        <Pressable key={label} accessibilityRole="button" accessibilityState={{selected}}
          onPress={select} style={({pressed})=>[s.tab,selected&&s.active,pressed&&s.pressed]}>
          <Text style={[s.label,selected&&s.white]}>{label}</Text>
        </Pressable>)}
    </View>
    <Modal visible={panel!==null} transparent animationType="fade" onRequestClose={close}>
      <SafeAreaView style={s.overlay}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Close menu" onPress={close}/>
        <View style={s.sheet} accessibilityViewIsModal>
          <View style={s.head}>
            <View style={{flex:1}}>
              <Text style={s.word} numberOfLines={1}>{panel==="alerts"?"Trip messages":name}</Text>
              <Text style={s.small} numberOfLines={1}>{panel==="alerts"?unread+" unread":user?.email || title}</Text>
            </View>
            <Pressable onPress={close} accessibilityRole="button" style={s.mail}><Text style={s.label}>Close</Text></Pressable>
          </View>
          {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          <ScrollView style={{flexShrink:1}} keyboardShouldPersistTaps="handled">
            {panel==="alerts" ? <>
              {!alerts.length && <Text style={s.info}>No unread trip messages.</Text>}
              {alerts.map((a,i)=><Pressable key={a.rideId+i} accessibilityRole="button" style={s.row}
                onPress={()=>{
                  close();
                  const id=encodeURIComponent(a.rideId);
                  if(role==="driver") router.push(`/driver/trip/${id}`);
                  else router.push(`/rider/trip/${id}`);
                }}>
                <Text style={s.label}>{a.label} · {a.count} unread</Text><Text>›</Text>
              </Pressable>)}
            </> : <>
              {items.map(item=><Pressable key={item.label} accessibilityRole="button" style={s.row}
                onPress={()=>{close();item.select();}}>
                <Text style={s.label}>{item.label}</Text><Text>{item.selected?"✓":"›"}</Text>
              </Pressable>)}
              <Text style={s.info}>Website · {site || "Address unavailable"}{"\n"}You may need to sign in separately. Check the account in your browser.</Text>
              {accountLinks(role).map(([label,url])=><Pressable key={url} accessibilityRole="link"
                style={s.row} onPress={()=>void visit(url)}>
                <Text style={s.label}>{label}</Text><Text style={s.small}>↗</Text>
              </Pressable>)}
            </>}
          </ScrollView>
          {panel==="account" && <Pressable disabled={busy} onPress={()=>void signOut()} accessibilityRole="button" style={s.row}>
            <Text style={{fontWeight:"700",color:"#be123c"}}>{busy?"Signing out…":"Sign out of app"}</Text>
          </Pressable>}
        </View>
      </SafeAreaView>
    </Modal>
  </SafeAreaView>;
}

export function RiderMenu({alerts}:{alerts:RideAlert[]}) {
  const router=useRouter();
  const path=usePathname().replace(/\/+$/,"");
  const links=[["Home","/rider"],["Request a ride","/rider/request"],["My rides","/rider/bookings"]] as const;
  return <RideMenu role="rider" alerts={alerts} items={links.map(([label,url])=>({label,selected:path===url,
    select:()=>{ if(path!==url) router.navigate(url); }}))} />;
}

const s=StyleSheet.create({
  bar:{backgroundColor:"white",borderBottomColor:"#e2e8f0",borderBottomWidth:1},
  head:{flexDirection:"row",alignItems:"center",paddingHorizontal:12,paddingVertical:6,gap:8},
  brand:{flexDirection:"row",alignItems:"center",gap:7,minHeight:44,marginRight:"auto"},
  logo:{backgroundColor:"#4f46e5",color:"white",width:30,lineHeight:30,textAlign:"center",borderRadius:15,overflow:"hidden",fontWeight:"700"},
  word:{color:"#0f172a",fontWeight:"800",fontSize:15},
  small:{fontSize:12,color:"#475569"},
  mail:{minHeight:44,minWidth:44,alignItems:"center",justifyContent:"center"},
  badge:{position:"absolute",right:0,top:1,color:"white",fontSize:11,paddingHorizontal:4,borderRadius:8,backgroundColor:"#be123c"},
  account:{flexShrink:1,flexDirection:"row",alignItems:"center",gap:6,borderRadius:24,borderWidth:1,borderColor:"#e2e8f0",paddingHorizontal:8,minHeight:44},
  avatar:{color:"white",fontSize:12,fontWeight:"700",width:28,lineHeight:28,borderRadius:14,textAlign:"center",backgroundColor:"#4f46e5",overflow:"hidden"},
  name:{flexShrink:1,fontSize:13,fontWeight:"600",color:"#1e293b"},
  tabs:{flexDirection:"row",flexWrap:"wrap",gap:5,paddingHorizontal:10,paddingBottom:8},
  tab:{flexGrow:1,borderRadius:10,alignItems:"center",justifyContent:"center",minHeight:44,paddingHorizontal:7,backgroundColor:"#f1f5f9"},
  label:{fontWeight:"600",fontSize:14,color:"#334155",flexShrink:1},
  active:{backgroundColor:"#4f46e5"},pressed:{opacity:0.7},white:{color:"white"},
  overlay:{flex:1,alignItems:"flex-end",backgroundColor:"rgba(15,23,42,0.32)"},
  sheet:{margin:10,width:"94%",maxWidth:360,maxHeight:"94%",backgroundColor:"white",borderRadius:18,overflow:"hidden"},
  row:{minHeight:46,paddingHorizontal:16,paddingVertical:10,flexDirection:"row",justifyContent:"space-between",alignItems:"center",borderTopWidth:1,borderTopColor:"#f1f5f9"},
  info:{padding:14,fontSize:13,lineHeight:19,color:"#475569",backgroundColor:"#f8fafc"},
  error:{padding:12,color:"#9f1239",backgroundColor:"#fff1f2"},
});
