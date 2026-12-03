'use client';
import {useEffect,useState} from 'react';
import {valueRange} from '@/lib/data/value-filter';

export type ValueFilterSelection={minValue:string;maxValue:string;includeUnknown:boolean};
export const EMPTY_VALUE_FILTER:ValueFilterSelection={minValue:'',maxValue:'',includeUnknown:false};
export default function ValueFilter({value,onChange,context='opportunity'}:{value:ValueFilterSelection;onChange:(value:ValueFilterSelection)=>void;context?:'opportunity'|'market'}){
 const[draft,setDraft]=useState(value),[error,setError]=useState('');
 useEffect(()=>{setDraft(value);setError('');},[value]);
 function apply(next:ValueFilterSelection){
   const clean={...next,minValue:next.minValue.replace(/\s/g,''),maxValue:next.maxValue.replace(/\s/g,'')};
   try{valueRange(clean);setError('');setDraft(clean);onChange(clean);}catch(e){setError(e instanceof Error?e.message:'Ange ett giltigt värdeintervall.');}
 }
 return <form className="value-filter" onSubmit={e=>{e.preventDefault();apply(draft);}}>
   <fieldset><legend>{context==='market'?'Affärsvärde i källan':'Uppskattat affärsvärde'}</legend><p className="fine">{context==='market'?'Kronor (SEK). Se beloppstyp och omfattning på varje post.':'Kronor (SEK), för hela upphandlingen.'}</p>
   <div className="value-range-inputs"><label className="field-label"><span>Från, kr</span><input inputMode="decimal" value={draft.minValue} onChange={e=>setDraft(p=>({...p,minValue:e.target.value}))} placeholder="Inget min" maxLength={20}/></label><label className="field-label"><span>Till, kr</span><input inputMode="decimal" value={draft.maxValue} onChange={e=>setDraft(p=>({...p,maxValue:e.target.value}))} placeholder="Inget max" maxLength={20}/></label></div>
   <div className="value-presets" aria-label="Vanliga värdeintervall">{[['','1000000','Upp till 1 mn'],['1000000','5000000','1–5 mn'],['5000000','20000000','5–20 mn'],['20000000','','20 mn+']].map(([min,max,label])=><button type="button" className={value.minValue===min&&value.maxValue===max?'selected':''} key={label} onClick={()=>apply({...draft,minValue:min,maxValue:max})}>{label}</button>)}</div>
   <label className="checkbox-label"><input type="checkbox" checked={draft.includeUnknown} onChange={e=>setDraft(p=>({...p,includeUnknown:e.target.checked}))}/><span>{context==='market'?'Visa även poster utan känt SEK-belopp':'Visa även annonser utan angivet belopp'}</span></label>
   {error&&<p className="field-error" role="alert">{error}</p>}
   <button className="button secondary small value-apply" type="submit">Filtrera värde</button>
   {(value.minValue||value.maxValue)&&<button type="button" className="text-button clear-value" onClick={()=>apply({...EMPTY_VALUE_FILTER,includeUnknown:value.includeUnknown})}>Rensa värdeintervall</button>}
   <p className="fine">Belopp i annan valuta jämförs inte med SEK.</p></fieldset>
 </form>;
}
