import { describe, expect, it } from "vitest";

import { buildRetrievalQuery, stripRecallBlocks } from "./memory-query.js";

const user = (text: string) => ({ role: "user", content: text });
const assistant = (text: string) => ({ role: "assistant", content: text });

describe("buildRetrievalQuery", () => {
  it("carries the topic across a bare continuation turn", () => {
    const messages = [
      user("把我们这个项目里的源代码只备份到G盘最新的源代码这里"),
      assistant("好的，已备份，源码包 29.8MB。"),
      user("那个包为什么这么大？"),
      assistant("因为打进了依赖。"),
    ];
    const query = buildRetrievalQuery(messages, "继续");
    expect(query).toContain("备份");
    expect(query).toContain("继续");
  });

  it("keeps only the requested window of previous turns", () => {
    const messages = [
      user("最早的话题甲"),
      user("第二个话题乙"),
      user("第三个话题丙"),
    ];
    const query = buildRetrievalQuery(messages, "继续", 2);
    expect(query).not.toContain("话题甲");
    expect(query).toContain("话题乙");
    expect(query).toContain("话题丙");
  });

  it("ignores assistant messages when collecting the window", () => {
    const messages = [
      user("记忆检索这一块缺失"),
      assistant("我先查一下。"),
    ];
    const query = buildRetrievalQuery(messages, "那这个呢");
    expect(query).not.toContain("我先查一下");
    expect(query).toContain("记忆检索");
  });

  it("falls back to the window when the current turn is blank", () => {
    const messages = [user("上下文里的老话题")];
    expect(buildRetrievalQuery(messages, "   ")).toContain("上下文里的老话题");
  });

  it("returns an empty string when there is nothing to search", () => {
    expect(buildRetrievalQuery([], "")).toBe("");
  });

  it("keeps the most recent text when over the cap", () => {
    const messages = [user("甲".repeat(5000))];
    const query = buildRetrievalQuery(messages, "最新的问题");
    expect(query.length).toBeLessThanOrEqual(4000);
    expect(query.endsWith("最新的问题")).toBe(true);
  });
});

describe("stripRecallBlocks", () => {
  it("removes an injected recall block from the text", () => {
    const text = [
      '<memory-recall hits="1" omitted="0">',
      "- 提交规范: 版本号写清四件事",
      "</memory-recall>",
      "真正的用户的话",
    ].join("\n");
    const stripped = stripRecallBlocks(text);
    expect(stripped).toBe("真正的用户的话");
  });

  it("leaves text without a block untouched", () => {
    expect(stripRecallBlocks("普通的一句话")).toBe("普通的一句话");
  });
});
