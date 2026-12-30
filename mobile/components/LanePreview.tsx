import { View, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Text } from "./DisplaySize";

// Perspective schematic only. GPS does not establish the vehicle's lane.
export function LanePreview({lanes,side,large,label,mapHeight,secondRight}:{
  secondRight?:boolean;
  lanes:{selected:boolean}[]; side:number; large:boolean; label:string; mapHeight:number;
}) {
  const {width}=useWindowDimensions();
  const n=lanes.length;
  const h=Math.min(large ? 126 : 94,Math.floor(mapHeight/2)-130);
  const near=(i:number)=>160+(i-n/2)*Math.min(92,292/n);
  const far=(i:number)=>160-side*16+(near(i)-160)*0.60;
  function edge(i:number,branch:number) {
    const a=near(i), b=far(i), c=b+branch*76;
    const mid=a*0.33+b*0.67;
    const controls=(a*0.67+b*0.33)+" 80 "+mid+" 40";
    return {
      up:"M"+a+" 120 C"+controls+" "+c+" 0",
      down:"L"+c+" 0 C"+mid+" 40 "+(a*0.67+b*0.33)+" 80 "+a+" 120 Z"
    };
  }
  const paths=lanes.map(({selected},i)=>{
    const branch=selected ? side : 0;
    const left=edge(i,branch).up;
    const right=edge(i+1,branch);
    const split=!!side && i>0 && lanes[i-1].selected!==selected;
    const outer=i===n-1 || (!!side && lanes[i+1].selected!==selected);
    return {left,right,split,outer,selected,branch};
  });
  return <View pointerEvents="none" accessible accessibilityLabel={label}
    style={{position:"absolute",top:68,alignSelf:"center",alignItems:"center",
      width:Math.min(width-24,large ? 360 : 310),backgroundColor:"#10233e",
      borderRadius:14,overflow:"hidden"}}>
    <Text maxFontSizeMultiplier={1.15} style={{color:"white",fontSize:16,fontWeight:"700",marginVertical:6}}>
      {label}
    </Text>
    {h>=55 && <Svg width="100%" height={h} viewBox="0 0 320 120" preserveAspectRatio="none">
      {secondRight && <Path d="M110 122 V0 M110 91 C187 91 188 75 282 75"
        fill="none" stroke="#a1aec1" strokeWidth={29} />}
      {secondRight && <Path d="M110 122 V55 Q110 23 152 23 H252"
        fill="none" stroke="#08765d" strokeWidth={30} />}
      {secondRight && <Path d="M110 122 V55 Q110 23 152 23 H252"
        fill="none" stroke="#63f2ba" strokeWidth={15} />}
      {secondRight && <Path d="M243 3 L283 23 L243 43 Z" fill="#63f2ba" />}
      {paths.map((p,i)=><Path key={"road"+i} d={p.left+p.right.down}
        fill={p.selected ? "#08765d" : "#455266"} />)}
      {paths.map((p,i)=>p.selected && <Path key={"guide"+i}
        d={edge(i+0.22,p.branch).up+edge(i+0.78,p.branch).down} fill="#63f2ba" />)}
      {paths.map((p,i)=><Path key={"line"+i} d={p.left} fill="none" stroke="#ffffff"
        strokeWidth={i===0 || p.split ? 2.4 : 1.8}
        strokeDasharray={i===0 || p.split ? undefined : [10,8]} />)}
      {paths.map((p,i)=>p.outer && <Path key={"edge"+i} d={p.right.up}
        fill="none" stroke="#ffffff" strokeWidth={2.4} />)}
    </Svg>}
  </View>;
}
