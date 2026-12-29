type XY = [number,number];
export type Step = {geometry:{coordinates:XY[]};maneuver:{instruction:string;type:string}};
export function progress(position:XY,steps:Step[]) {
  const scale=111320*Math.cos(position[1]*Math.PI/180);
  let gap=Infinity, index=0, ahead=0, bearing=0;
  for(let k=0;k<steps.length;k++){
    const points=steps[k].geometry?.coordinates;
    if(!Array.isArray(points)) continue;
    let length=0;
    for(let j=points.length-1;j>0;j--){
      const a=points[j-1],b=points[j];
      if(!a||!b) continue;
      const x=(a[0]-position[0])*scale,y=(a[1]-position[1])*111320;
      const dx=(b[0]-a[0])*scale,dy=(b[1]-a[1])*111320;
      const size=Math.hypot(dx,dy);
      if(!(size>0)) continue;
      const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(size*size)));
      const d=Math.hypot(x+t*dx,y+t*dy);
      if(d<gap){gap=d;index=k;ahead=length+size*(1-t);bearing=Math.atan2(dx,dy)*180/Math.PI}
      length+=size;
    }
  }
  return {gap,index,ahead,bearing};
}
