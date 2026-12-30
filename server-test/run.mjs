// Runs the connector and the process on a running Camunda (http://localhost:8080).
// Default: against a stand-in for the Automatio API. With LIVE=1: against the real API, for a few credits; the
// connector runtime then needs the secrets AUTOMATIO_API_KEY (tasks) and AUTOMATIO_DATA_KEY (web tools).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { serviceTask } from "../scripts/build.mjs";

const live = process.env.LIVE === "1";
const CAMUNDA = `${process.env.CAMUNDA_URL ?? "http://localhost:8080"}/v2`;
const API = "https://automatio.ai/api/v1";
const seen = [];

const mock = createServer(async (request, response) => {
  let raw = "";
  for await (const part of request) raw += part;
  const path = request.url.replace("/api/v1", "");
  const body = raw ? JSON.parse(raw) : undefined;
  const before = seen.filter((s) => s.path === path).length;
  seen.push({ path, method: request.method, body, key: request.headers.authorization });
  const send = (status, value) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (path === "/agent") {
    return before === 0 ? send(503, {}) : send(202, { jobId: "job-1", status: "running" });
  }
  if (path === "/agent/job-1") {
    return send(200, before === 0 ? { status: "running" } : { status: "completed", result: "Hello.", creditsSpent: 2 });
  }
  if (path === "/tools/web_search") {
    return send(200, { success: true, data: { results: [{ title: "T", url: "https://example.com" }] } });
  }
  if (path === "/tools/web_read_url") {
    return body.url.endsWith("/refused")
      ? send(402, { error: "The key has no credits left." })
      : send(200, { success: true, data: { title: "Example Domain", content: "# Example" } });
  }
  return send(200, { success: true, data: { screenshotUrl: "https://example.com/a.png", expiresAt: "2027-01-01T00:00:00Z" } });
});

const flow = (kind, id) => `      <bpmn:${kind}>${id}</bpmn:${kind}>`;
/** One service task between a start and an end event. */
function single(id, operation, values) {
  const key = live ? { apiKey: "{{secrets.AUTOMATIO_DATA_KEY}}" } : {};
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" id="d" targetNamespace="t">
  <bpmn:process id="${id}" isExecutable="true">
    <bpmn:startEvent id="s">${flow("outgoing", "f1")}</bpmn:startEvent>
${serviceTask("t", operation, operation, { ...key, ...values, retryBackoff: "PT1S", flows: flow("incoming", "f1") + flow("outgoing", "f2") })}
    <bpmn:endEvent id="e">${flow("incoming", "f2")}</bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="s" targetRef="t" /><bpmn:sequenceFlow id="f2" sourceRef="t" targetRef="e" />
  </bpmn:process>
</bpmn:definitions>`;
}

async function api(path, body) {
  const form = body instanceof FormData;
  const response = await fetch(CAMUNDA + path, {
    method: body ? "POST" : "GET",
    headers: body && !form ? { "content-type": "application/json" } : {},
    body: form ? body : body && JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 800)}`);
  return JSON.parse(text);
}

async function deploy(name, xml) {
  const form = new FormData();
  form.append("resources", new Blob([live ? xml : xml.replaceAll(API, `http://localhost:${mock.address().port}/api/v1`)]), `${name}.bpmn`);
  await api("/deployments", form);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function run(id, variables = {}, expected = "COMPLETED") {
  const { processInstanceKey } = await api("/process-instances", { processDefinitionId: id, variables });
  const filter = { processInstanceKey };
  for (let i = 0; i < 180; i++) {
    await pause(2000);
    const { items } = await api("/process-instances/search", { filter });
    const [instance] = items;
    if (instance?.hasIncident) {
      const incidents = await api("/incidents/search", { filter });
      if (expected === "INCIDENT") return incidents.items[0].errorMessage;
      throw new Error(`${id}: ${incidents.items[0]?.errorMessage}`);
    }
    if (instance?.state === expected) {
      const found = await api("/variables/search", { filter, page: { limit: 100 } });
      return Object.fromEntries(found.items.filter((v) => v.scopeKey === processInstanceKey).map((v) => [v.name, v.value]));
    }
  }
  throw new Error(`${id} did not end`);
}

for (let i = 0; ; i++) {
  if (await api("/topology").then(() => true, () => false)) break;
  if (i === 60) throw new Error("Camunda does not answer");
  await pause(2000);
}
await new Promise((resolve) => mock.listen(0, resolve));
try {
  await deploy("task", readFileSync(new URL("../bpmn/automatio-run-task-and-wait.bpmn", import.meta.url), "utf8"));
  await deploy("read", single("read", "readPage", { url: "https://example.com" }));
  await deploy("search", single("search", "searchWeb", { query: "Camunda BPMN", country: "de" }));
  await deploy("shot", single("shot", "screenshot", { url: "https://example.com", fullPage: true }));

  const read = await run("read");
  console.log("Read a page:", read.pageTitle);
  assert.match(read.pageTitle, /Example Domain/);
  const search = await run("search");
  console.log("Search the web:", search.searchResults.slice(0, 160));
  assert.match(search.searchResults, /https?:/);
  const shot = await run("shot");
  console.log("Take a screenshot:", shot.screenshotUrl.slice(0, 40), shot.screenshotExpiresAt);
  assert.match(shot.screenshotUrl, /https:/);
  const task = await run("automatio-run-task-and-wait", { goal: "Answer with one word: hello." });
  console.log("Run a task and wait:", task.automatioStatus, task.automatioResult, task.automatioCredits);
  assert.equal(task.automatioStatus, '"completed"');

  if (!live) {
    const starts = seen.filter((s) => s.path === "/agent");
    assert.equal(starts.length, 2, "the 503 was retried once");
    assert.match(starts[0].body.idempotencyKey, /^camunda-[0-9a-f-]{36}$/);
    assert.equal(starts[0].body.idempotencyKey, starts[1].body.idempotencyKey);
    assert.deepEqual(Object.keys(starts[0].body).sort(), ["goal", "idempotencyKey"]);
    assert.ok(seen.every((s) => s.key === "Bearer stand-in-key"), "the secret is used");
    assert.deepEqual(seen.find((s) => s.path === "/tools/web_search").body, { query: "Camunda BPMN", country: "de" });
    assert.deepEqual(seen.find((s) => s.path === "/tools/web_screenshot").body, { url: "https://example.com", device: "desktop", fullPage: true });
    await deploy("refused", single("refused", "readPage", { url: "https://example.com/refused" }));
    const message = await run("refused", {}, "INCIDENT");
    console.log("A refusal:", message);
    assert.match(message, /no credits left/);
    assert.equal(seen.filter((s) => s.body?.url?.endsWith("/refused")).length, 1, "a refusal is not retried");
  }
  console.log("All good.");
} finally {
  mock.close();
}
