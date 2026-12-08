import { useEffect, useRef, useState } from "react";
const RECENT_MS=30000;
export function useLiveLocation(enabled:boolean){
 const latestRef=useRef<GeolocationPosition|null>(null),recentRef=useRef<GeolocationPosition[]>([]);
 const [hasFix,setHasFix]=useState(false),[accuracyM,setAccuracyM]=useState<number|null>(null),[errorCode,setErrorCode]=useState<number|null>(null),[position,setPosition]=useState<GeolocationPosition|null>(null);
 useEffect(()=>{if(!enabled)return;if(!navigator.geolocation){setErrorCode(0);return;}setErrorCode(null);const id=navigator.geolocation.watchPosition(p=>{latestRef.current=p;const now=Date.now();recentRef.current=[...recentRef.current.filter(x=>now-x.timestamp<RECENT_MS),p];setHasFix(true);setAccuracyM(p.coords.accuracy);setPosition(p);setErrorCode(null);},e=>{if(e.code!==3)setErrorCode(e.code);},{enableHighAccuracy:true,maximumAge:0,timeout:30000});return()=>{navigator.geolocation.clearWatch(id);latestRef.current=null;recentRef.current=[];};},[enabled]);
 function bestRecent(){const now=Date.now();let best:GeolocationPosition|null=null;for(const item of recentRef.current)if(now-item.timestamp<RECENT_MS&&(!best||item.coords.accuracy<best.coords.accuracy))best=item;return best;}
 return {latestRef,hasFix,accuracyM,errorCode,position,bestRecent};
}
