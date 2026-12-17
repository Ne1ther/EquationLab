import assert from 'node:assert/strict';
import test from 'node:test';
import {outlineLetterClearance,outlineRightBelow} from '../src/outline-clearance.mjs';

const probe={path:'M1 0H3V1H1Z',left:1,right:3};

test('Sparse outlines preserve negative strips, empty bands and detached components',()=>{
 const base={
  path:'M0 -130H9.5V-128H0Z M2 126H30.123456789V128H2Z M0 1000000000H80V1000000002H0Z',
  left:0,right:80
 };
 assert.equal(outlineRightBelow(base,-130),9.5);
 assert.equal(outlineRightBelow(base,125),9.5);
 assert.equal(outlineRightBelow(base,126),30.123456789);
 assert.equal(outlineRightBelow(base,1e9),80);
 assert.equal(outlineLetterClearance(base,probe,5),0,'no collision across the gap');
 assert.equal(outlineLetterClearance(base,probe,5,.5,-128.5),7);
 assert.equal(outlineLetterClearance(base,probe,5,.5,125),0);
 assert.equal(outlineLetterClearance(base,probe,5,.5,125.5),30.123456789-.5+3-5);
 assert.equal(outlineLetterClearance(base,probe,5,1,128),30.123456789-1+3-5);
 assert.equal(outlineLetterClearance(base,probe,5,1,1e9),77);
});

test('Pathological contours use conservative bounds without indexing unbounded strips',()=>{
 for(const path of ['M0 0H4V1Z M0 -1e12V1e12H20Z','M0 1e25H20Z','M0 0']){
  const base={path,left:0,right:20};
  assert.equal(outlineRightBelow(base,0),20);
  assert.equal(outlineLetterClearance(base,probe,5),17);
 }
 assert.equal(outlineLetterClearance(probe,probe,1,1,1e25),4);
});
