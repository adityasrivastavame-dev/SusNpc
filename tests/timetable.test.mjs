import test from "node:test";
import assert from "node:assert/strict";
import { departures, imperiaTime } from "../js/timetable.mjs";

const data = {a:{12:{wd:["08:00","09:15"],sat:["09:00"]}},b:{12:{sat:["08:02","09:00"]}}};
test("Imperia follows Italian winter and summer time", () => {
  assert.deepEqual(imperiaTime(new Date("2026-12-27T23:15Z")), {day:1,mins:15,text:"00:15"});
  assert.equal(imperiaTime(new Date("2026-07-07T12:15Z")).text,"14:15");
});
test("Sunday does not inherit weekday times", () => {
  const [next] = departures(data,"a","12",1,{day:0,mins:0});
  assert.deepEqual(next,{time:"08:00",dayLabel:"Tomorrow",diffMins:1920});
});
test("After Saturday's final departure show Monday", () => {
  const [next] = departures(data,"a","12",1,{day:6,mins:541});
  assert.equal(next.dayLabel,"Mon");
  assert.equal(next.diffMins,2819);
});
test("Merge nearby platforms, keep the current minute and deduplicate departures", () => {
  const times = departures(data,["a","b"],"12",2,{day:6,mins:482});
  assert.deepEqual(times.map(t=>t.diffMins),[0,58]);
});
test("Unknown routes return no departure", () => {
  assert.deepEqual(departures(data,"a","99"),[]);
});
