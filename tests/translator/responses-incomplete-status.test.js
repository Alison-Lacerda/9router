// Responses "incomplete" status must reach the client as a distinguishable
// finish_reason (length / content_filter), never as a clean "stop" with empty
// content. Regression: a normal "completed" response still maps to "stop".
import { describe, it, expect } from "vitest";
import "./registerAll.js";
import { convertResponsesStreamToJson } from "../../open-sse/transformer/streamToJsonConverter.js";
import { openaiResponsesToOpenAIResponse } from "../../open-sse/translator/response/openai-responses.js";
import { responsesStatusToOpenAIFinish } from "../../open-sse/translator/concerns/finishReason.js";

function sseStream(text) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

const createdEvent = `event: response.created
data: {"type":"response.created","response":{"id":"resp_test","created_at":1796185000,"status":"in_progress"}}

`;

function completedEvent(status, reason) {
  const details = reason ? `,"incomplete_details":{"reason":"${reason}"}` : "";
  return `event: response.completed
data: {"type":"response.completed","response":{"id":"resp_test","status":"${status}"${details},"usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15}}}

`;
}

describe("responsesStatusToOpenAIFinish", () => {
  it("maps incomplete by reason", () => {
    expect(responsesStatusToOpenAIFinish("incomplete", "max_output_tokens")).toBe("length");
    expect(responsesStatusToOpenAIFinish("incomplete", "content_filter")).toBe("content_filter");
    expect(responsesStatusToOpenAIFinish("incomplete", "unknown_reason")).toBe("length");
    expect(responsesStatusToOpenAIFinish("incomplete")).toBe("length");
  });
  it("maps completed/failed/unknown to stop", () => {
    expect(responsesStatusToOpenAIFinish("completed")).toBe("stop");
    expect(responsesStatusToOpenAIFinish("failed")).toBe("stop");
    expect(responsesStatusToOpenAIFinish(undefined)).toBe("stop");
  });
});

describe("convertResponsesStreamToJson", () => {
  it("propagates incomplete status + details from a completed event", async () => {
    const out = await convertResponsesStreamToJson(
      sseStream(createdEvent + completedEvent("incomplete", "max_output_tokens"))
    );
    expect(out.status).toBe("incomplete");
    expect(out.incomplete_details?.reason).toBe("max_output_tokens");
    expect(out.usage.output_tokens).toBe(5);
  });
  it("propagates incomplete from a response.incomplete event", async () => {
    const incompleteEvent = `event: response.incomplete
data: {"type":"response.incomplete","response":{"id":"resp_test","status":"incomplete","incomplete_details":{"reason":"content_filter"},"usage":{"input_tokens":10,"output_tokens":0,"total_tokens":10}}}

`;
    const out = await convertResponsesStreamToJson(sseStream(createdEvent + incompleteEvent));
    expect(out.status).toBe("incomplete");
    expect(out.incomplete_details?.reason).toBe("content_filter");
  });
  it("keeps completed as completed (regression)", async () => {
    const out = await convertResponsesStreamToJson(
      sseStream(createdEvent + completedEvent("completed"))
    );
    expect(out.status).toBe("completed");
    expect(out.incomplete_details).toBeUndefined();
  });
});

describe("openaiResponsesToOpenAIResponse (streaming translator)", () => {
  function completedChunk(status, reason) {
    const response = { status, usage: { input_tokens: 10, output_tokens: 5 } };
    if (reason) response.incomplete_details = { reason };
    return { type: "response.completed", data: { response } };
  }
  it("emits finish_reason length for incomplete/max_output_tokens", () => {
    const chunk = openaiResponsesToOpenAIResponse(completedChunk("incomplete", "max_output_tokens"), {});
    expect(chunk?.choices?.[0]?.finish_reason).toBe("length");
  });
  it("emits finish_reason content_filter for incomplete/content_filter", () => {
    const chunk = openaiResponsesToOpenAIResponse(completedChunk("incomplete", "content_filter"), {});
    expect(chunk?.choices?.[0]?.finish_reason).toBe("content_filter");
  });
  it("emits finish_reason stop for a normal completed response (regression)", () => {
    const chunk = openaiResponsesToOpenAIResponse(completedChunk("completed"), {});
    expect(chunk?.choices?.[0]?.finish_reason).toBe("stop");
  });
});
