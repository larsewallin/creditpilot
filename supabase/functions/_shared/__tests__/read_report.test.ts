import { describe, expect, it } from "vitest";
import { checkReportAnswer, readReportRequest } from "../onboarding/read_report";

const ids = ["dnb", "creditsafe", "experian", "coface", "allianz_trade", "other"];

describe("reading the score off a provider's report", () => {
  it("keeps a score that is on the quoted line and fits the provider's scale", () => {
    const r = checkReportAnswer('{"provider":"dnb","raw":"72","as_of":"2026-11-30","max_credit_usd":150000,"quote":"Failure Score: 72 (Low risk)","page":2}', ids);
    expect(r).toMatchObject({ provider: "dnb", raw: "72", as_of: "2026-11-30", max_credit_usd: 150000, page: 2 });
    expect(r.notes).toEqual([]);
  });
  it("drops a score that is not on the quoted line", () => {
    const r = checkReportAnswer('{"provider":"dnb","raw":"72","quote":"Failure Score: 27"}', ids);
    expect(r.raw).toBeNull();
    expect(r.notes.join(" ")).toMatch(/type it/);
  });
  it("drops a score outside the provider's scale", () => {
    const r = checkReportAnswer('{"provider":"coface","raw":"72","quote":"Coface score 72"}', ids);
    expect(r.raw).toBeNull();
  });
  it("does not match a digit inside a longer number", () => {
    const r = checkReportAnswer('{"provider":"dnb","raw":"7","quote":"Failure Score: 72"}', ids);
    expect(r.raw).toBeNull();
  });
  it("an unknown provider or bad JSON is left for the person", () => {
    expect(checkReportAnswer('{"provider":"moodys","raw":"72","quote":"72"}', ids).provider).toBeNull();
    expect(checkReportAnswer("not json", ids).raw).toBeNull();
  });
  it("sends a PDF as a document and an image as an image", () => {
    expect((readReportRequest("pdf", "AAA", ids).messages[0].content[0] as { type: string }).type).toBe("document");
    expect((readReportRequest("png", "AAA", ids).messages[0].content[0] as { type: string }).type).toBe("image");
  });
});
