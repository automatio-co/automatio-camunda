// Writes element-templates/automatio-connector.json and the BPMN process. Run: node scripts/build.mjs
import { readFileSync, writeFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const icon = `data:image/svg+xml;base64,${Buffer.from(read("../images/automatio.svg")).toString("base64")}`;
const ID = "ai.automatio.connector.v1";
const VERSION = 1;
const API = "https://automatio.ai/api/v1";

const when = (...operations) => ({
  condition:
    operations.length === 1
      ? { property: "operation", equals: operations[0], type: "simple" }
      : { property: "operation", oneOf: operations, type: "simple" },
});
const input = (name) => ({ name, type: "zeebe:input" });
const header = (key) => ({ key, type: "zeebe:taskHeader" });
const hidden = (binding, value, extra = {}) => ({ type: "Hidden", binding, value, ...extra });
const text = (id, label, description, extra = {}) => ({
  id, label, description, group: "request", type: "String", feel: "optional", binding: input(`automatio.${id}`), ...extra,
});
const required = { constraints: { notEmpty: true } };
const optional = { optional: true };

// Optional fields are left out of the request when they are empty.
const maybe = (name, field = name) =>
  `if automatio.${name} = null or automatio.${name} = "" then {} else {${field}: automatio.${name}}`;

const operations = {
  runTask: {
    label: "Run a task",
    url: `${API}/agent`,
    // uuid() is evaluated once per element instance, so every retry of the job sends the same key
    // and Automatio starts the task only once.
    body: `=context merge([{goal: automatio.goal, idempotencyKey: "camunda-" + uuid()}, ${maybe("conversationId")}, ${maybe("model")}])`,
    result: "={\n  automatioJobId: response.body.jobId,\n  automatioStatus: response.body.status\n}",
  },
  getTask: {
    label: "Get a task",
    method: "GET",
    url: `="${API}/agent/" + automatio.jobId`,
    result:
      "={\n  automatioStatus: response.body.status,\n  automatioResult: response.body.result,\n  automatioQuestion: response.body.awaitingInput,\n  automatioCredits: response.body.creditsSpent\n}",
  },
  searchWeb: {
    label: "Search the web",
    url: `${API}/tools/web_search`,
    body: `=context merge([{query: automatio.query}, ${maybe("country")}, ${maybe("language")}])`,
    result: "={\n  searchResults: response.body.data.results\n}",
  },
  readPage: {
    label: "Read a page",
    url: `${API}/tools/web_read_url`,
    body: "={url: automatio.url}",
    result: "={\n  pageTitle: response.body.data.title,\n  pageText: response.body.data.content\n}",
  },
  screenshot: {
    label: "Take a screenshot",
    url: `${API}/tools/web_screenshot`,
    body: `=context merge([{url: automatio.url, device: automatio.device}, if automatio.fullPage = true then {fullPage: true} else {}])`,
    result: "={\n  screenshotUrl: response.body.data.screenshotUrl,\n  screenshotExpiresAt: response.body.data.expiresAt\n}",
  },
};

// A refusal that only a person can fix ends the job at once, with Automatio's own words. Anything else is retried.
const errorExpression = `=if list contains(["400", "401", "402", "403", "404", "409"], string(error.code))
then jobError("Automatio (" + string(error.code) + "): " + (if error.variables.response.body.error = null then error.message else error.variables.response.body.error), {}, 0)
else null`;

const template = {
  $schema: "https://unpkg.com/@camunda/zeebe-element-templates-json-schema/resources/schema.json",
  name: "Automatio Connector",
  id: ID,
  version: VERSION,
  description: "Give an AI agent a goal, search the web, read a page or take a screenshot",
  keywords: ["Automatio", "AI agent", "web search", "read page", "screenshot"],
  documentationRef: "https://github.com/automatio-co/automatio-camunda/blob/main/README.md",
  category: { id: "connectors", name: "Connectors" },
  appliesTo: ["bpmn:Task"],
  elementType: { value: "bpmn:ServiceTask" },
  engines: { camunda: "^8.9" },
  groups: [
    { id: "operation", label: "Operation" },
    { id: "authentication", label: "Authentication" },
    { id: "request", label: "Request" },
    { id: "output", label: "Output mapping" },
    { id: "error", label: "Error handling" },
    { id: "retries", label: "Retries" },
  ],
  properties: [
    hidden({ property: "type", type: "zeebe:taskDefinition" }, "io.camunda:http-json:1"),
    {
      id: "operation", label: "Operation", group: "operation", type: "Dropdown", value: "runTask",
      choices: Object.entries(operations).map(([value, { label }]) => ({ name: label, value })),
      binding: input("automatio.operation"),
    },
    hidden(input("authentication.type"), "bearer"),
    {
      id: "apiKey", label: "Automatio API key", group: "authentication", type: "String", feel: "optional",
      description: "Keep the key in a connector secret. Create it at automatio.ai/integrations?tab=api-keys",
      value: "{{secrets.AUTOMATIO_API_KEY}}", binding: input("authentication.token"), ...required,
    },
    text("goal", "Goal", "What the agent should do, in plain words", { type: "Text", ...required, ...when("runTask") }),
    text("conversationId", "Continue a task", "Job ID of an earlier task, to continue its conversation", { ...optional, ...when("runTask") }),
    text("model", "Model", "A model ID from automatio.ai/api/v1/catalog. Empty: the default model of the key's owner", { ...optional, ...when("runTask") }),
    text("jobId", "Job ID", "The result automatioJobId of Run a task", { value: "=automatioJobId", ...required, ...when("getTask") }),
    text("query", "Search for", undefined, { ...required, ...when("searchWeb") }),
    text("country", "Country", "Two-letter code, for a local search", { ...optional, ...when("searchWeb") }),
    text("language", "Language", "Two-letter code of the results", { ...optional, ...when("searchWeb") }),
    text("url", "Page address", undefined, { ...required, ...when("readPage", "screenshot") }),
    {
      id: "device", label: "Device", group: "request", type: "Dropdown", value: "desktop",
      choices: ["desktop", "tablet", "mobile"].map((value) => ({ name: value[0].toUpperCase() + value.slice(1), value })),
      binding: input("automatio.device"), ...when("screenshot"),
    },
    {
      id: "fullPage", label: "Whole page", description: "Instead of the visible part", group: "request", type: "Boolean",
      value: false, feel: "static", binding: input("automatio.fullPage"), ...when("screenshot"),
    },
    ...Object.entries(operations).flatMap(([name, { method = "POST", url, body }]) => [
      hidden(input("method"), method, when(name)),
      hidden(input("url"), url, when(name)),
      ...(body ? [hidden(input("body"), body, when(name))] : []),
    ]),
    hidden(input("connectionTimeoutInSeconds"), "20"),
    hidden(input("readTimeoutInSeconds"), "120"),
    {
      id: "resultVariable", label: "Result variable", description: "Variable that gets the whole response",
      group: "output", type: "String", binding: header("resultVariable"), ...optional,
    },
    ...Object.entries(operations).map(([name, { result }]) => ({
      id: `resultExpression_${name}`, label: "Result expression", group: "output", type: "Text", feel: "required",
      value: result, binding: header("resultExpression"), ...when(name),
    })),
    {
      id: "errorExpression", label: "Error expression", group: "error", type: "Text", feel: "required",
      value: errorExpression, binding: header("errorExpression"),
    },
    { id: "retryCount", label: "Retries", group: "retries", type: "String", feel: "optional", value: "3", binding: { property: "retries", type: "zeebe:taskDefinition" } },
    { id: "retryBackoff", label: "Retry backoff", group: "retries", type: "String", value: "PT10S", binding: header("retryBackoff") },
    hidden(header("elementTemplateId"), ID, { id: "id" }),
    hidden(header("elementTemplateVersion"), String(VERSION), { id: "version" }),
  ].map((property) => JSON.parse(JSON.stringify(property))),
  icon: { contents: icon },
};
writeFileSync(new URL("../element-templates/automatio-connector.json", import.meta.url), `${JSON.stringify(template, null, 2)}\n`);

// The process: the same properties as Modeler writes them when the template is applied.
const escape = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "&#10;");

export function serviceTask(id, name, operation, values) {
  const inputs = [];
  const headers = [];
  let retries = "3";
  for (const p of template.properties) {
    const c = p.condition;
    if (c && !(c.equals ? c.equals === operation : c.oneOf.includes(operation))) continue;
    const value = p.id === "operation" ? operation : (values[p.id] ?? p.value);
    if (value === undefined || value === "") continue;
    if (p.binding.type === "zeebe:input") {
      const source = typeof value === "boolean" ? `=${value}` : value;
      inputs.push(`<zeebe:input source="${escape(source)}" target="${p.binding.name}" />`);
    } else if (p.binding.type === "zeebe:taskHeader") {
      headers.push(`<zeebe:header key="${p.binding.key}" value="${escape(value)}" />`);
    } else if (p.binding.property === "retries") {
      retries = value;
    }
  }
  const flows = values.flows;
  return `    <bpmn:serviceTask id="${id}" name="${name}" zeebe:modelerTemplate="${ID}" zeebe:modelerTemplateVersion="${VERSION}" zeebe:modelerTemplateIcon="${escape(icon)}">
      <bpmn:extensionElements>
        <zeebe:taskDefinition type="io.camunda:http-json:1" retries="${retries}" />
        <zeebe:ioMapping>
          ${inputs.join("\n          ")}
        </zeebe:ioMapping>
        <zeebe:taskHeaders>
          ${headers.join("\n          ")}
        </zeebe:taskHeaders>
      </bpmn:extensionElements>
${flows}
    </bpmn:serviceTask>`;
}

const flow = (direction, id) => `      <bpmn:${direction}>${id}</bpmn:${direction}>`;
const shape = (id, x, y, w, h, label) =>
  `      <bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"${id.startsWith("Gateway") ? ' isMarkerVisible="true"' : ""}><dc:Bounds x="${x}" y="${y}" width="${w}" height="${h}" />${
    label ? `<bpmndi:BPMNLabel><dc:Bounds x="${label[0]}" y="${label[1]}" width="${label[2]}" height="${label[3]}" /></bpmndi:BPMNLabel>` : "<bpmndi:BPMNLabel />"
  }</bpmndi:BPMNShape>`;
const edge = (id, points, label) =>
  `      <bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}">${points.map(([x, y]) => `<di:waypoint x="${x}" y="${y}" />`).join("")}${
    label ? `<bpmndi:BPMNLabel><dc:Bounds x="${label[0]}" y="${label[1]}" width="${label[2]}" height="14" /></bpmndi:BPMNLabel>` : ""
  }</bpmndi:BPMNEdge>`;

const process = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" xmlns:modeler="http://camunda.org/schema/modeler/1.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Definitions_automatio" targetNamespace="http://bpmn.io/schema/bpmn" modeler:executionPlatform="Camunda Cloud" modeler:executionPlatformVersion="8.9.0">
  <bpmn:process id="automatio-run-task-and-wait" name="Run an Automatio task and wait" isExecutable="true">
    <bpmn:documentation>Needs the variable goal. Ends with automatioResult. Call it from your own process with a call activity.</bpmn:documentation>
    <bpmn:startEvent id="Start" name="Goal given">
${flow("outgoing", "Flow_start")}
    </bpmn:startEvent>
${serviceTask("RunTask", "Run a task", "runTask", { goal: "=goal", flows: [flow("incoming", "Flow_start"), flow("outgoing", "Flow_started")].join("\n") })}
    <bpmn:intermediateCatchEvent id="Wait" name="5 seconds">
${flow("incoming", "Flow_started")}
${flow("incoming", "Flow_again")}
${flow("outgoing", "Flow_waited")}
      <bpmn:timerEventDefinition id="WaitTimer"><bpmn:timeDuration xsi:type="bpmn:tFormalExpression">PT5S</bpmn:timeDuration></bpmn:timerEventDefinition>
    </bpmn:intermediateCatchEvent>
${serviceTask("GetTask", "Get the task", "getTask", { flows: [flow("incoming", "Flow_waited"), flow("outgoing", "Flow_got")].join("\n") })}
    <bpmn:exclusiveGateway id="Gateway_status" name="Status?" default="Flow_other">
${["Flow_got"].map((id) => flow("incoming", id)).join("\n")}
${["Flow_again", "Flow_done", "Flow_other"].map((id) => flow("outgoing", id)).join("\n")}
    </bpmn:exclusiveGateway>
    <bpmn:endEvent id="Done" name="Result ready">
${flow("incoming", "Flow_done")}
    </bpmn:endEvent>
    <bpmn:endEvent id="NotDone" name="Task not completed">
${flow("incoming", "Flow_other")}
      <bpmn:errorEventDefinition id="NotDoneError" errorRef="Error_notCompleted" />
    </bpmn:endEvent>
    <bpmn:sequenceFlow id="Flow_start" sourceRef="Start" targetRef="RunTask" />
    <bpmn:sequenceFlow id="Flow_started" sourceRef="RunTask" targetRef="Wait" />
    <bpmn:sequenceFlow id="Flow_waited" sourceRef="Wait" targetRef="GetTask" />
    <bpmn:sequenceFlow id="Flow_got" sourceRef="GetTask" targetRef="Gateway_status" />
    <bpmn:sequenceFlow id="Flow_again" name="running" sourceRef="Gateway_status" targetRef="Wait"><bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">=automatioStatus = "running"</bpmn:conditionExpression></bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="Flow_done" name="completed" sourceRef="Gateway_status" targetRef="Done"><bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">=automatioStatus = "completed"</bpmn:conditionExpression></bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="Flow_other" name="question, failed or cancelled" sourceRef="Gateway_status" targetRef="NotDone" />
  </bpmn:process>
  <bpmn:error id="Error_notCompleted" name="Automatio task not completed" errorCode="AUTOMATIO_NOT_COMPLETED" />
  <bpmndi:BPMNDiagram id="Diagram">
    <bpmndi:BPMNPlane id="Plane" bpmnElement="automatio-run-task-and-wait">
${[
  shape("Start", 152, 162, 36, 36, [141, 205, 59, 14]),
  shape("RunTask", 240, 140, 100, 80),
  shape("Wait", 392, 162, 36, 36, [383, 205, 54, 14]),
  shape("GetTask", 480, 140, 100, 80),
  shape("Gateway_status", 635, 155, 50, 50, [698, 158, 40, 14]),
  shape("Done", 802, 162, 36, 36, [788, 205, 65, 14]),
  shape("NotDone", 802, 262, 36, 36, [770, 305, 100, 14]),
  edge("Flow_start", [[188, 180], [240, 180]]),
  edge("Flow_started", [[340, 180], [392, 180]]),
  edge("Flow_waited", [[428, 180], [480, 180]]),
  edge("Flow_got", [[580, 180], [635, 180]]),
  edge("Flow_again", [[660, 155], [660, 90], [410, 90], [410, 162]], [517, 72, 38]),
  edge("Flow_done", [[685, 180], [802, 180]], [718, 186, 52]),
  edge("Flow_other", [[660, 205], [660, 280], [802, 280]], [672, 288, 90]),
].join("\n")}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`;
writeFileSync(new URL("../bpmn/automatio-run-task-and-wait.bpmn", import.meta.url), process);
