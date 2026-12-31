import type {CitationGroup} from "#core/pandoc/citations.ts";
export function groupLabel(group:CitationGroup){
return `[${group.map(item=>`${item.citationPrefix.some(x=>x.t==="Image")?"![[image]] ":""}@${item.citationId}${item.citationSuffix.map(x=>x.t==="Str"?x.c:" ").join("")}`).join("; ")}]`;
}
