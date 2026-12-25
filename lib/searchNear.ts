// Use an already granted location permission only. Round to neighborhood precision.
let cached="";
let expires=0;
export async function searchNear(){
  if(Date.now()<expires) return cached;
  expires=Date.now()+60000;
  try {
    if((await navigator.permissions.query({name:"geolocation"})).state==="granted"){
      await new Promise<void>(resolve=>navigator.geolocation.getCurrentPosition(({coords})=>{
        cached="&nearLat="+coords.latitude.toFixed(2)+"&nearLng="+coords.longitude.toFixed(2);
        resolve();
      },()=>resolve(),{maximumAge:60000,timeout:900}));
    }
  }catch{}
  return cached;
}
