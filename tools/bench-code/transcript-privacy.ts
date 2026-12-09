/** Strip private reasoning text while retaining usage counters and public tool/answer records. */
export function publicTranscript(raw:string,format:'json'|'jsonl') {
  let omittedBlocks=0,omittedFields=0,omittedUnparsed=0;
  const omitTypes=new Set(['thinking','reasoning','redacted_thinking']);
  const visit=(value:unknown):unknown=>{
    if(Array.isArray(value)) return value.filter(item=>{
      if(item && typeof item==='object' && omitTypes.has(String((item as Record<string,unknown>).type))) {omittedBlocks++;return false;}
      return true;
    }).map(visit);
    if(value && typeof value==='object') {
      const row=value as Record<string,unknown>;
      if(omitTypes.has(String(row.type))) {
        omittedBlocks++;
        return {type:row.type,omitted:'private-reasoning-text',id:row.id??null};
      }
      return Object.fromEntries(Object.entries(row).filter(([key,item])=>{
        const remove=['thinking','thinkingSignature','thoughtSignature','reasoning_content','encrypted_content','signature'].includes(key)
          || (key==='reasoning' && typeof item==='string');
        if(remove) omittedFields++;return !remove;
      }).map(([key,item])=>[key,visit(item)]));
    }
    return value;
  };
  const convert=(line:string)=>{try{return JSON.stringify(visit(JSON.parse(line)));}catch{omittedUnparsed++;return JSON.stringify({type:'unparsed_transcript_omitted',chars:line.length});}};
  const text=format==='json'?convert(raw):raw.split('\n').map(line=>line.trim()?convert(line):line).join('\n');
  return {text,omittedBlocks,omittedFields,omittedUnparsed};
}
