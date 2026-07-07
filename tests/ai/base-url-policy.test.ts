import { describe, expect, it } from "vitest";
import { isAllowedAIBaseUrl } from "../../src/ai/base-url-policy.js";

describe("isAllowedAIBaseUrl", () => {
  it("allows local provider URLs", () => {
    expect(isAllowedAIBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("http://127.0.0.1:1234/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("http://[::1]:11434/v1")).toBe(true);
  });

  it("allows known cloud provider domains and subdomains", () => {
    expect(isAllowedAIBaseUrl(" https://api.openai.com/v1 ")).toBe(true);
    expect(isAllowedAIBaseUrl("https://api.anthropic.com/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("https://openrouter.ai/api/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("https://api.groq.com/openai/v1")).toBe(true);
  });

  it("allows all built-in cloud provider default hosts", () => {
    expect(isAllowedAIBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("https://api.deepseek.com/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai")).toBe(
      true,
    );
    expect(isAllowedAIBaseUrl("https://api.moonshot.cn/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("https://api.mistral.ai/v1")).toBe(true);
    expect(isAllowedAIBaseUrl("https://open.bigmodel.cn/api/paas/v4")).toBe(true);
  });

  it("rejects credentials, cloud HTTP, and non-http schemes", () => {
    expect(isAllowedAIBaseUrl("https://user:pass@api.openai.com/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://api.openai.com/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://api.deepseek.com/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedAIBaseUrl("not a url")).toBe(false);
  });

  it("rejects private, link-local, and wildcard addresses", () => {
    expect(isAllowedAIBaseUrl("http://0.0.0.0:11434/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://10.0.0.5/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedAIBaseUrl("http://172.20.1.1/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://192.168.1.10/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://[::]/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://[fc00::1]/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("http://[fe80::1]/v1")).toBe(false);
  });

  it("rejects local-name and arbitrary public domains", () => {
    expect(isAllowedAIBaseUrl("https://ollama.local/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("https://models.internal/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("https://attacker.example/v1")).toBe(false);
    expect(isAllowedAIBaseUrl("https://openai.com.attacker.example/v1")).toBe(false);
  });
});
