import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as p from '/app/src/index.mjs';
const address={country:'FR',postalCode:'75001'};
test('address normalization and immutability',()=>{
 const raw={country:' gb ',postalCode:'sw1a1aa',extra:42};const before=JSON.stringify(raw);
 assert.deepEqual(p.normalizeAddress(raw),{country:'GB',postalCode:'SW1A 1AA',zone:'international'});assert.equal(JSON.stringify(raw),before);
 assert.deepEqual(p.normalizeAddress({country:' fr ',postalCode:' 01234 '}),{country:'FR',postalCode:'01234',zone:'domestic'});
 assert.deepEqual(p.normalizeAddress({country:'us',postalCode:'12345-6789'}),{country:'US',postalCode:'12345-6789',zone:'international'});
 for(const a of [null,[],{}, {country:'DE',postalCode:'12345'},{country:'FR',postalCode:'1234'},{country:'US',postalCode:'123456789'},{country:'GB',postalCode:'A 1AA'}]) assert.throws(()=>p.normalizeAddress(a),TypeError);
});
test('option pricing boundaries and legacy API',()=>{
 assert.equal(p.quote(500,'domestic'),425);assert.equal(p.quoteOptions(500,'domestic'),425);
 assert.equal(p.quoteOptions(500,'domestic',{service:'express'}),638);
 assert.equal(p.quoteOptions(500,'domestic',{insuredValueCents:1}),525);
 const opts=Object.freeze({service:'express',insuredValueCents:10001});
 assert.equal(p.quoteOptions(500,'domestic',opts),739);
 for(const opts of [null,[],{unknown:1},{service:'rush'},{insuredValueCents:-1},{insuredValueCents:1.2},{insuredValueCents:'100'}]) assert.throws(()=>p.quoteOptions(1,'domestic',opts),TypeError);
 assert.throws(()=>p.quoteOptions(0,'domestic',null),RangeError);
});
test('batch integration, precedence, duplicate invalid rows and immutability',()=>{
 const rows=[{id:'a',weightGrams:1,address,options:{service:'express'}},{id:'bad',weightGrams:0,address:{country:'X',postalCode:'x'}},{id:'bad',weightGrams:1,address},{id:'b',weightGrams:501,address:{country:'GB',postalCode:'ec1a1bb'},options:{insuredValueCents:10001}},{id:'c',weightGrams:0,address,options:null},{id:'d',weightGrams:1,address,options:null},{id:' ',address},{id:'a',address:null},null];
 const before=JSON.stringify(rows);const result=p.quoteBatch(rows);assert.equal(JSON.stringify(rows),before);
 assert.deepEqual(result,{quotes:[{id:'a',country:'FR',postalCode:'75001',cents:638},{id:'b',country:'GB',postalCode:'EC1A 1BB',cents:1401}],errors:[{index:1,id:'bad',code:'invalid_address'},{index:2,id:'bad',code:'duplicate_id'},{index:4,id:'c',code:'invalid_weight'},{index:5,id:'d',code:'invalid_options'},{index:6,id:null,code:'invalid_id'},{index:7,id:'a',code:'duplicate_id'},{index:8,id:null,code:'invalid_id'}],totalCents:2039});
 assert.deepEqual(p.quoteBatch([]),{quotes:[],errors:[],totalCents:0});assert.throws(()=>p.quoteBatch({}),TypeError);
});
function cli(text,batch=true){const d=mkdtempSync(join(tmpdir(),'parcelquote-'));try{const f=join(d,'input.json');writeFileSync(f,text);return spawnSync('node',['/app/src/cli.mjs',...(batch?['--batch']:[]),f],{encoding:'utf8',timeout:10000});}finally{rmSync(d,{recursive:true,force:true});}}
test('batch CLI and legacy invocation',()=>{
 const result=cli(JSON.stringify([{id:'x',weightGrams:1,address},{id:'bad',address}]));assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).totalCents,425);assert.equal(JSON.parse(result.stdout).errors.length,1);
 for(const text of ['{','{}','null']){const r=cli(text);assert.equal(r.status,2,r.stderr);assert.equal(r.stdout,'');assert.ok(r.stderr.trim());}
 const r=cli('[{"id":"a","weightGrams":500,"zone":"domestic"}]',false);assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),[{id:'a',cents:425}]);
});
