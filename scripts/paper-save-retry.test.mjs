import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read=path=>readFile(new URL("../"+path,import.meta.url),"utf8");

test("cloud paper creation checks only owned references and never merges a conflict", async()=>{
  const api=await read("app/api/cloud/bets/route.js");
  const post=api.slice(api.indexOf("export async function POST"),api.indexOf("export async function PATCH"));
  assert.match(post,/\.select\("client_ref"\)\s+\.eq\("user_id", auth\.user\.id\)\s+\.in\("client_ref"/);
  assert.match(post,/if \(!pending\.length\) return jsonResponse/);
  assert.match(post,/validatePaperLimits\(auth, pending, requestId\)/);
  assert.match(post,/\.upsert\(pending, \{ onConflict: "user_id,client_ref", ignoreDuplicates: true \}\)/);
});

test("the verified audit path only updates just-created unchanged open rows",async()=>{
  const api=await read("app/api/cloud/bets/audited/route.js");
  assert.match(api,/\.filter\(item => !skipped\.has\(item\.clientRef\)\)/);
  assert.match(api,/\.eq\("id", row\.id\)\s+\.eq\("user_id", auth\.user\.id\)\s+\.eq\("status", "open"\)\s+\.eq\("updated_at", row\.updated_at\)/);
});
