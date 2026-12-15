import { describe, expect, it } from "vitest";
import { isEventsDlq, isEventsQueue } from "../src/events";
import { isImportsDlq } from "../src/imports";

// Staging and production use different queue names built from the Worker name.
// The queue handler must route both, and never mix a dead-letter queue with a live one.
describe("queue routing by environment", () => {
  const workers = ["learn-mcp-step-18", "learn-mcp-step-18-staging"];

  it.each(workers)("%s: events and their dead-letter queue are recognised", (w) => {
    expect(isEventsQueue(`${w}-events`)).toBe(true);
    expect(isEventsQueue(`${w}-events-dlq`)).toBe(true);
    expect(isEventsDlq(`${w}-events-dlq`)).toBe(true);
    expect(isEventsDlq(`${w}-events`)).toBe(false);
  });

  it.each(workers)("%s: the import queue is not an events queue, and its dead-letter queue is recognised", (w) => {
    expect(isEventsQueue(`${w}-order-imports`)).toBe(false);
    expect(isEventsQueue(`${w}-order-imports-dlq`)).toBe(false);
    expect(isImportsDlq(`${w}-order-imports-dlq`)).toBe(true);
    expect(isImportsDlq(`${w}-order-imports`)).toBe(false);
  });
});
