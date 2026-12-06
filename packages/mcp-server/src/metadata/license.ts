import { createRequire } from "node:module";
import type { DatasetLicense } from "./types.js";
const require=createRequire(import.meta.url);
const ids: string[]=require("spdx-license-ids");
const exact=new Map(ids.map(id=>[id.toLowerCase(),id]));
const aliases:Record<string,string>={"cc0":"CC0-1.0","public-domain":"CC0-1.0","odc-by":"ODC-By-1.0","odbl":"ODbL-1.0","pddl":"PDDL-1.0","apache":"Apache-2.0","bsd":"BSD-3-Clause","gpl":"GPL-3.0-only","gpl-3.0":"GPL-3.0-only","gpl-2.0":"GPL-2.0-only","agpl-3.0":"AGPL-3.0-only","lgpl-3.0":"LGPL-3.0-only","lgpl-2.1":"LGPL-2.1-only","unlicense":"Unlicense"};
export function categorizeLicense(input:unknown,url?:string):DatasetLicense {
    const value=Array.isArray(input)?input[0]:input;
    const raw=typeof value==="string"?value.trim():"";
    const id=exact.get(raw.toLowerCase())||aliases[raw.toLowerCase()];
    if(!id)return {id:"unknown",name:raw||undefined,category:"unknown",url,usage_restrictions:[],warnings:["License unknown; inspect the dataset card before reuse."]};
    const noncommercial=/^CC-BY-NC(?:-|$)/i.test(id), noDerivatives=/^CC-BY-(?:NC-)?ND-/i.test(id);
    return {id,category:noncommercial||noDerivatives?"restricted":"safe",commercial_use:!noncommercial,url,
        usage_restrictions:[...(noncommercial?["non-commercial" as const]:[]),...(noDerivatives?["no-derivatives" as const]:[])],
        warnings:/^(?:A?GPL|LGPL)-/i.test(id)?["Copyleft obligations apply; commercial use is not prohibited by this license."]:[]};
}
export function isPermissiveLicense(input:unknown):boolean {const license=categorizeLicense(input);return /^(?:MIT|Apache-2\.0|BSD-[23]-Clause|CC0-1\.0|Unlicense|CC-BY-4\.0|ODC-By-1\.0|PDDL-1\.0)$/.test(license.id);}
