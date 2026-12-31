import { View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Text } from "./DisplaySize";
import type { junctionView, approachLanes } from "./navigation";

type Junction=ReturnType<typeof junctionView>;
const green="#61f3bf", gray="#94a6be";

// Driver approaches from the bottom. A fork has one decision point,
// successive rights have two. Only the chosen path gets an arrowhead.
export function pathsFor(view:Junction) {
  if (view.kind==="second") return [
    {d:"M21 86 V2 M21 64 Q34 49 55 49 H107",selected:false},
    {d:"M21 86 V39 Q21 16 48 16 H94",selected:true},
    {d:"M86 5 L110 16 L86 27 Z",selected:true,fill:true}
  ];
  if (!view.arms) return [];
  const arms=view.arms;
  const straight=arms.findIndex(a=>Math.abs(a.angle)<=12);
  const stem=straight>=0 ? 12+88*straight/(arms.length-1) :
    arms[0].angle>0 ? 12 : arms[arms.length-1].angle<0 ? 100 : 56;
  const tip=(i:number)=>straight<0 && stem===12 ? 40+60*i/(arms.length-1) :
    straight<0 && stem===100 ? 12+60*i/(arms.length-1) : 12+88*i/(arms.length-1);
  const paths=arms.map((arm,i)=>{
    const x=tip(i);
    return {d:"M"+stem+" 86 V68 C"+stem+" 44 "+x+" 40 "+x+" 16",selected:arm.selected,fill:false};
  });
  const x=tip(arms.findIndex(a=>a.selected));
  return [...paths.filter(p=>!p.selected),...paths.filter(p=>p.selected),
    {d:"M"+x+" 1 l10 19 h-20 Z",selected:true,fill:true}];
}

export function LanePreview({junction,guide}:{
  junction:Junction|null; guide:ReturnType<typeof approachLanes>;
}) {
  const paths=junction ? pathsFor(junction) : [];
  const title=junction?.title ?? guide?.label;
  const hint=junction?.hint || (junction ? guide?.label : "");
  return <View pointerEvents="none" accessible
    accessibilityLabel={[title,hint,hint!==guide?.label ? guide?.label : ""].filter(Boolean).join(". ")}
    style={{flexDirection:"row",alignItems:"center",backgroundColor:"#10233e",borderRadius:12,paddingHorizontal:14,paddingVertical:7,gap:12}}>
    {paths.length>0 && <Svg width={96} height={74} viewBox="0 0 112 86">
      {paths.map((p,i)=><Path key={i} d={p.d} fill={p.fill ? green : "none"}
        stroke={p.fill ? "none" : p.selected ? green : gray} strokeWidth={p.selected ? 10 : 7} />)}
    </Svg>}
    <View style={{flex:1,gap:3}}>
      <Text maxFontSizeMultiplier={1.2} style={{color:green,fontWeight:"800",fontSize:17}}>{title}</Text>
      {!!hint && <Text style={{color:"white",fontWeight:"600",fontSize:15}}>{hint}</Text>}
      {guide && <View style={{flexDirection:"row",gap:3}}>
        {guide.lanes.map((lane,i)=><View key={i} style={{flex:1,maxWidth:34,borderRadius:5,
          backgroundColor:lane.selected ? green : "#314562",alignItems:"center"}}>
          <Text allowFontScaling={false} style={{fontSize:18,lineHeight:24,fontWeight:"800",
            color:lane.selected ? "#09263a" : "#dae5f4"}}>{lane.arrow}</Text>
        </View>)}
      </View>}
    </View>
  </View>;
}

// One tile per reported approach lane, in left-to-right order.
// Branches and lanes remain separate so a ramp never implies a lane count.
export function FullJunction({junction,guide,height}:{
  junction:Junction; guide:ReturnType<typeof approachLanes>; height:number;
}) {
  const paths=pathsFor(junction);
  const small=height<360;
  const hint=junction.hint || (guide ? "" : junction.title);
  return <View pointerEvents="none" accessible
    accessibilityLabel={[junction.title,hint,guide?.label].filter(Boolean).join(". ")}
    style={{position:"absolute",top:0,bottom:0,left:0,right:0,backgroundColor:"#0b1c34",
      paddingTop:70,paddingBottom:small ? 6 : 18,paddingHorizontal:14,gap:small ? 3 : 10}}>
    <Text numberOfLines={1} adjustsFontSizeToFit style={{textAlign:"center",color:green,
      fontWeight:"800",fontSize:small ? 19 : 27}}>{junction.title}</Text>
    {!!hint && hint!==junction.title && <Text numberOfLines={1} adjustsFontSizeToFit
      style={{textAlign:"center",fontWeight:"700",color:"white",fontSize:small ? 15 : 21}}>{hint}</Text>}
    {paths.length>0 && <View style={{flex:1,minHeight:0}}>
      <Svg width="100%" height="100%" viewBox="-2 -2 116 90" preserveAspectRatio="xMidYMid meet">
        {paths.map((p,i)=><Path key={i} d={p.d} fill={p.fill ? green : "none"}
          stroke={p.fill ? "none" : p.selected ? green : gray} strokeWidth={p.selected ? 10 : 7} />)}
      </Svg>
    </View>}
    {guide && <>
      <Text numberOfLines={1} adjustsFontSizeToFit style={{fontWeight:"700",textAlign:"center",
        color:"white",fontSize:small ? 16 : 22}}>{guide.label}</Text>
      <View style={{flexDirection:"row",gap:4,...(paths.length ?
        {height:small ? 52 : Math.min(150,Math.round(height*0.24))} : {flex:1})}}>
        {guide.lanes.map((lane,i)=><View key={i} style={{flex:1,borderRadius:9,
          backgroundColor:lane.selected ? green : "#263b56",alignItems:"center",justifyContent:"center"}}>
          <Text allowFontScaling={false} adjustsFontSizeToFit numberOfLines={1}
            style={{fontSize:small || guide.lanes.length>6 ? 28 : 42,fontWeight:"800",
              color:lane.selected ? "#09263a" : "#a6b7cb"}}>{lane.arrow}</Text>
        </View>)}
      </View>
    </>}
  </View>;
}
