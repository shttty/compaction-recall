import assert from "node:assert/strict";
import { fauxProvider } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
  getAgentDir, ModelRuntime, SettingsManager,
} from "@earendil-works/pi-coding-agent";

export async function withSession({ manager, extension, compaction, contextWindow, maxTokens = 16384, systemPrompt }, run) {
  const faux = fauxProvider({ models: [{ id: "offline", contextWindow, maxTokens, reasoning: true }] });
  const modelRuntime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const runtime = await createAgentSessionRuntime(async options => {
    const services = await createAgentSessionServices({
      ...options, modelRuntime,
      settingsManager: SettingsManager.inMemory({
        compaction, cacheWarming: "off", retry: { enabled: false },
      }),
      resourceLoaderOptions: {
        noExtensions: true, additionalExtensionPaths: extension ? [extension] : [],
        noThemes: true, noSkills: true, noContextFiles: true, noPromptTemplates: true,
        extensionFactories: systemPrompt ? [pi => {
          pi.on("before_agent_start", () => ({ systemPrompt }));
        }] : [],
      },
    });
    const result = await createAgentSessionFromServices({
      ...options, services, model: faux.getModel(), thinkingLevel: "high", noTools: "builtin",
    });
    return { ...result, services, diagnostics: services.diagnostics };
  }, { cwd: process.cwd(), agentDir: getAgentDir(), sessionManager: manager });
  const errors = [];
  let result;
  try {
    assert.deepEqual(runtime.diagnostics, []);
    assert.deepEqual(runtime.services.resourceLoader.getExtensions().errors, []);
    await runtime.session.bindExtensions({ onError: error => errors.push(error) });
    result = await run(runtime.session, faux);
  } finally {
    await runtime.dispose();
  }
  assert.deepEqual(errors, []);
  return result;
}
