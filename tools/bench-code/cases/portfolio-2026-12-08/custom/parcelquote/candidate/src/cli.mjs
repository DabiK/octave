import {readFileSync} from 'node:fs';
import {quote} from './index.mjs';
const rows=JSON.parse(readFileSync(process.argv[2], 'utf8'));
console.log(JSON.stringify(rows.map(row=>({id:row.id,cents:quote(row.weightGrams,row.zone)}))));
