import { View, useWindowDimensions } from "react-native";
import { Text } from "./DisplaySize";

// Schematic approach lanes, left to right. Never infer vehicle lane from GPS.
export function LanePreview({lanes,side,large}:{
  lanes:{selected:boolean}[]; side:number; large:boolean;
}) {
  const {width,height}=useWindowDimensions();
  const wide=large && height>=650;
  const laneWidth=Math.min(wide ? 44 : 34,Math.floor((width-98)/lanes.length));
  const length=wide ? 82 : 56;
  const bend=side*(wide ? 24 : 18);
  const selected=lanes.flatMap((l,i)=>l.selected ? [i+1] : []);
  const label=selected.length===lanes.length ? "All lanes" :
    selected.length===1 && selected[0]===1 ? "Left lane" :
    selected.length===1 && selected[0]===lanes.length ? "Right lane" :
    (selected.length===1 ? "Lane " : "Lanes ")+selected.join(", ")+" from left";
  return <View pointerEvents="none" accessible accessibilityLabel={"Ahead. "+label}
    style={{position:"absolute",top:68,alignSelf:"center",alignItems:"center",
      backgroundColor:"#10233e",borderRadius:12,paddingTop:5,paddingHorizontal:31,overflow:"hidden"}}>
    <Text allowFontScaling={false} style={{fontSize:13,fontWeight:"700",color:"#fff",marginBottom:5}}>Ahead · {label}</Text>
    <View style={{flexDirection:"row",height:length}}>
      {lanes.map(({selected:on},i)=>{
        const shift=on ? bend : 0;
        const fill=on ? "#86efc5" : "#475569";
        const half=length/2;

        return <View key={i} style={{width:laneWidth,height:length}}>
          {[false,true].map(top=><View key={String(top)} style={{position:"absolute",
            top:top ? 0 : half, height:half,
            left:top ? shift/2 : 0,width:laneWidth,backgroundColor:fill,
            transform:[{skewX:(top ? -Math.atan2(shift,half) : 0)+"rad"}],
            borderLeftWidth:1,borderRightWidth:1,borderColor:"#fff",alignItems:"center"}}>
            {on && <View style={{width:5,height:"100%",backgroundColor:"#065f46"}}/>}
          </View>)}
        </View>;
      })}
    </View>
  </View>;
}
