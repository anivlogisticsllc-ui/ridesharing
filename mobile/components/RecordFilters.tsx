import {useEffect,useRef,useState} from "react";
import {Modal,Platform,Pressable,ScrollView,View} from "react-native";
import {useSafeAreaInsets} from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import {readMenuUser} from "../services/auth";
import {Text,TextInput} from "./DisplaySize";
import DateField from "./DateField";
import {dates,dayKey,initial,sorts,type Filters} from "./recordFilter";

let writes=Promise.resolve();
export function useFilters(scope:string,defaultDate="All time"){
  const defaults={...initial,date:defaultDate};
  const [saved,setSaved]=useState({scope:"",value:defaults});
  const [warning,warn]=useState("");
  const store=useRef("");
  const touched=useRef<Filters|null>(null);
  const [today,tick]=useState(()=>dayKey(Date.now()));
  useEffect(()=>{
    const timer=setInterval(()=>tick(dayKey(Date.now())),30000);
    return ()=>clearInterval(timer);
  },[]);
  function write(key:string,value:Filters){
    const data=JSON.stringify(value);
    writes=writes.then(async()=>{
      if(Platform.OS==="web")localStorage.setItem(key,data);
      else await SecureStore.setItemAsync(key,data);
    }).catch(()=>warn("Filters saved for this session only."));
  }
  useEffect(()=>{
    let active=true;
    store.current="";
    touched.current=null;
    warn("");
    void (async()=>{
      const user=await readMenuUser();
      if(!active)return;
      if(!user?.id){warn("Filters available for this session only.");return;}
      const key="hdriven.filters.v1."+user.id.replace(/[^A-Za-z0-9_.-]/g,"_")+"."+scope;
      await writes;
      const raw=Platform.OS==="web"?localStorage.getItem(key):await SecureStore.getItemAsync(key);
      if(!active)return;
      store.current=key;
      if(touched.current){write(key,touched.current);return;}
      const value={...initial,date:defaultDate,...JSON.parse(raw||"{}")};
      if(Object.values(value).every(v=>typeof v==="string")&&dates.includes(value.date)&&sorts.includes(value.sort))
        setSaved({scope,value});
    })().catch(()=>{if(active)warn("Could not restore filters.");});
    return ()=>{active=false;};
  },[scope,defaultDate]);
  const value=saved.scope===scope?saved.value:defaults;
  function update(change:Partial<Filters>){
    const next={...value,...change};
    touched.current=next;
    setSaved({scope,value:next});
    if(store.current)write(store.current,next);
  }
  return {value,update,defaults,scope,today,warning};
}
type Field="date"|"method"|"status"|"kind"|"sort";
type Props={model:ReturnType<typeof useFilters>;count:number;total:number;summary?:string;methods?:boolean;
  statuses?:(string|undefined)[];kinds?:string[];fixedDay?:boolean;distance?:boolean;placeholder?:string;note?:string};
export default function RecordFilters({model,count,total,summary,methods,statuses,kinds,fixedDay,distance,placeholder,note}:Props){
  const {value:f,update,defaults,warning,today}=model;
  const [open,show]=useState<Field|null>(null);
  const [advanced,expand]=useState(false);
  const [custom,edit]=useState(false);
  const [from,start]=useState("");
  const [to,end]=useState("");
  const inset=useSafeAreaInsets();
  const labels={date:"Date range",method:"Payment",status:"Status",kind:"Type",sort:"Sort by"};
  const choices:Record<Field,string[]>={date:dates,method:["All","CARD","CASH"],
    status:Array.from(new Set(["All",...(statuses??[]).filter((v):v is string=>!!v),f.status])),
    kind:["All",...(kinds??[])],sort:sorts};
  const active=(Object.keys(initial) as (keyof Filters)[]).filter(k=>k!=="from"&&k!=="to"&&f[k]!==defaults[k]).length;
  const invalid=!!(f.min&&f.max&&Number(f.min)>Number(f.max));
  function dropdown(key:Field){
    const title=f[key].replace(/_/g," ");
    return <Pressable accessibilityRole="button" accessibilityLabel={labels[key]+", "+title}
      onPress={()=>{edit(false);show(key);}} style={{flexGrow:key==="date"?1.4:1,flexBasis:86,minHeight:48,
        paddingHorizontal:9,paddingVertical:6,borderColor:f[key]===defaults[key]?"#dbe3f0":"#818cf8",borderWidth:1,borderRadius:11,backgroundColor:"white"}}>
      <Text maxFontSizeMultiplier={1.3} style={{fontSize:11,color:"#52627a"}}>{labels[key]}</Text>
      <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:3}}>
        <Text maxFontSizeMultiplier={1.4} style={{flexShrink:1,fontSize:13,fontWeight:"600",color:"#162443"}}>{title}</Text>
        <Text allowFontScaling={false} style={{color:"#4f46e5"}}>▾</Text>
      </View>
    </Pressable>;
  }
  const link={color:"#4338ca",fontSize:13,fontWeight:"600" as const};
  const row={flexDirection:"row" as const,flexWrap:"wrap" as const,gap:6,alignItems:"center" as const};
  const input={minHeight:44,borderRadius:10,borderWidth:1,borderColor:"#cbd5e1",paddingHorizontal:10,backgroundColor:"white",color:"#162443"};
  function numeric(k:"min"|"max"|"miles",label:string){
    return <TextInput accessibilityLabel={label} placeholder={label} keyboardType="decimal-pad" value={f[k]}
      onChangeText={v=>{if(/^(?:\d{1,8}(?:\.\d{0,2})?)?$/.test(v))update({[k]:v});}}
      style={[input,{flex:1,minWidth:95}]}/>;
  }
  return <View style={{gap:4,marginBottom:8}}>
    <View style={row}>
      {!fixedDay&&dropdown("date")}{methods&&dropdown("method")}{!!statuses&&dropdown("status")}
      {!!kinds&&!methods&&dropdown("kind")}
    </View>
    {f.date==="Custom range"&&<Text style={{fontSize:12}}>{f.from} to {f.to} · PT</Text>}
    <View style={row}>
      <Text style={{flexGrow:1,color:"#475569",fontSize:12}}>{count} of {total} · PT</Text>
      {!!active&&<Pressable accessibilityRole="button" onPress={()=>update(defaults)} style={{minHeight:44,justifyContent:"center",paddingHorizontal:6}}><Text style={link}>Reset</Text></Pressable>}
      <Pressable accessibilityRole="button" accessibilityState={{expanded:advanced}} onPress={()=>expand(!advanced)}
        style={{minHeight:44,justifyContent:"center"}}><Text style={link}>{advanced?"Less":"More"}{active?" ("+active+")":""} {advanced?"▴":"▾"}</Text></Pressable>
    </View>
    {advanced&&<View style={{gap:8,marginBottom:6}}>
      <View style={row}>{dropdown("sort")}{!!kinds&&methods&&dropdown("kind")}</View>
      <TextInput accessibilityLabel="Search records" placeholder={placeholder||"Search records"} value={f.search}
        maxLength={100} autoCorrect={false} onChangeText={search=>update({search})} style={input}/>
      <View style={row}>{numeric("min","Min $")}{numeric("max","Max $")}{distance&&numeric("miles","Max mi")}</View>
      {!!note&&<Text style={{fontSize:12,color:"#475569"}}>{note}</Text>}
    </View>}
    {invalid&&<Text style={{color:"#be123c"}}>Minimum exceeds maximum.</Text>}
    {!!warning&&<Text style={{color:"#92400e"}}>{warning}</Text>}
    {!!summary&&<Text style={{fontWeight:"600",color:"#243b69",paddingBottom:6}}>{summary}</Text>}
    <Modal transparent visible={open!==null} animationType="fade" onRequestClose={()=>show(null)}>
      <View style={{flex:1,justifyContent:"flex-end",backgroundColor:"rgba(15,23,42,0.38)",paddingTop:inset.top+12}}>
        <Pressable accessibilityLabel="Dismiss filters" style={{position:"absolute",top:0,left:0,right:0,bottom:0}} onPress={()=>show(null)}/>
        <View accessibilityViewIsModal style={{backgroundColor:"white",borderTopLeftRadius:22,borderTopRightRadius:22,maxHeight:"92%",
          paddingHorizontal:Math.max(18,inset.left,inset.right),paddingBottom:inset.bottom+10}}>
          <View style={{...row,justifyContent:"space-between",minHeight:54}}>
            <Text style={{fontWeight:"700",fontSize:18}}>{custom?"Custom range":open?labels[open]:""}</Text>
            <Pressable accessibilityRole="button" onPress={()=>show(null)} style={{paddingVertical:14}}><Text style={link}>Close</Text></Pressable>
          </View>
          <ScrollView style={{flexShrink:1}} keyboardShouldPersistTaps="handled">
            {custom?<View style={{gap:14}}>
              <DateField label="From" value={from} onChange={start}/>
              <DateField label="To" value={to} onChange={end}/>
              <Text>{!from||!to||from>to?"Select a valid start and end date.":"Both dates included · Pacific time"}</Text>
              <Pressable accessibilityRole="button" disabled={!from||!to||from>to}
                onPress={()=>{update({date:"Custom range",from,to});show(null);}}
                style={{padding:14,backgroundColor:!from||!to||from>to?"#64748b":"#4f46e5",borderRadius:12}}>
                <Text style={{textAlign:"center",color:"white",fontWeight:"700"}}>Apply dates</Text>
              </Pressable>
            </View>:open&&choices[open].map(choice=><Pressable key={choice} accessibilityRole="radio"
              accessibilityState={{checked:f[open]===choice}} onPress={()=>{
                if(open==="date"&&choice==="Custom range"){start(f.from||today);end(f.to||today);edit(true);return;}
                update({[open]:choice});show(null);
              }} style={{borderTopWidth:1,borderColor:"#eef2f7",minHeight:48,justifyContent:"center",paddingVertical:10}}>
              <Text style={{color:f[open]===choice?"#4338ca":"#162443",fontSize:16}}>
                {choice.replace(/_/g," ")}{f[open]===choice?"   ✓":""}
              </Text>
            </Pressable>)}
          </ScrollView>
        </View>
      </View>
    </Modal>
  </View>;
}
