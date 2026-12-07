"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Activity, ChevronRight, Clock3, Droplet, Gauge, MapPin, Radio, RefreshCw, Save, Settings2, Waves } from "lucide-react";
import { PageHeading } from "@/components/AppShell";
import { AlertManager } from "@/components/AlertManager";
import { DataChart } from "@/components/DataChart";
import { asNumber, asObject, formatDate, formatDateWithSeconds, formatNumber, pick, type JsonObject } from "@/lib/data";
import { authenticatedFetch } from "@/lib/auth";

const tabs = [["dashboard","Dashboard"],["sensors","Sensor status"],["tank","Tank management"],["analysis","Water analysis"],["settings","Station settings"],["alerts","Alerts"]] as const;
const tabEndpoint: Record<string,string> = { dashboard:"dashboard", sensors:"devices", tank:"tank", analysis:"analytics", settings:"", alerts:"" };

export function StationDetail({ id, initialView }: { id: string; initialView: string }) {
  const [view,setView]=useState(initialView);const [period,setPeriod]=useState("Today");const [data,setData]=useState<JsonObject>({});const [station,setStation]=useState<JsonObject>({});const [error,setError]=useState("");const [loading,setLoading]=useState(true);const [name,setName]=useState("");const [saving,setSaving]=useState(false);const [message,setMessage]=useState("");const [devicesUpdatedAt,setDevicesUpdatedAt]=useState("");const [devicesUpdateError,setDevicesUpdateError]=useState("");
  const refresh=useCallback(async()=>{setLoading(true);setError("");try{const encodedId=encodeURIComponent(id);const endpoint=tabEndpoint[view];const viewUrl=view==="sensors"?`/api/backend/api/devices?station_id=${encodedId}`:endpoint?`/api/backend/api/stations/${encodedId}/${endpoint}${["analysis","dashboard"].includes(view)?`?from=${periodDate(period).from}&to=${periodDate(period).to}`:""}`:"";const historyUrl=view==="tank"?`/api/backend/api/stations/${encodedId}/refills?limit=10`:view==="analysis"?`/api/backend/api/stations/${encodedId}/fill-sessions?limit=10&from=${periodDate(period).from}&to=${periodDate(period).to}`:"";const [detailResponse,viewResponse,historyResponse]=await Promise.all([authenticatedFetch(`/api/backend/api/stations/${encodedId}`,{cache:"no-store"}),viewUrl?authenticatedFetch(viewUrl,{cache:"no-store"}):Promise.resolve(null),historyUrl?authenticatedFetch(historyUrl,{cache:"no-store"}):Promise.resolve(null)]);if(!detailResponse.ok)throw new Error(`Station API returned ${detailResponse.status}`);const detail=asObject(await detailResponse.json());setStation(asObject(detail.station ?? detail));let section:JsonObject={};if(viewResponse){if(!viewResponse.ok)throw new Error(`Station ${endpoint} API returned ${viewResponse.status}`);section=asObject(await viewResponse.json());}if(historyResponse?.ok){const history=asObject(await historyResponse.json());section={...section,history:history.refills??history.fill_sessions??[]};}setData(section);if(view==="sensors"){setDevicesUpdatedAt(new Date().toISOString());setDevicesUpdateError("");}setName(String(pick(asObject(detail.station ?? detail),"name","station_name")??""));}catch(cause){setError(cause instanceof Error?cause.message:"Could not load station data.");}finally{setLoading(false);}},[id,view,period]);
  useEffect(()=>{void refresh();},[refresh]);
  useEffect(()=>{if(view!=="sensors")return;let active=true;let inFlight=false;const timer=window.setInterval(async()=>{if(inFlight)return;inFlight=true;try{const response=await authenticatedFetch(`/api/backend/api/devices?station_id=${encodeURIComponent(id)}`,{cache:"no-store"});if(!response.ok)throw new Error(`Devices API returned ${response.status}`);const result=asObject(await response.json());if(active){setData(previous=>({...previous,devices:Array.isArray(result.devices)?result.devices:[]}));setDevicesUpdatedAt(new Date().toISOString());setDevicesUpdateError("");}}catch(cause){if(active)setDevicesUpdateError(cause instanceof Error?cause.message:"Could not refresh devices.");}finally{inFlight=false;}},5000);return()=>{active=false;window.clearInterval(timer);};},[id,view]);
  function changeView(key:string){setView(key);window.history.pushState(null,"",key==="dashboard"?`/station/${id}`:`/station/${id}?view=${key}`);}
  async function saveName(){setSaving(true);setMessage("");try{const response=await authenticatedFetch(`/api/backend/api/stations/${encodeURIComponent(id)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})});if(!response.ok)throw new Error(`Save failed (${response.status})`);setMessage("Station name saved.");await refresh();}catch(cause){setMessage(cause instanceof Error?cause.message:"Could not save station name.");}finally{setSaving(false);}}
  const stationName=String(pick(station,"name","station_name")??name??`Station ${id}`);const location=pick(station,"location","address");
  return <main className="content"><div className="detail-breadcrumb"><Link href="/station">Station management</Link><ChevronRight size={12}/><span>{stationName}</span></div><PageHeading title={stationName} actions={<button className="btn" onClick={()=>void refresh()}><RefreshCw size={13}/> Refresh</button>}/>
    <div className="tabs">{tabs.map(([key,label])=><button key={key} className={`tab ${view===key?"active":""}`} onClick={()=>changeView(key)}>{label}</button>)}</div>
    {error&&<div className="panel" role="alert" style={{marginBottom:16,color:"#a23b38"}}>Could not load data: {error}</div>}{loading&&<div className="panel empty-state">Loading station data…</div>}
    {!loading&&view==="dashboard"&&<section className="panel"><div className="panel-title-row"><div><div className="panel-title">Station dashboard</div></div><select className="select-small" value={period} onChange={e=>setPeriod(e.target.value)}><option>Today</option><option>Last 7 days</option><option>Last 30 days</option></select></div><DataChart rows={Array.isArray(data.daily)?data.daily.map(asObject):[]} label="Station daily water usage"/>{Object.keys(asObject(data.station)).length>0&&<DataFields value={asObject(data.station)}/>}{Object.keys(asObject(data.current_state)).length>0&&<DataFields value={asObject(data.current_state)}/>}{Object.keys(asObject(data.usage)).length>0&&<DataFields value={asObject(data.usage)}/>}{Array.isArray(data.daily)&&data.daily.length>0&&<DataFields value={{daily:data.daily}}/>}</section>}
    {!loading&&view==="sensors"&&<><section className="panel"><div className="panel-title-row"><div><div className="panel-title">Registered devices</div></div><span className={`device-sync-pill ${devicesUpdateError?"error":""}`}><span/>{devicesUpdateError?"Update delayed":"Auto-updating"}</span></div>{devicesUpdateError&&<div className="device-sync-error" role="status">Latest update failed ({devicesUpdateError}); showing the last received list.</div>}<DeviceList value={data} updatedAt={devicesUpdatedAt}/></section><LatestSessionCount/></>}
    {!loading&&view==="tank"&&<section className="panel"><div className="panel-title-row"><div><div className="panel-title">Tank status</div></div><Droplet size={17}/></div><TankLevel data={data}/><DataFields value={data}/></section>}
    {!loading&&view==="analysis"&&<section className="panel"><div className="panel-title-row"><div><div className="panel-title">Water analysis</div></div><select className="select-small" value={period} onChange={e=>setPeriod(e.target.value)}><option>Today</option><option>Last 7 days</option><option>Last 30 days</option></select></div><DataChart rows={Array.isArray(data.daily)?data.daily.map(asObject):[]} label="Water usage"/><DataFields value={data}/></section>}
    {!loading&&view==="settings"&&<section className="panel"><div className="panel-title">Station settings</div><div className="settings-form"><div className="field"><label htmlFor="station-name">Station name</label><input id="station-name" value={name} onChange={e=>setName(e.target.value)}/></div><button className="btn btn-primary" disabled={saving||!name.trim()} onClick={()=>void saveName()}><Save size={13}/>{saving?"Saving…":"Save name"}</button></div><div className="device-info-grid" style={{marginTop:20}}><div><span>Location</span><strong>{String(location??"Not provided")}</strong></div><div><span>Power control</span><strong>Not supported by API</strong></div></div></section>}
    {!loading&&view==="alerts"&&<AlertManager stationId={id}/>}
    {!loading&&message&&<div className="table-bottom" role="status">{message}</div>}
    {!loading&&!error&&view!=="alerts"&&!Object.keys(data).length&&<div className="panel empty-state"><Activity size={20}/><div>No data returned for this section.</div></div>}
  </main>;
}

function periodDate(period:string){const end=new Date();const days=period==="Last 30 days"?29:period==="Last 7 days"?6:0;const start=new Date(end);start.setDate(start.getDate()-days);const local=(d:Date)=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Bangkok"}).format(d);return{from:local(start),to:local(end)};}
function fieldLabel(key:string){return ({dispenser_id:"Station ID",operation_status:"Operation status",remaining_water_ml:"Remaining water (mL)",tank_capacity_ml:"Tank capacity (mL)",water_updated_at:"Water level updated",last_seen_at:"Last seen",refilled_at:"Refilled at",added_volume_ml:"Added volume (mL)",started_at:"Started at",ended_at:"Ended at",volume_ml:"Volume (mL)",device_id:"Device ID",is_simulated:"Device type",sample_id:"Sample ID",measured_at:"Measured at",received_at:"Cloud received"} as Record<string,string>)[key]??key.replaceAll("_"," ");}
function fieldValue(key:string,value:unknown){if(value===null||value===undefined)return "Unknown";if(key.endsWith("_at")||key.includes("timestamp"))return formatDate(value);if(key==="is_simulated"&&typeof value==="boolean")return value?"Simulated":"Physical";if(key==="volume_ml"||key==="remaining_water_ml"||key==="tank_capacity_ml"||key==="added_volume_ml")return `${formatNumber(value,2)} mL`;if(key==="operation_status")return String(value).replaceAll("_"," ");if(typeof value==="boolean")return value?"Yes":"No";return typeof value==="number"?formatNumber(value,2):String(value);}
function DataFields({value}:{value:JsonObject}){const record=asObject(value.station??value);const entries=Object.entries(record).filter(([,v])=>v===null||["string","number","boolean"].includes(typeof v));const arrays=Object.entries(record).filter(([,v])=>Array.isArray(v)&&v.length>0) as [string,JsonObject[]][];if(!entries.length&&!arrays.length)return <div className="empty-state"><Gauge size={20}/><div>No values returned by the API.</div></div>;return <>{entries.length>0&&<div className="device-info-grid" style={{marginTop:22}}>{entries.map(([key,val])=><div key={key}><span>{fieldLabel(key)}</span><strong>{fieldValue(key,val)}</strong></div>)}</div>}{arrays.map(([key,rows])=><section className="panel" key={key} style={{marginTop:18}}><div className="panel-title">{fieldLabel(key)}</div><div className="table-wrap"><table><thead><tr>{Object.keys(asObject(rows[0])).map(column=><th key={column}>{fieldLabel(column)}</th>)}</tr></thead><tbody>{rows.slice(0,10).map((row,index)=><tr key={index}>{Object.entries(asObject(rows[0])).map(([column])=><td key={column}>{fieldValue(column,row[column])}</td>)}</tr>)}</tbody></table></div></section>)}</>;}
function DeviceList({value,updatedAt}:{value:JsonObject;updatedAt:string}){const devices=Array.isArray(value.devices)?value.devices.map(asObject):[];if(!devices.length)return <div className="empty-state"><Radio size={18}/><div>No registered devices returned for this station.{updatedAt&&<small className="device-list-updated">Last checked {formatDateWithSeconds(updatedAt)}</small>}</div></div>;return <div className="device-list">{devices.map((device,index)=>{const id=String(device.device_id??`device-${index+1}`);const role=String(device.role??"Unknown role").toUpperCase();const type=device.is_simulated===true?"Simulated":device.is_simulated===false?"Physical":"Type unknown";const received=device.latest_received_at??device.last_seen_at;return <article className="device-row" key={id}><span className="device-row-icon"><Radio size={15}/></span><div className="device-row-main"><strong>{id}</strong><span>{role} · {type}</span></div><div className="device-row-meta"><span>Latest sample</span><strong>{device.latest_sample_id==null?"No sample":String(device.latest_sample_id)}</strong></div><div className="device-row-meta"><span>Last received</span><strong>{received?formatDateWithSeconds(received):"Not reported"}</strong></div></article>;})}<div className="device-list-updated">List checked {updatedAt?formatDateWithSeconds(updatedAt):"just now"}</div></div>;}
function LatestSessionCount(){
  const [massRaw,setMassRaw]=useState<number|string|null>(null);
  const [sampleId,setSampleId]=useState("");
  const [receivedAt,setReceivedAt]=useState("");
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    let inFlight=false;
    const refresh=async()=>{
      if(inFlight)return;
      inFlight=true;
      try{
        const response=await authenticatedFetch("/api/backend/api/telemetry?device_id=AWS01&limit=1",{cache:"no-store"});
        if(!response.ok)throw new Error(`Telemetry API returned ${response.status}`);
        const result=asObject(await response.json());
        const samples=Array.isArray(result.samples)?result.samples:[];
        const payload=asObject(samples.length?asObject(samples[0]).raw_payload:null);
        const readings=asObject(payload.readings);
        if(active){
          const value=readings.mass_raw;
          setMassRaw(typeof value==="number"||typeof value==="string"?value:null);
          setSampleId(samples.length?String(asObject(samples[0]).sample_id??""):"");
          setReceivedAt(samples.length?String(asObject(samples[0]).received_at??""):"");
          setError("");
          setLoading(false);
        }
      }catch(cause){
        if(active){setError(cause instanceof Error?cause.message:"Could not load session count.");setLoading(false);}
      }finally{inFlight=false;}
    };
    void refresh();
    const timer=window.setInterval(()=>void refresh(),5000);
    return()=>{active=false;window.clearInterval(timer);};
  },[]);
  return <section className="panel session-count-panel" aria-live="polite"><div className="session-count-icon"><Droplet size={17}/></div><div className="session-count-copy"><strong>Bottles in this session</strong>{sampleId&&<small>Sample {sampleId}{receivedAt?` · ${formatDateWithSeconds(receivedAt)}`:""}</small>}</div><div className="session-count-value"><strong>{loading?"…":massRaw===null?"—":formatNumber(massRaw)}</strong><span>bottles</span></div>{error&&<div className="session-count-error">Update failed: {error}</div>}</section>;
}
function TankLevel({data}:{data:JsonObject}){const remaining=asNumber(data.remaining_water_ml);const capacity=asNumber(data.tank_capacity_ml);if(remaining===null||capacity===null||capacity<=0)return null;const percentage=Math.min(100,Math.max(0,remaining/capacity*100));return <div className="tank-api-summary" style={{marginTop:22}}><div className="panel-title-row"><strong>{formatNumber(remaining,0)} mL</strong><span>{formatNumber(percentage,1)}%</span></div><div className="level-track"><div className="level-fill" style={{width:`${percentage}%`}}/></div><div className="panel-caption">of {formatNumber(capacity,0)} mL capacity</div></div>;}


