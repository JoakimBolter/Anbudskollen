import type { BusinessProfile, Opportunity } from './types';

export const CATEGORIES = [
  ['72', 'Alla IT-tjänster'], ['721', 'IT- och maskinvarukonsulter'],
  ['722', 'Systemutveckling & programvarukonsulter'], ['723', 'Datatjänster'],
  ['724', 'Internet & webbtjänster'], ['725', 'Drift & databehandling'],
  ['726', 'Support & rådgivning'], ['727', 'Datanät & kommunikation'],
  ['729', 'Säkerhetskopiering & konvertering'],
] as const;
export const REGIONS = [
  ['', 'Hela Sverige'], ['SE110','Stockholm'], ['SE121','Uppsala'], ['SE122','Södermanland'],
  ['SE123','Östergötland'], ['SE124','Örebro'], ['SE125','Västmanland'], ['SE211','Jönköping'],
  ['SE212','Kronoberg'], ['SE213','Kalmar'], ['SE214','Gotland'], ['SE221','Blekinge'],
  ['SE224','Skåne'], ['SE231','Halland'], ['SE232','Västra Götaland'], ['SE311','Värmland'],
  ['SE312','Dalarna'], ['SE313','Gävleborg'], ['SE321','Västernorrland'], ['SE322','Jämtland'],
  ['SE331','Västerbotten'], ['SE332','Norrbotten'],
] as const;
export const number = (value: number) => new Intl.NumberFormat('sv-SE').format(value);
export const date = (value?: string | null, long = false) => {
  if (!value) return 'Ej angivet';
  const d = new Date(value.slice(0, 10) + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) ? 'Ej angivet' : d.toLocaleDateString('sv-SE', long ? {day:'numeric', month:'long', year:'numeric'} : {day:'numeric',month:'short',year:'numeric'});
};
export const money = (value: number | null, currency='SEK') => {
  if (value === null || !Number.isFinite(value)) return 'Ej angivet';
  currency = currency || 'valuta saknas';
  if (value >= 1e9) return `${new Intl.NumberFormat('sv-SE',{maximumFractionDigits:1}).format(value/1e9)} md ${currency === 'SEK' ? 'kr' : currency}`;
  if (value >= 1e6) return `${new Intl.NumberFormat('sv-SE',{maximumFractionDigits:1}).format(value/1e6)} mn ${currency === 'SEK' ? 'kr' : currency}`;
  return `${number(value)} ${currency === 'SEK' ? 'kr' : currency}`;
};
export const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export const daysLeft = (value?: string | null) => value ? Math.ceil((Date.parse(value.slice(0,10)+'T12:00:00Z')-Date.parse(today()+'T12:00:00Z'))/86400000) : null;
export const category = (cpv: string) => CATEGORIES.find(([id]) => id.length > 2 && cpv.startsWith(id))?.[1] || 'IT-tjänster & konsulter';
export const safeUrl = (value: string) => {
  try {
    const u = new URL(value);
    if (!['https:', 'http:'].includes(u.protocol)) return '#';
    const uhmDatasets = ['582c2145-af7d-4eb5-a02d-dffd60585ff0', '14137f50-c74a-4502-8814-75bf1dbe2a04', 'a616c14a-3068-407f-a591-f1e2f142e1d2'];
    const dataset = u.pathname.match(/^\/rowstore\/dataset\/([^/]+)\/json$/)?.[1];
    if (u.origin === 'https://catalog.upphandlingsmyndigheten.se' && !u.username && !u.password && !u.port && !u.hash && dataset && uhmDatasets.includes(dataset)) {
      return '/kallunderlag?' + new URLSearchParams({ source: u.toString() });
    }
    return u.toString();
  } catch { return '#'; }
};
export const emptyProfile: BusinessProfile = {name:'', keywords:'',cpvs:['72'],minimumDays:14,region:''};

/** Use only the categories exposed by the profile; "all" is always exclusive. */
export function normalizeCompetenceAreas(value: unknown): string[] {
  if (!Array.isArray(value)) return ['72'];
  const allowed = new Set<string>(CATEGORIES.map(([id]) => id));
  const selected = new Set(value.filter((id): id is string => typeof id === 'string' && allowed.has(id)));
  if (!selected.size || selected.has('72')) return ['72'];
  return CATEGORIES.map(([id]) => id).filter(id => selected.has(id));
}

/** Migrate v1's single cpv without losing existing browser-local profiles. */
export function normalizeBusinessProfile(value: unknown): BusinessProfile {
  const input = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const cpvInput = Array.isArray(input.cpvs) ? input.cpvs
    : typeof input.cpv === 'string' ? [input.cpv] : ['72'];
  const days = typeof input.minimumDays === 'number' || typeof input.minimumDays === 'string' && input.minimumDays.trim()
    ? Number(input.minimumDays) : NaN;
  const region = typeof input.region === 'string' ? input.region : '';
  return {
    name: typeof input.name === 'string' ? input.name.replace(/\u0000/g, '').trim().slice(0, 70) : '',
    keywords: typeof input.keywords === 'string' ? input.keywords.replace(/\u0000/g, '').slice(0, 800) : '',
    cpvs: normalizeCompetenceAreas(cpvInput),
    minimumDays: Number.isFinite(days) ? Math.min(120, Math.max(1, Math.round(days))) : 14,
    region: REGIONS.some(([id]) => id === region) ? region : '',
  };
}

export function profileMatch(item: Opportunity, profile: BusinessProfile) {
  const parts: {label:string;matched:boolean}[]=[];
  const terms=profile.keywords.split(/[,;\n]/).map(s=>s.trim().toLocaleLowerCase('sv-SE')).filter(Boolean);
  const hay=[item.title,item.description].join(' ').toLocaleLowerCase('sv-SE');
  if(terms.length) parts.push({label:`Sökord: ${terms.join(', ')}`,matched:terms.some(t=>hay.includes(t))});
  const selectedAreas = normalizeCompetenceAreas(profile.cpvs);
  if (!selectedAreas.includes('72')) {
    const matches = selectedAreas.filter(prefix => item.cpv.some(code => code.startsWith(prefix)));
    const selectedNames = selectedAreas.map(category).join(', ');
    const matchNames = matches.map(category).join(', ');
    parts.push({
      label: `Kompetensområden: ${selectedNames}${matches.length && selectedAreas.length > 1 ? ` · träff: ${matchNames}` : ''}`,
      matched: matches.length > 0,
    });
  }
  if(profile.region) parts.push({label:REGIONS.find(([id])=>id===profile.region)?.[1]||profile.region,matched:item.nuts.includes(profile.region)});
  return {score:parts.length?Math.round(parts.filter(p=>p.matched).length/parts.length*100):null,parts};
}
export function exportCsv(filename:string, headers:string[], rows:unknown[][]) {
  const cell=(value:unknown)=>{let s=String(value??'');if(s.startsWith('https://catalog.upphandlingsmyndigheten.se/rowstore/')){const readable=safeUrl(s);if(readable.startsWith('/kallunderlag?'))s=new URL(readable,window.location.origin).href;}if(/^(?:\s*[=+@-]|[\t\r\n])/.test(s)) s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  const body='\uFEFF'+[headers,...rows].map(row=>row.map(cell).join(';')).join('\r\n');
  const url=URL.createObjectURL(new Blob([body],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
