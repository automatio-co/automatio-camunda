import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateZeebe } from "@bpmn-io/element-templates-validator";
import { BpmnModdle } from "bpmn-moddle";
import { evaluate } from "feelin";
import zeebe from "zeebe-bpmn-moddle/resources/zeebe.json" with { type: "json" };

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const template = JSON.parse(read("../element-templates/automatio-connector.json"));
const process = read("../bpmn/automatio-run-task-and-wait.bpmn");
const operations = template.properties.find((p) => p.id === "operation").choices.map((c) => c.value);
const applies = (p, operation) => !p.condition || (p.condition.oneOf ?? [p.condition.equals]).includes(operation);
const value = (operation, name) =>
  template.properties.filter((p) => applies(p, operation) && (p.binding.name ?? p.binding.key) === name).map((p) => p.value);
const feel = (expression, context) => {
  const result = evaluate(expression.replace(/^=/, ""), { uuid: () => "u-1", ...context });
  return "value" in result ? result.value : result;
};

test("the template is valid for Camunda", () => {
  const { valid, errors } = validateZeebe(template);
  assert.ok(valid, JSON.stringify(errors, null, 2));
});

test("every operation has one method, one address and one result expression", () => {
  for (const operation of operations) {
    for (const name of ["method", "url", "resultExpression"]) {
      assert.equal(value(operation, name).length, 1, `${operation} ${name}`);
    }
    assert.match(value(operation, "url")[0], /^(="|)https:\/\/automatio\.ai\/api\/v1\//);
  }
});

test("empty optional fields are left out of the request", () => {
  const [body] = value("runTask", "body");
  const goal = { goal: "Hi", conversationId: null, model: "" };
  assert.deepEqual(feel(body, { automatio: goal }), { goal: "Hi", idempotencyKey: "camunda-u-1" });
  assert.deepEqual(feel(body, { automatio: { ...goal, model: "m", conversationId: "c" } }), {
    goal: "Hi", idempotencyKey: "camunda-u-1", conversationId: "c", model: "m",
  });
  assert.deepEqual(feel(value("searchWeb", "body")[0], { automatio: { query: "q", country: "de", language: null } }), {
    query: "q", country: "de",
  });
});

test("the key is a secret by default, never a value", () => {
  assert.equal(template.properties.find((p) => p.id === "apiKey").value, "{{secrets.AUTOMATIO_API_KEY}}");
  assert.doesNotMatch(JSON.stringify(template) + process, /aut_[A-Za-z0-9]{8}/);
});

test("the process is valid BPMN and uses the template", async () => {
  const { rootElement, warnings } = await new BpmnModdle({ zeebe }).fromXML(process);
  assert.deepEqual(warnings.map((w) => w.message), []);
  const elements = rootElement.rootElements.find((e) => e.$type === "bpmn:Process").flowElements;
  const tasks = elements.filter((e) => e.$type === "bpmn:ServiceTask");
  assert.deepEqual(tasks.map((t) => t.get("zeebe:modelerTemplate")), [template.id, template.id]);
  for (const flow of elements.filter((e) => e.$type === "bpmn:SequenceFlow")) {
    assert.ok(flow.sourceRef && flow.targetRef, flow.id);
  }
});
