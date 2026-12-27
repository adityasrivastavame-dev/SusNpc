import { test } from "node:test";
import assert from "node:assert/strict";
import { passProgress, rewardSummary, decideReport } from "../js/rewards.mjs";

const pending = { id:"abc", busLine:"12", stopName:"Dante", members:["alice","bea"], status:"pending" };
const approved = {...pending, status:"approved"};
const rejected = {...pending, status:"rejected"};
const refs = {review:"review", audit:"log", ping:"alert"};

function transaction(record) {
  const writes = [];
  return {
    writes,
    async get() { return { data: () => record }; },
    update(path, data) { writes.push([path, data]); },
    set(path, data) { writes.push([path, data]); },
    delete(path) { writes.push([path, null]); }
  };
}

test("peer confirmation cannot release points", () => {
  for (const [uid, amount] of [["alice",10],["bea",2]]) {
    const summary = rewardSummary([pending],uid);
    assert.equal(summary.earned,0);
    assert.equal(summary.pending,amount);
    assert.equal(summary.approved,0);
  }
});

test("one receipt credits the reporter and each confirmer exactly once", () => {
  for (const [uid, amount] of [["alice",10],["bea",2],["other",0]]) {
    const summary = rewardSummary([approved,approved],uid);
    assert.equal(summary.earned,amount);
    assert.equal(summary.pending,0);
    assert.equal(summary.history.length, amount ? 1 : 0);
  }
});

test("decline releases no points and clears pending", () => {
  const summary = rewardSummary([rejected],"alice");
  assert.equal(summary.earned + summary.pending,0);
  assert.match(summary.history[0].status,/Declined/);
});

test("rank boundaries and maximum", () => {
  assert.equal(passProgress(0).rank.name,"Rider");
  assert.equal(passProgress(9).fraction,.9);
  assert.equal(passProgress(10).rank.name,"Regular");
  assert.equal(passProgress(15).fraction,.25);
  assert.equal(passProgress(30).rank.name,"Navigator");
  assert.equal(passProgress(60).rank.name,"Conductor");
  assert.equal(passProgress(100).rank.name,"Riviera legend");
  assert.equal(passProgress(200).fraction,1);
});

test("neither reporter nor confirmer may decide their own case", async () => {
  for (const uid of ["alice","bea",null]) {
    const tx = transaction(pending);
    await assert.rejects(decideReport(tx,refs,uid,"approved",123));
    assert.deepEqual(tx.writes,[]);
  }
});

test("approval creates an audit entry and does not change the live alert", async () => {
  const tx = transaction(pending);
  await decideReport(tx,refs,"admin","approved",123);
  assert.deepEqual(tx.writes,[
    ["review",{status:"approved",reviewedAt:123}],
    ["log",{reviewer:"admin",status:"approved",reviewedAt:123}]
  ]);
});

test("decline removes the alert in the same transaction", async () => {
  const tx = transaction(pending);
  await decideReport(tx,refs,"admin","rejected",123);
  assert.deepEqual(tx.writes.at(-1),["alert",null]);
  assert.equal(tx.writes[0][1].status,"rejected");
});

test("retries after a conflicting decision, missing reports and invalid actions fail closed", async () => {
  for (const [row, status] of [[approved,"approved"],[rejected,"approved"],[approved,"rejected"],
    [undefined,"approved"],[pending,"award"]]) {
    const tx = transaction(row);
    await assert.rejects(decideReport(tx,refs,"admin",status,123));
    assert.deepEqual(tx.writes,[]);
  }
});
