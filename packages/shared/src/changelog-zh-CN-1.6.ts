import type { ChangelogEntry } from "./changelog.js";

/**
 * 当前版本线（1.6.x）的更新说明。
 *
 * 只保留当前版本线。进入下一条版本线时，再另起一份文件。
 */
export const zhCNEntries: ChangelogEntry[] = [
  {
    version: "1.6.3",
    date: "2026-11-28",
    highlights: [
      "【修·钱包余额终于能读出来】providers.list 返回的是 camelCase 字段（baseUrl / hasSecret），钱包却按 base_url / has_secret 去读，两个值永远是 undefined，于是永远显示「未接入（需 DeepSeek 官方 key）」。这个功能从 1.6.0 上线起就没有真正工作过。",
      "【修·金额少显示 6.67 倍】人民币换算被从格式化函数里删掉后，美元数值被当成人民币直接印出来。现在换算在每条调用路径各做一次，格式化只负责显示，单位不会再错。",
      "【修·缓存命中被重复扣减】估算函数把 cacheRead 又从 inputTokens 里减了一遍，而 inputTokens 本来就只包含未命中的部分，结果估算值被压到实际值的几分之一。",
      "【修·本轮与本会话口径统一】两个数字现在都先换算成人民币再显示，不会再出现「本轮 ¥0.02、本会话 ¥0.01」这种自相矛盾。",
      "【修·钱包测试补回】上一轮价格重构删掉的导出让测试一直红着，现已更新到新 API，并新增一条锁定 provider 行字段名的回归测试。",
    ],
  },
  {
    version: "1.6.2",
    date: "2026-11-27",
    highlights: [
      "【新·模型价格表不再硬编码】源码默认值写到 packages/shared/src/defaults/model-prices.ts，首次启动复制到 userDataDir/model-prices.json，主人随时可在设置 → 对话 → 滚到底部「模型价格」卡片里增删改。智能体也可通过 ModelPriceBookEdit 工具自己填。",
      "【修·默认价格按官方人民币价】按 DeepSeek 2026-11-18 官方价重写：Flash input=1.00 / output=4.00 / cacheRead=0.02；V4-Pro input=4.50 / output=13.50 / cacheRead=0.15。删掉原来的美元→人民币换算和官方价表没有的 cacheWrite 字段。",
      "【修·钱包条同时显示高低价】WalletBar 现在同时显示 peak 和 off-peak 两行价格，当前时段高亮。价格单位统一人民币元 / 百万 token。",
      "【新·节假日自动判断】内置国务院 2026 全年放假安排（国办发明电〔2025〕7 号），春节/国庆/清明/劳动/端午/中秋等法定节假日自动平峰，调休补班日（如 2/14 周六、9/20 周日）自动按工作日高峰算。主人请假等额外覆盖写 userDataDir/holidays-override.json。",
      "【新·Agent 工具】新增 ModelPriceBookEdit 和 HolidayOverrideEdit 两个 Agent Tool，host-core 校验格式和数值后才写入，坏数据不会碰文件。",
      "【修·界面中文化】模型价格编辑器列标题从硬编码英文改成中文（缓存未命中输入价 / 输出价 / 缓存命中输入价 / 高峰倍率），所有 UI 标签走 i18n。",
    ],
  },
];
