# Automatio Connector for Camunda

Use [Automatio](https://automatio.ai) in Camunda processes: give the agent a goal and wait for the finished result, search the web, read a page, or take a screenshot.

Automatio is one AI agent for automation, coding and research, in one chat. You describe a job in plain words; the agent opens a real browser, does research, writes and runs code, and brings back the finished result.

The connector is an element template on top of Camunda's own REST connector. You install no extra runtime.

| File | What it is |
|---|---|
| [`element-templates/automatio-connector.json`](element-templates/automatio-connector.json) | The connector, with five operations |
| [`bpmn/automatio-run-task-and-wait.bpmn`](bpmn/automatio-run-task-and-wait.bpmn) | A process that starts a task, checks every 5 seconds and ends with the result |

## Install

- **Web Modeler:** import the element template from the [Camunda Marketplace](https://marketplace.camunda.com) or upload the JSON file to your project, and publish it.
- **Desktop Modeler:** put the JSON file into the folder `resources/element-templates` of the Modeler, or `.camunda/element-templates` next to your process, and restart the Modeler.

| Camunda version | Tested |
|---|---|
| 8.9 | yes, in CI |
| 8.10 | yes, in CI |
| 8.8 and earlier | not supported |

## Configure

1. Create an API key at https://automatio.ai/integrations?tab=api-keys. An account is free to start, with 1,000 credits and no card.
2. Save it as a connector secret with the name `AUTOMATIO_API_KEY`. In SaaS: Console, your cluster, Connector secrets. Self-managed: set it in the environment of the connector runtime as `SECRET_AUTOMATIO_API_KEY`, because Camunda reads only variables with the prefix `SECRET_`.

The field **Automatio API key** already reads that secret.

## Operations

| Operation | You give | You get |
|---|---|---|
| Run a task | a goal; optional: a job ID to continue, a model | `automatioJobId`, `automatioStatus` |
| Get a task | a job ID | `automatioStatus`, `automatioResult`, `automatioQuestion`, `automatioCredits` |
| Search the web | what to search for; optional: country, language | `searchResults` |
| Read a page | an address | `pageTitle`, `pageText` (Markdown) |
| Take a screenshot | an address, a device, the whole page or the visible part | `screenshotUrl`, `screenshotExpiresAt` |

You can change the names in the field **Result expression**.

## Run a task and wait

A task takes from ten seconds to many minutes, so **Run a task** returns at once. The process in `bpmn/` does the waiting:

![Goal given, run a task, wait 5 seconds, get the task, and back while it is running](images/process.png)

1. Deploy `automatio-run-task-and-wait.bpmn`.
2. Add a call activity to your own process with the process ID `automatio-run-task-and-wait`.
3. Give it the variable `goal`. It returns `automatioResult`.

When the agent asks a question, or the task fails or is cancelled, the process ends with the BPMN error `AUTOMATIO_NOT_COMPLETED`. Catch it on the call activity. `automatioStatus` and `automatioQuestion` say what happened.

## What happens when something goes wrong

- **A network error or a busy service:** Camunda tries the job again, 3 times by default. A retry of **Run a task** sends the same idempotency key, so the task starts only once.
- **A wrong key, no credits or a wrong value:** the job ends at once with an incident that holds Automatio's own message.
- **You cancel the process:** the agent goes on, because the API has no cancel call. Stop it in Automatio.

## Develop

```bash
npm ci
npm run build   # writes the template and the process
npm test        # Camunda's template validator, FEEL and BPMN checks
```

`server-test/run.mjs` deploys the connector to a running Camunda 8 Run and checks all five operations against a stand-in for the API. CI does that with every change.

Support: support@automatio.ai. License: [MIT](LICENSE.md). This connector is made by Automatio, not by Camunda.
