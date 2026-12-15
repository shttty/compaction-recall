import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
  getAgentDir, ModelRuntime, readStoredCredential, SettingsManager,
} from "@earendil-works/pi-coding-agent";

export async function withLiveSession({ manager, extension, compaction, contextWindow, systemPrompt, phase }, run) {
  const { provider, model: id, effort, profile, modelsPath } = phase;
  const home = process.env.HOME;
  const agentDir = getAgentDir();
  assert.equal(agentDir, join(home, "agent"));
  const credential = readStoredCredential(provider, join(profile, "auth.json"));
  assert.equal(credential?.type, "api_key", "Dedicated benchmark credential missing");
  const modelRuntime = await ModelRuntime.create({ modelsPath, modelsStorePath: join(home, "models-store.json"),
    allowModelNetwork: false, refreshOnCreate: false });
  assert(!modelRuntime.getError(), "Invalid benchmark models");
  await modelRuntime.setRuntimeApiKey(provider, credential.key);
  const model = modelRuntime.getModel(provider, id);
  assert(model && model.contextWindow === contextWindow && model.maxTokens === 16384);
  const requests = [];
  const errors = [];
  const runtime = await createAgentSessionRuntime(async options => {
    const services = await createAgentSessionServices({
      ...options, modelRuntime,
      settingsManager: SettingsManager.inMemory({ compaction: { ...compaction, enabled: false },
        packages: [], cacheWarming: "off", retry: { enabled: false } }),
      resourceLoaderOptions: {
        noExtensions: true, additionalExtensionPaths: extension ? [extension] : [],
        noThemes: true, noSkills: true, noContextFiles: true, noPromptTemplates: true,
        extensionFactories: [pi => {
          if (systemPrompt) pi.on("before_agent_start", () => ({ systemPrompt }));
          pi.on("before_provider_request", ({ payload }) => {
            const request = { at: new Date().toISOString(), model: payload.model,
              effort: payload.reasoning?.effort ?? payload.reasoning_effort };
            requests.push(request);
            appendFileSync(join(home, "attempts.jsonl"), JSON.stringify(request) + "\n");
          });
        }],
      },
    });
    const result = await createAgentSessionFromServices({
      ...options, services, model, thinkingLevel: effort, noTools: extension ? "builtin" : "all",
    });
    return { ...result, services, diagnostics: services.diagnostics };
  }, { cwd: home, agentDir, sessionManager: manager });
  try {
    assert.equal(runtime.diagnostics.length, 0);
    assert.equal(runtime.services.resourceLoader.getExtensions().errors.length, 0);
    const { session } = runtime;
    await session.bindExtensions({ onError: error => errors.push(error.event) });
    assert.equal(session.model?.provider, provider);
    assert.equal(session.model?.id, id);
    assert.equal(session.thinkingLevel, effort);
    const result = await run(session);
    if (systemPrompt) {
      assert(requests.length > 0 && requests.every(r => r.model === id && r.effort === effort),
        "Serialized model or effort differs from the requested selection");
    }
    assert.equal(errors.length, 0, "Unexpected extension error");
    return result;
  } finally {
    await runtime.dispose();
  }
}
