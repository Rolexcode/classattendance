import { createAdminClient,handleOptions,isFiniteNumber,jsonResponse,sha256 } from "../_shared/http.ts";
function distanceInMetres(a:number,b:number,c:number,d:number):number {
 const r=6371000,rad=(x:number)=>x*Math.PI/180,dl=rad(c-a),dn=rad(d-b);
 const q=Math.sin(dl/2)**2+Math.cos(rad(a))*Math.cos(rad(c))*Math.sin(dn/2)**2;
 return 2*r*Math.atan2(Math.sqrt(q),Math.sqrt(1-q));
}
Deno.serve(async request=>{
 const preflight=handleOptions(request); if(preflight)return preflight;
 try {
  const body=await request.json().catch(()=>null);
  if(!body||typeof body.token!=="string"||!/^[a-f0-9]{64}$/i.test(body.token))return jsonResponse({error:"Invalid session QR."},400);
  const {latitude,longitude,accuracyM,deviceKey}=body;
  if(!isFiniteNumber(latitude)||latitude < -90||latitude>90||!isFiniteNumber(longitude)||longitude < -180||longitude>180||
    !isFiniteNumber(accuracyM)||accuracyM<=0||accuracyM>100||typeof deviceKey!=="string"||deviceKey.length<16||deviceKey.length>128)
    return jsonResponse({state:"uncertain"});
  const admin=createAdminClient(),tokenHash=await sha256(body.token);
  const {data:s,error}=await admin.from("attendance_sessions").select("id,status,scheduled_start,scheduled_end,lecturer_latitude,lecturer_longitude,allowed_radius_m").eq("qr_token_hash",tokenHash).maybeSingle();
  if(error){console.error("proximity lookup failed",error);return jsonResponse({error:"Proximity is temporarily unavailable."},503);}
  if(!s||s.status!=="active"||Date.now()<new Date(s.scheduled_start).getTime()-600000||Date.now()>new Date(s.scheduled_end).getTime()||s.lecturer_latitude===null||s.lecturer_longitude===null)return jsonResponse({state:"unavailable"});
  const deviceHash=await sha256(s.id+":proximity:"+deviceKey);
  const {data:allowed,error:limitError}=await admin.rpc("consume_proximity_check",{p_session_id:s.id,p_device_hash:deviceHash});
  if(limitError){console.error("proximity limiter failed",limitError);return jsonResponse({error:"Proximity is temporarily unavailable."},503);}
  if(allowed!==true)return jsonResponse({state:"searching"});
  const distance=distanceInMetres(s.lecturer_latitude,s.lecturer_longitude,latitude,longitude),radius=s.allowed_radius_m;
  const state=distance+accuracyM<=radius?"within_range":distance-accuracyM>radius*2?"far":distance-accuracyM>radius?"approaching":"uncertain";
  return jsonResponse({state});
 }catch(error){console.error("proximity-check failed",error);return jsonResponse({error:"Proximity is temporarily unavailable."},500);}
});
