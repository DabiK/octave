import test from 'node:test';
import assert from 'node:assert/strict';
import {quote} from '../src/index.mjs';
test('legacy rate boundaries',()=>{
 assert.equal(quote(1,'domestic'),425);assert.equal(quote(500,'domestic'),425);assert.equal(quote(501,'domestic'),500);
 assert.equal(quote(1000,'international'),1300);
 for(const weight of [0,-1,1.5,NaN,30001,'2']) assert.throws(()=>quote(weight,'domestic'),RangeError);
 assert.throws(()=>quote(2,'unknown'),RangeError);
});
